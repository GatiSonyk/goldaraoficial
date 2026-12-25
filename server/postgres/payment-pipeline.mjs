import {randomUUID} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
import {outboxRepository} from './outbox.mjs';
import {verifyPaymentWebhook} from '../mercado-pago.mjs';
const types=['payment.webhook_received','payment.poll_order'];
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function paymentPipeline({pool,schema,environment,gateway,webhookSecret,commerce}){
 const name=validatedSchema(schema);
 if(gateway.environment!==environment||typeof webhookSecret!=='string'||webhookSecret.length<16)throw Error('Configuração de conciliação inválida.');
 const queue=outboxRepository(pool,name,environment);
 async function acceptWebhook(request){
   const signed=verifyPaymentWebhook(request,webhookSecret);
   if(!signed)return {status:401};
   await transaction(pool,name,c=>c.query("INSERT INTO outbox(environment,id,event_key,event_type,payload) VALUES($1,$2,$3,'payment.webhook_received',$4) ON CONFLICT(environment,event_key) DO NOTHING",[environment,randomUUID(),signed.eventKey,JSON.stringify({paymentId:signed.paymentId})]));
   return {status:200};
 }
 async function schedulePending(limit=20){
   if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('Limite inválido.');
   return transaction(pool,name,async c=>{
     const r=await c.query(`SELECT id FROM orders WHERE environment=$1 AND status IN ('creating','pending','review')
       AND (preference_started_at IS NOT NULL OR (preference_id IS NOT NULL AND preference_id NOT LIKE 'sim-%'))
       AND payment_poll_at<=now() ORDER BY payment_poll_at,id LIMIT $2 FOR UPDATE SKIP LOCKED`,[environment,limit]);
     for(const {id} of r.rows){
       // No duplicate schedule while an earlier poll is still waiting for a retry.
       const pending=await c.query("SELECT 1 FROM outbox WHERE environment=$1 AND event_type='payment.poll_order' AND payload->>'orderId'=$2 AND state IN ('pending','leased') LIMIT 1",[environment,id]);
       if(!pending.rowCount)await c.query("INSERT INTO outbox(environment,id,event_key,event_type,payload) VALUES($1,$2,$3,'payment.poll_order',$4)",[environment,randomUUID(),'mp-poll:'+randomUUID(),JSON.stringify({orderId:id})]);
       await c.query("UPDATE orders SET payment_poll_at=now()+interval '5 minutes' WHERE environment=$1 AND id=$2",[environment,id]);
     }
     return r.rowCount;
   });
 }
 async function processPayment(id,expected){
   const payment=await gateway.readPayment(id);
   if(!payment)return;
   if(expected&&payment.orderId!==expected)throw Error('Referência divergente.');
   if(!UUID.test(payment.orderId))throw Error('Referência inválida.');
   // Only orders deliberately prepared for the gateway; never simulated or unrelated sales.
   const eligible=await transaction(pool,name,async c=>(await c.query("SELECT 1 FROM orders WHERE environment=$1 AND id=$2 AND (preference_started_at IS NOT NULL OR (preference_id IS NOT NULL AND preference_id NOT LIKE 'sim-%')) AND COALESCE(preference_id,'') NOT LIKE 'sim-%'",[environment,payment.orderId])).rowCount===1);
   if(eligible)await commerce.reconcileVerifiedPayment(payment);
 }
 async function runBatch(limit=5){
   // Claim one at a time so network latency cannot exhaust another event's lease.
   if(!Number.isSafeInteger(limit)||limit<1||limit>20)throw Error('Limite inválido.');
   let processed=0,retried=0;
   for(let i=0;i<limit;i++){
     const [job]=await queue.claim(1,900,types);if(!job)break;
     try{
       if(job.event_type===types[0])await processPayment(job.payload.paymentId);
       else{
         const ids=await gateway.searchPayments(job.payload.orderId);
         for(const id of ids)await processPayment(id,job.payload.orderId);
         // An empty search, cancelled attempt or expiry is NOT proof of closure.
       }
       if(await queue.acknowledge(job.id,job.lease_token))processed++;
     }catch{
       if(await queue.retry(job.id,job.lease_token,'payment_reconciliation_failed',Math.min(3600,15*2**job.attempts)))retried++;
     }
   }
   return {processed,retried};
 }
 return {acceptWebhook,schedulePending,runBatch};
}
