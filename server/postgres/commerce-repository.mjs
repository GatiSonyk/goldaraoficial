// @ts-check
import {randomUUID} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
import {orderPrivacy} from '../privacy-model.mjs';
import {auditEvent} from './admin-audit.mjs';
/** @typedef {import('pg').Pool} Pool */
/** @typedef {import('pg').PoolClient} Client */
/** @typedef {import('../commerce-types.js').Environment} Environment */
/** @typedef {import('./commerce-pg-types.js').NewSku} NewSku */
/** @typedef {import('./commerce-pg-types.js').ReserveOrder} ReserveOrder */
/** @typedef {import('./commerce-pg-types.js').Preference} Preference */
/** @typedef {import('./commerce-pg-types.js').VerifiedPayment} VerifiedPayment */
/** @typedef {import('./commerce-pg-types.js').VerifiedClosure} VerifiedClosure */
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const skuPattern=/^[a-z0-9-]{1,80}$/;
const MAX_PRICE=9000000000000;
const MAX_SUBTOTAL=900000000000000;
const providerStates=new Set(['pending','approved','rejected','cancelled','in_process','authorized','refunded','charged_back']);
/** @param {unknown} v @param {number} min @param {number} max */
const integer=(v,min,max)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
/** @param {unknown} v @param {number} max */
const nonEmpty=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
/** @param {unknown} v */
const iso=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
/** @param {unknown} v */
function cents(v){const n=Number(v);if(!Number.isSafeInteger(n)||n<0)throw Error('Valor do banco inválido.');return n}
/** @param {unknown} v */
function jsonObject(v){return !!v&&typeof v==='object'&&!Array.isArray(v)}
/** @param {unknown} v */
function envCheck(v){if(v!=='test'&&v!=='live')throw Error('Ambiente inválido.')}
/** @param {unknown} v */
function orderCheck(v){if(typeof v!=='string'||!uuid.test(v))throw Error('Pedido inválido.')}
/** @param {Preference} p */
function checkPreference(p){
 if(!nonEmpty(p.id,120)||!iso(p.expiresAt))throw Error('Preferência inválida.');
 const u=new URL(p.url);
 if(u.protocol!=='https:'||u.username||u.password||!['www.mercadopago.com.br','mercadopago.com.br','www.mercadopago.com','mercadopago.com','sandbox.mercadopago.com.br','sandbox.mercadopago.com'].includes(u.hostname))throw Error('URL de pagamento inválida.');
}
/** @param {Record<string,any>} row */
function dto(row){return {id:String(row.id),status:String(row.status),reservationState:String(row.reservation_state),totalCents:cents(row.total_cents),preferenceId:row.preference_id??null,paymentUrl:row.payment_url??null,preferenceExpiresAt:row.preference_expires_at??null}}
/** @param {Client} c @param {Environment} env @param {string} orderId */
async function lockedOrder(c,env,orderId){
 const r=await c.query('SELECT * FROM orders WHERE environment=$1 AND id=$2 FOR UPDATE',[env,orderId]);
 if(!r.rowCount)throw Error('Pedido não encontrado.');
 return r.rows[0];
}
/** @param {Client} c @param {Environment} env @param {string} key @param {string} type @param {Record<string,unknown>} payload */
async function event(c,env,key,type,payload){
 await c.query('INSERT INTO outbox(environment,id,event_key,event_type,payload) VALUES($1,$2,$3,$4,$5) ON CONFLICT(environment,event_key) DO NOTHING',[env,randomUUID(),key,type,JSON.stringify(payload)]);
}
/** @param {Client} c @param {Environment} env @param {string} orderId @param {boolean} consume */
async function changeReservation(c,env,orderId,consume){
 const lines=(await c.query('SELECT sku,quantity FROM order_items WHERE environment=$1 AND order_id=$2 ORDER BY sku',[env,orderId])).rows;
 if(!lines.length)throw Error('Pedido sem itens.');
 // Deterministic lock order, shared with reserveOrder, avoids reverse-SKU deadlocks.
 await c.query('SELECT sku FROM skus WHERE environment=$1 AND sku=ANY($2::text[]) ORDER BY sku FOR UPDATE',[env,lines.map(x=>x.sku)]);
 for(const line of lines){
   const result=await c.query('UPDATE skus SET stock_reserved=stock_reserved-$3, stock_on_hand=stock_on_hand-CASE WHEN $4 THEN $3 ELSE 0 END,updated_at=now() WHERE environment=$1 AND sku=$2 AND stock_reserved >= $3',[env,line.sku,line.quantity,consume]);
   if(result.rowCount!==1)throw Error('Reserva inconsistente; revisão necessária.');
   await c.query('INSERT INTO stock_movements(environment,order_id,sku,kind,quantity) VALUES($1,$2,$3,$4,$5)',[env,orderId,line.sku,consume?'consume':'release',line.quantity]);
 }
}
/** @param {Client} c @param {Environment} env @param {Record<string,any>} order @param {string} paymentId @param {string} reason */
async function review(c,env,order,paymentId,reason){
 await c.query('INSERT INTO payment_reviews(environment,order_id,payment_id,reason) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[env,order.id,paymentId,reason]);
 // Keep settled orders settled; flag anomaly separately. Never reallocate a released item.
 if(order.status!=='approved'&&order.status!=='refunded')await c.query("UPDATE orders SET status='review',updated_at=now() WHERE environment=$1 AND id=$2",[env,order.id]);
 await event(c,env,'review:'+order.id+':'+paymentId+':'+reason,'payment.review',{orderId:order.id,reason});
 return {result:'review',reason};
}
/** @param {Pool} pool @param {string} schema @param {Environment} environment */
export function commerceRepository(pool,schema,environment){
 const name=validatedSchema(schema);envCheck(environment);
 /** @param {NewSku} input */
 async function createSku(input){
   if(!skuPattern.test(input.sku)||!nonEmpty(input.name,250)||typeof input.active!=='boolean'||!integer(input.priceCents,1,MAX_PRICE)||!integer(input.stockOnHand,0,2147483647)|| (input.installmentsMax!==undefined&&!integer(input.installmentsMax,1,12)))throw Error('SKU inválido.');
   return transaction(pool,name,async c=>{
     const r=await c.query('INSERT INTO skus(environment,sku,name,active,price_cents,installments_max,stock_on_hand) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',[environment,input.sku,input.name.trim(),input.active,input.priceCents,input.installmentsMax??null,input.stockOnHand]);
     if(r.rowCount!==1)throw Error('SKU já existe. Não sobrescreva estoque.');
     return {sku:input.sku};
   });
 }
 /** @param {string} sku */
 async function getStock(sku){
   if(!skuPattern.test(sku))throw Error('SKU inválido.');
   return transaction(pool,name,async c=>{
     const r=await c.query('SELECT stock_on_hand,stock_reserved FROM skus WHERE environment=$1 AND sku=$2',[environment,sku]);
     if(!r.rowCount)return null;
     const {stock_on_hand:onHand,stock_reserved:reserved}=r.rows[0];
     return {onHand,reserved,available:onHand-reserved};
   });
 }
 /** @param {ReserveOrder} input */
 async function reserveOrder(input){
   if(!uuid.test(input.requestKey)||!(/^[0-9a-f]{64}$/.test(input.fingerprint))||!Array.isArray(input.items)||!input.items.length||input.items.length>20||!integer(input.shippingCents,0,MAX_PRICE))throw Error('Pedido inválido.');
   const seen=new Set();
   for(const line of input.items){if(!skuPattern.test(line.id)||seen.has(line.id)||!integer(line.quantity,1,10)||!integer(line.priceCents,1,MAX_PRICE)||(line.installmentsMax!==undefined&&!integer(line.installmentsMax,1,12)))throw Error('Item inválido.');seen.add(line.id)}
   if(!jsonObject(input.customer)||!nonEmpty(input.customer.name,120)||!nonEmpty(input.customer.email,160)||!nonEmpty(input.customer.phone,40)||!jsonObject(input.fulfillment)||!['pickup','shipping'].includes(String(input.fulfillment.type))||(input.fulfillment.type==='pickup'&&input.shippingCents!==0))throw Error('Compra inválida.');
   const subtotal=input.items.reduce((n,line)=>n+line.priceCents*line.quantity,0);
   if(!integer(subtotal,1,MAX_SUBTOTAL))throw Error('Valor inválido.');
   const normalized=JSON.stringify({name:input.customer.name,email:input.customer.email,phone:input.customer.phone});
   const privacy=orderPrivacy({acceptedTerms:input.acceptedTerms,privacyConsent:input.privacyConsent,trackingApproved:input.trackingApproved,attribution:input.attribution,skus:input.items.map(i=>i.id)});
   return transaction(pool,name,async c=>{
     const orderId=randomUUID();
     const inserted=await c.query('INSERT INTO orders(environment,id,request_key,request_fingerprint,subtotal_cents,shipping_cents,customer,fulfillment,attribution,privacy_context) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(environment,request_key) DO NOTHING RETURNING *',[environment,orderId,input.requestKey,input.fingerprint,subtotal,input.shippingCents,normalized,JSON.stringify(input.fulfillment),JSON.stringify(privacy.attribution),JSON.stringify(privacy.context)]);
     if(!inserted.rowCount){
       const old=(await c.query('SELECT * FROM orders WHERE environment=$1 AND request_key=$2',[environment,input.requestKey])).rows[0];
       if(!old||old.request_fingerprint!==input.fingerprint)throw Error('Chave de compra já utilizada com outros dados.');
       return {created:false,order:dto(old)};
     }
     const skus=(await c.query('SELECT * FROM skus WHERE environment=$1 AND sku=ANY($2::text[]) ORDER BY sku FOR UPDATE',[environment,[...seen]])).rows;
     if(skus.length!==input.items.length)throw Error('Produto indisponível.');
     const plan=new Map(input.items.map(i=>[i.id,i]));
     for(const product of skus){
       const line=plan.get(product.sku);
       if(!line||!product.active||cents(product.price_cents)!==line.priceCents||(product.installments_max??null)!==(line.installmentsMax??null)||product.stock_on_hand-product.stock_reserved<line.quantity)throw Error('Preço, condição ou estoque alterado.');
       await c.query('INSERT INTO order_items(environment,order_id,sku,name,quantity,unit_price_cents,installments_max) VALUES($1,$2,$3,$4,$5,$6,$7)',[environment,orderId,product.sku,product.name,line.quantity,product.price_cents,product.installments_max]);
       await c.query('UPDATE skus SET stock_reserved=stock_reserved+$3,updated_at=now() WHERE environment=$1 AND sku=$2',[environment,product.sku,line.quantity]);
       await c.query("INSERT INTO stock_movements(environment,order_id,sku,kind,quantity) VALUES($1,$2,$3,'reserve',$4)",[environment,orderId,product.sku,line.quantity]);
     }
     await event(c,environment,'reserve:'+orderId,'order.reserved',{orderId});
     return {created:true,order:dto(inserted.rows[0])};
   });
 }
 /** Atomically grants exactly one checkout preference creation attempt.
  * Ambiguous provider failure retains the reservation; do not repeat the POST.
  * @param {string} orderId */
 async function claimPreferenceCreation(orderId){
   orderCheck(orderId);
   return transaction(pool,name,async c=>{
     const order=await lockedOrder(c,environment,orderId);
     if(order.status!=='creating'||order.reservation_state!=='held'||order.preference_id||order.preference_started_at)return null;
     await c.query('UPDATE orders SET preference_started_at=now(),payment_poll_at=now(),updated_at=now() WHERE environment=$1 AND id=$2',[environment,orderId]);
     const lines=(await c.query('SELECT sku,name,quantity,unit_price_cents,installments_max FROM order_items WHERE environment=$1 AND order_id=$2 ORDER BY sku',[environment,orderId])).rows;
     return {orderId,shippingCents:cents(order.shipping_cents),items:lines.map(i=>({id:String(i.sku),name:String(i.name),quantity:Number(i.quantity),priceCents:cents(i.unit_price_cents),installmentsMax:i.installments_max??null}))};
   });
 }
 /** @param {string} orderId @param {Preference} pref */
 async function recordPreference(orderId,pref){
   orderCheck(orderId);checkPreference(pref);
   return transaction(pool,name,async c=>{
     const order=await lockedOrder(c,environment,orderId);
     if(order.preference_id){
       if(order.preference_id!==pref.id)throw Error('Pedido já possui preferência.');
       return dto(order);
     }
     if(order.reservation_state==='released')throw Error('Pedido sem reserva.');
     const r=await c.query("UPDATE orders SET preference_id=$3,payment_url=$4,preference_expires_at=$5,status=CASE WHEN status='creating' THEN 'pending' ELSE status END,updated_at=now() WHERE environment=$1 AND id=$2 RETURNING *",[environment,orderId,pref.id,pref.url,pref.expiresAt]);
     return dto(r.rows[0]);
   });
 }
 /** @param {string} requestKey @param {string} fingerprint */
 async function findIntent(requestKey,fingerprint){
   if(!uuid.test(requestKey)||!(/^[0-9a-f]{64}$/.test(fingerprint)))throw Error('Compra inválida.');
   return transaction(pool,name,async c=>{
     const row=(await c.query('SELECT * FROM orders WHERE environment=$1 AND request_key=$2',[environment,requestKey])).rows[0];
     if(!row)return null;
     if(row.request_fingerprint!==fingerprint)throw Error('Chave de compra já utilizada com outros dados.');
     return dto(row);
   });
 }
 /** Creates an internal pending record. Never creates or stores a real provider URL. @param {string} orderId */
 async function markSimulatedPending(orderId){
   orderCheck(orderId);
   if(environment!=='test'||!/^goldara_test_[a-f0-9]{16}$/.test(name))throw Error('Simulação somente em schema descartável de teste.');
   return transaction(pool,name,async c=>{
     const order=await lockedOrder(c,environment,orderId),preference='sim-'+orderId;
     if(order.preference_id===preference&&order.payment_url===null)return dto(order);
     if(order.preference_id||order.preference_started_at||order.status!=='creating'||order.reservation_state!=='held')throw Error('Pedido não pode ser simulado.');
     const r=await c.query("UPDATE orders SET status='pending',preference_id=$3,preference_expires_at=now()+interval '30 minutes',updated_at=now() WHERE environment=$1 AND id=$2 RETURNING *",[environment,orderId,preference]);
     return dto(r.rows[0]);
   });
 }
 /** @param {VerifiedPayment} payment @param {{simulationActor?:string}} [options] */
 async function reconcileVerifiedPayment(payment,{simulationActor}={}){
   envCheck(payment.environment);orderCheck(payment.orderId);
   if(payment.environment!==environment||!(/^[0-9]{1,30}$/.test(payment.paymentId))||!providerStates.has(payment.status)||!integer(payment.amountCents,0,MAX_SUBTOTAL+MAX_PRICE)||!integer(payment.refundedCents??0,0,MAX_SUBTOTAL+MAX_PRICE)||!iso(payment.providerUpdatedAt))throw Error('Confirmação inválida.');
   return transaction(pool,name,async c=>{
     const order=await lockedOrder(c,environment,payment.orderId);
     if(simulationActor!==undefined){if(environment!=='test'||!/^goldara_test_[a-f0-9]{16}$/.test(name)||order.preference_id!=='sim-'+order.id||order.payment_url!==null)throw Error('Somente pagamentos fictícios podem ser simulados.');await auditEvent(c,environment,simulationActor,'simulation_payment',order.id);}
     if(payment.externalReference!==order.id||payment.currency!=='BRL'||payment.amountCents!==cents(order.total_cents)||(payment.refundedCents??0)>payment.amountCents)return review(c,environment,order,payment.paymentId,'reference_amount_currency_mismatch');
     const old=(await c.query('SELECT * FROM payment_attempts WHERE environment=$1 AND payment_id=$2 FOR UPDATE',[environment,payment.paymentId])).rows[0];
     if(old&&old.order_id!==order.id)return review(c,environment,order,payment.paymentId,'payment_already_linked');
     const refund=payment.refundedCents??0;
     if(old&&Date.parse(payment.providerUpdatedAt)<new Date(old.provider_updated_at).getTime())return {result:'stale'};
     if(old&&old.status===payment.status&&cents(old.refunded_cents)===refund){await c.query('UPDATE payment_attempts SET provider_updated_at=GREATEST(provider_updated_at,$3) WHERE environment=$1 AND payment_id=$2',[environment,payment.paymentId,payment.providerUpdatedAt]);return {result:'duplicate'};}
     if(old&&['refunded','charged_back'].includes(old.status)&&!['refunded','charged_back'].includes(payment.status))return {result:'stale'};
     if(old&&old.status==='approved'&&!['approved','refunded','charged_back'].includes(payment.status))return {result:'stale'};
     const stored=await c.query('INSERT INTO payment_attempts(environment,payment_id,order_id,status,amount_cents,refunded_cents,currency,provider_updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(environment,payment_id) DO UPDATE SET status=EXCLUDED.status,refunded_cents=EXCLUDED.refunded_cents,provider_updated_at=EXCLUDED.provider_updated_at WHERE payment_attempts.order_id=EXCLUDED.order_id RETURNING payment_id',[environment,payment.paymentId,order.id,payment.status,payment.amountCents,refund,payment.currency,payment.providerUpdatedAt]);
     if(!stored.rowCount)return review(c,environment,order,payment.paymentId,'payment_already_linked');
     if(payment.status==='approved'&&refund>0)return review(c,environment,order,payment.paymentId,'partial_refund');
     if(payment.status==='approved'){
       if(order.approved_payment_id&&order.approved_payment_id!==payment.paymentId)return review(c,environment,order,payment.paymentId,'second_approved_payment');
       if(order.status==='approved'||order.status==='refunded')return {result:'duplicate'};
       if(order.reservation_state!=='held')return review(c,environment,order,payment.paymentId,'approval_after_release');
       await changeReservation(c,environment,order.id,true);
       await c.query("UPDATE orders SET status='approved',reservation_state='consumed',approved_payment_id=$3,updated_at=now() WHERE environment=$1 AND id=$2",[environment,order.id,payment.paymentId]);
       await event(c,environment,'paid:'+order.id,'payment.approved',{orderId:order.id,totalCents:cents(order.total_cents),currency:'BRL'});
       return {result:'approved'};
     }
     if(['refunded','charged_back'].includes(payment.status)){
       if(refund!==payment.amountCents)return review(c,environment,order,payment.paymentId,'refund_amount_uncertain');
       if(order.approved_payment_id!==payment.paymentId||order.reservation_state!=='consumed')return review(c,environment,order,payment.paymentId,'refund_without_matching_approval');
       if(order.status==='refunded')return {result:'duplicate'};
       await c.query("UPDATE orders SET status='refunded',updated_at=now() WHERE environment=$1 AND id=$2",[environment,order.id]);
       await event(c,environment,'refund:'+order.id,'payment.refunded',{orderId:order.id});
       return {result:'refunded'};
     }
     await event(c,environment,'attempt:'+order.id+':'+payment.paymentId+':'+payment.status,'payment.attempt_status',{orderId:order.id,status:payment.status});
     // A rejected or pending payment does not prove that its preference is closed.
     return {result:'observed'};
   });
 }
 /** @param {VerifiedClosure} proof @param {{simulationActor?:string}} [options] */
 async function releaseVerifiedUnpaidOrder(proof,{simulationActor}={}){
   envCheck(proof.environment);orderCheck(proof.orderId);
   if(proof.environment!==environment||proof.providerClosed!==true||proof.noSuccessfulOrPendingPayments!==true||!iso(proof.verifiedAt)||!(/^[a-zA-Z0-9_.:-]{1,100}$/.test(proof.evidenceReference)))throw Error('Encerramento não comprovado.');
   return transaction(pool,name,async c=>{
     const order=await lockedOrder(c,environment,proof.orderId);
     if(order.status==='cancelled'&&order.reservation_state==='released')return {released:false};
     const simulated=simulationActor!==undefined;
     if(simulated&&(environment!=='test'||!/^goldara_test_[a-f0-9]{16}$/.test(name)||order.preference_id!=='sim-'+order.id||order.payment_url!==null))throw Error('Encerramento fictício inválido.');
     const checked=Date.parse(proof.verifiedAt),expiry=new Date(order.preference_expires_at??0).getTime();
     if(order.status!=='pending'||order.reservation_state!=='held'||!order.preference_id||order.preference_id!==proof.preferenceId||!expiry||(!simulated&&checked<expiry)||checked>Date.now()+60000||checked<Date.now()-600000)throw Error('Reserva não pode ser liberada sem conciliação.');
     const attempts=await c.query("SELECT 1 FROM payment_attempts WHERE environment=$1 AND order_id=$2 AND status NOT IN ('rejected','cancelled') LIMIT 1",[environment,order.id]);
     if(attempts.rowCount)throw Error('Pagamento incerto ou confirmado; não liberar.');
     if(simulationActor!==undefined)await auditEvent(c,environment,simulationActor,'simulation_payment',order.id);
     await changeReservation(c,environment,order.id,false);
     await c.query("UPDATE orders SET status='cancelled',reservation_state='released',updated_at=now() WHERE environment=$1 AND id=$2",[environment,order.id]);
     await c.query('INSERT INTO closure_checks(environment,order_id,preference_id,evidence_reference,verified_at) VALUES($1,$2,$3,$4,$5)',[environment,order.id,proof.preferenceId,proof.evidenceReference,proof.verifiedAt]);
     await event(c,environment,'release:'+order.id,'order.cancelled',{orderId:order.id});
     return {released:true};
   });
 }
 /** @param {string} orderId */
 async function getOrder(orderId){
   orderCheck(orderId);return transaction(pool,name,async c=>{
     const r=await c.query('SELECT * FROM orders WHERE environment=$1 AND id=$2',[environment,orderId]);
     return r.rowCount?dto(r.rows[0]):null;
   });
 }
 return {createSku,getStock,reserveOrder,findIntent,claimPreferenceCreation,recordPreference,markSimulatedPending,reconcileVerifiedPayment,releaseVerifiedUnpaidOrder,getOrder};
}
