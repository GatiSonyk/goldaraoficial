// Explicit fixture injection only; no live shipment or carrier charges.
import {randomUUID} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
import {outboxRepository} from './outbox.mjs';
import {verifyShippingWebhook} from '../melhor-envio.mjs';
const kinds=['logistics.webhook_received','logistics.poll'];
export function shippingPipeline({pool,schema,gateway,secret,logistics}){
 const name=validatedSchema(schema),environment='test';
 if(!/^goldara_test_[a-f0-9]{16}$/.test(name)||gateway.environment!=='test'||typeof secret!=='string'||secret.length<16)throw Error('Somente integração logística fictícia.');
 const queue=outboxRepository(pool,name,environment);
 async function acceptWebhook(raw,signature){
   const notice=verifyShippingWebhook(raw,signature,secret);if(!notice)return {status:401};
   await transaction(pool,name,async c=>{
     // Ignore valid events for labels which do not belong to this store.
     const existing=await c.query('SELECT 1 FROM logistics_shipments WHERE environment=$1 AND id=$2',[environment,notice.providerId]);
     if(!existing.rowCount)return;
     await c.query("INSERT INTO outbox(environment,id,event_key,event_type,payload) VALUES($1,$2,$3,'logistics.webhook_received',$4) ON CONFLICT(environment,event_key) DO NOTHING",[environment,randomUUID(),notice.eventKey,JSON.stringify({providerId:notice.providerId})]);
   });
   return {status:200};
 }
 async function schedule(){
   return transaction(pool,name,async c=>{
     const due=(await c.query("SELECT id FROM logistics_shipments WHERE environment=$1 AND state<>'delivered' AND poll_at<=now() ORDER BY poll_at LIMIT 20 FOR UPDATE SKIP LOCKED",[environment])).rows;
     for(const {id} of due){
       const queued=await c.query("SELECT 1 FROM outbox WHERE environment=$1 AND event_type='logistics.poll' AND payload->>'providerId'=$2 AND state IN ('pending','leased') LIMIT 1",[environment,id]);
       if(!queued.rowCount)await c.query("INSERT INTO outbox(environment,id,event_key,event_type,payload) VALUES($1,$2,$3,'logistics.poll',$4)",[environment,randomUUID(),'me-poll:'+randomUUID(),JSON.stringify({providerId:id})]);
       await c.query("UPDATE logistics_shipments SET poll_at=now()+interval '60 minutes' WHERE environment=$1 AND id=$2",[environment,id]);
     }
     return due.length;
   });
 }
 async function runBatch(limit=5){
   if(!Number.isSafeInteger(limit)||limit<1||limit>20)throw Error('Limite inválido.');
   let processed=0,retried=0;
   for(let i=0;i<limit;i++){
     const [job]=await queue.claim(1,120,kinds);if(!job)break;
     try{
       const snapshot=await gateway.tracking(job.payload.providerId);
       if(snapshot.providerId!==job.payload.providerId)throw Error('Etiqueta divergente.');
       await logistics.reconcileFixtureTracking(snapshot);
       if(await queue.acknowledge(job.id,job.lease_token))processed++;
     }catch{if(await queue.retry(job.id,job.lease_token,'shipping_reconciliation_failed',Math.min(3600,15*2**job.attempts)))retried++;}
   }
   return {processed,retried};
 }
 return {acceptWebhook,schedule,runBatch};
}
