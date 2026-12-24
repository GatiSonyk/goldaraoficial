// Staff inbox: persisted, no personal data, no third-party sending.
import {transaction,validatedSchema} from './connection.mjs';
const types=['order.reserved','payment.approved','payment.attempt_status','payment.refunded','payment.review','order.cancelled','order.fulfillment_changed','logistics.status'];
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function notificationRepository(pool,schema,environment){
 const name=validatedSchema(schema);
 if(!['test','live'].includes(environment))throw Error('Ambiente inválido.');
 async function list(){
   return transaction(pool,name,async c=>{
     await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
     const from=' FROM outbox o LEFT JOIN admin_notification_reads r ON r.environment=o.environment AND r.event_id=o.id WHERE o.environment=$1 AND o.event_type=ANY($2::text[])';
     const unread=Number((await c.query('SELECT count(*) n'+from+' AND r.event_id IS NULL',[environment,types])).rows[0].n);
     const rows=(await c.query("SELECT o.id,o.event_type,o.payload->>'orderId' AS order_id,o.payload->>'status' AS status,o.created_at,r.event_id IS NOT NULL AS read"+from+' ORDER BY (r.event_id IS NOT NULL),o.created_at DESC,o.id DESC LIMIT 30',[environment,types])).rows;
     return {unread,notifications:rows.map(r=>({id:r.id,type:r.event_type,orderId:r.order_id,status:r.status,createdAt:r.created_at,read:r.read}))};
   });
 }
 async function markRead(id){
   if(!UUID.test(id))return false;
   return transaction(pool,name,async c=>{
     const r=await c.query('SELECT id FROM outbox WHERE environment=$1 AND id=$2 AND event_type=ANY($3::text[])',[environment,id,types]);if(!r.rowCount)return false;
     await c.query('INSERT INTO admin_notification_reads(environment,event_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[environment,id]);return true;
   });
 }
 return {list,markRead};
}
