// @ts-check
import {randomUUID} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
import {auditEvent} from './admin-audit.mjs';
/** @typedef {import('pg').Pool} Pool */
/** @typedef {import('pg').PoolClient} Client */
/** @typedef {import('../commerce-types.js').Environment} Environment */
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const statuses=new Set(['creating','pending','approved','refunded','review','cancelled']);
/** @param {unknown} value */
function number(value){const n=Number(value);if(!Number.isSafeInteger(n)||n<0)throw Error('Valor de relatório fora do limite seguro.');return n;}
/** @param {Record<string,any>} row */
function summary(row){
 const f=row.fulfillment??{};
 // Never serialize a raw database row. No customer, address, payment ID,
 // tracking code, request fingerprint or consent data in a list/dashboard.
 return {id:row.id,status:row.status,dispatchStatus:row.dispatch_status,dispatchRevision:row.dispatch_revision,dispatchUpdatedAt:row.dispatch_updated_at,requiresReview:!!row.requires_review,logisticsManaged:!!row.logistics_managed,createdAt:row.created_at,totalCents:number(row.total_cents),itemsCount:number(row.items_count),environment:row.environment,source:row.source,fulfillment:{type:f.type==='shipping'?'shipping':'pickup',label:typeof f.label==='string'?f.label:'',days:Number.isSafeInteger(f.days)?f.days:null,priceCents:number(row.shipping_cents)}};
}
/** @param {Record<string,any>} row @param {Record<string,any>[]} lines */
function detail(row,lines){
 const s=summary(row),c=row.customer??{},a=row.fulfillment?.address??{};
 const customer={name:typeof c.name==='string'?c.name:'',email:typeof c.email==='string'?c.email:'',phone:typeof c.phone==='string'?c.phone:''};
 const address=s.fulfillment.type==='shipping'?Object.fromEntries(['cep','state','city','district','street','number','complement'].filter(k=>typeof a[k]==='string').map(k=>[k,a[k]])):null;
 return {...s,logisticsQuoted:row.fulfillment?.shippingQuote?.simulated===true,simulated:row.preference_id==='sim-'+row.id&&row.payment_url===null,trackingCode:row.tracking_code??'',customer,fulfillment:{...s.fulfillment,address},items:lines.map(i=>({id:i.sku,name:i.name,quantity:number(i.quantity),priceCents:number(i.unit_price_cents)}))};
}
// Only fixed categories, never the original UTMs. Shared by list/report.
const sourceSql=`CASE
 WHEN o.attribution->>'utm_source'='igshopping' THEN 'Sacolinha Instagram'
 WHEN o.attribution->>'utm_source'='instagram' AND o.attribution->>'utm_medium'='direct' AND o.attribution->>'utm_content'='eu_quero' THEN 'Instagram Direct'
 WHEN o.attribution->>'utm_source'='instagram' AND o.attribution->>'utm_content'='link_in_bio' THEN 'Instagram Bio'
 WHEN o.attribution->>'utm_source' IN ('meta','facebook','instagram') AND o.attribution->>'utm_medium'='paid_social' THEN 'Meta Ads'
 WHEN o.attribution->>'utm_source'='google' THEN 'Google'
 WHEN o.attribution->>'utm_source'='instagram' THEN 'Instagram (outros)'
 WHEN o.attribution->>'utm_source' IN ('facebook','meta','bing','whatsapp','email') THEN o.attribution->>'utm_source'
 ELSE 'Sem atribuição' END`;
const columns=`o.id,o.environment,o.status,o.dispatch_status,o.dispatch_revision,o.dispatch_updated_at,o.created_at,o.total_cents,o.shipping_cents,
 jsonb_build_object('type',o.fulfillment->>'type','label',o.fulfillment->>'label','days',o.fulfillment->'days') AS fulfillment,
 (SELECT COALESCE(sum(quantity),0) FROM order_items i WHERE i.environment=o.environment AND i.order_id=o.id) AS items_count,
 EXISTS(SELECT 1 FROM payment_reviews p WHERE p.environment=o.environment AND p.order_id=o.id) AS requires_review, EXISTS(SELECT 1 FROM logistics_shipments s WHERE s.environment=o.environment AND s.order_id=o.id) AS logistics_managed,${sourceSql} AS source`;
/** @param {Pool} pool @param {string} schema @param {Environment} environment */
export function orderAdminRepository(pool,schema,environment){
 const name=validatedSchema(schema);if(!['test','live'].includes(environment))throw Error('Ambiente inválido.');
 /** @param {Client} c @param {string} id @param {boolean} [lock] */
 async function readDetail(c,id,lock=false){
   if(!UUID.test(id))return null;
   const r=await c.query('SELECT '+columns.replace("jsonb_build_object('type',o.fulfillment->>'type','label',o.fulfillment->>'label','days',o.fulfillment->'days') AS fulfillment","o.fulfillment")+',o.customer,o.tracking_code,o.preference_id,o.payment_url FROM orders o WHERE o.environment=$1 AND o.id=$2'+(lock?' FOR UPDATE OF o':''),[environment,id]);
   if(!r.rowCount)return null;
   const items=(await c.query('SELECT sku,name,quantity,unit_price_cents FROM order_items WHERE environment=$1 AND order_id=$2 ORDER BY sku',[environment,id])).rows;
   return {row:r.rows[0],items};
 }
 /** @param {URL} url */
 async function list(url){
   const raw=Number(url.searchParams.get('page')||1),page=Number.isSafeInteger(raw)?Math.max(1,Math.min(10000,raw)):1;
   const status=url.searchParams.get('status')||'',search=(url.searchParams.get('search')||'').trim().toLowerCase();
   if(status&&!statuses.has(status))throw Error('Status inválido.');
   if(search&&!/^[a-f0-9-]{1,36}$/.test(search))throw Error('Pesquise pelo ID do pedido.');
   let where='o.environment=$1';const args=/** @type {(string|number)[]} */([environment]);
   if(status){args.push(status);where+=' AND o.status=$'+args.length;}
   if(search){args.push(search+'%');where+=' AND o.id::text LIKE $'+args.length;}
   return transaction(pool,name,async c=>{
     await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
     const total=number((await c.query('SELECT count(*) n FROM orders o WHERE '+where,args)).rows[0].n);
     const r=await c.query('SELECT '+columns+' FROM orders o WHERE '+where+' ORDER BY o.created_at DESC,o.id DESC LIMIT 30 OFFSET $'+(args.length+1),[...args,(page-1)*30]);
     return {orders:r.rows.map(summary),total,page,pageSize:30};
   });
 }
 /** @param {string} id @param {string} actor */
 async function getDetail(id,actor){
   return transaction(pool,name,async c=>{const found=await readDetail(c,id);if(!found)return null;await auditEvent(c,environment,actor,'order_view',id);const attempts=(await c.query('SELECT status,amount_cents,refunded_cents,provider_updated_at FROM payment_attempts WHERE environment=$1 AND order_id=$2 ORDER BY provider_updated_at DESC LIMIT 30',[environment,id])).rows;return {...detail(found.row,found.items),paymentAttempts:attempts.map(a=>({status:a.status,amountCents:number(a.amount_cents),refundedCents:number(a.refunded_cents),updatedAt:a.provider_updated_at}))}});
 }
 /** Public status only after caller verifies signed access cookie; no personal data.
  * @param {string} id */
 async function publicStatus(id){
   if(!UUID.test(id))return null;
   return transaction(pool,name,async c=>{
     const r=await c.query("SELECT id,status,environment,total_cents,shipping_cents,dispatch_status,tracking_code,(SELECT state FROM logistics_shipments s WHERE s.environment=orders.environment AND s.order_id=orders.id) logistics_state,EXISTS(SELECT 1 FROM payment_reviews p WHERE p.environment=orders.environment AND p.order_id=orders.id) requires_review,jsonb_build_object('type',fulfillment->>'type','label',fulfillment->>'label','days',fulfillment->'days') AS fulfillment FROM orders WHERE environment=$1 AND id=$2",[environment,id]);
     if(!r.rowCount)return null;
     const o=r.rows[0],f=o.fulfillment??{},items=(await c.query('SELECT sku,name,quantity,unit_price_cents FROM order_items WHERE environment=$1 AND order_id=$2 ORDER BY sku',[environment,id])).rows;
     return {id:o.id,status:o.requires_review&&o.status==='approved'?'review':o.status,environment:o.environment,totalCents:number(o.total_cents),items:items.map(i=>({id:i.sku,name:i.name,quantity:number(i.quantity),priceCents:number(i.unit_price_cents)})),fulfillment:{type:f.type,label:f.label,days:f.days,priceCents:number(o.shipping_cents),dispatchStatus:o.status==='approved'&&!o.requires_review?o.dispatch_status:null,trackingCode:o.status==='approved'&&!o.requires_review?o.tracking_code:null,logisticsStatus:o.status==='approved'&&!o.requires_review?o.logistics_state??null:null}};
   });
 }
 /** @param {string} id @param {{status?:unknown,trackingCode?:unknown,expectedRevision?:unknown}} input @param {string} actor */
 async function dispatch(id,input,actor){
   if(!UUID.test(id)||!Number.isSafeInteger(input?.expectedRevision)||typeof input?.status!=='string'||typeof input?.trackingCode!=='string')throw Error('Atualize o pedido antes de salvar o recebimento.');
   return transaction(pool,name,async c=>{
     // Lock first; reconcileVerifiedPayment uses the same order row lock.
     const locked=await c.query('SELECT id FROM orders WHERE environment=$1 AND id=$2 FOR UPDATE',[environment,id]);if(!locked.rowCount)return null;
     const found=await readDetail(c,id);if(!found)return null;const {row}=found;
     if(row.status!=='approved'||row.requires_review)throw Error('Pagamento não confirmado ou em revisão. Não avance o recebimento.');
     if(row.logistics_managed||(row.fulfillment?.shippingQuote?.simulated===true&&row.dispatch_status==='preparing'&&input.status!=='preparing'))throw Error('Envio controlado pela Central de Logística.');
     if(row.dispatch_revision!==input.expectedRevision)throw Error('O recebimento mudou. Atualize a página.');
     const shipping=row.fulfillment.type==='shipping',flow=shipping?['pending','preparing','shipped','delivered']:['pending','preparing','ready','collected'];
     const oldIndex=flow.indexOf(row.dispatch_status),next=flow.indexOf(/** @type {string} */(input.status));
     if(oldIndex<0||next<oldIndex||next>oldIndex+1)throw Error('Atualize o pedido seguindo a ordem das etapas.');
     const code=/** @type {string} */(input.trackingCode).trim(),previous=row.tracking_code??'';
     if(code&&!/^[-.a-zA-Z0-9]{2,80}$/.test(code)||!shipping&&code)throw Error('Código de rastreamento inválido.');
     const tracking=shipping?(code||previous):'';
     if(shipping&&next<2&&tracking)throw Error('Informe o rastreamento na etapa Enviado.');
     if(shipping&&next>=2&&!tracking)throw Error('Informe o código de rastreamento.');
     if(oldIndex===flow.length-1&&tracking!==previous)throw Error('Recebimento finalizado. Procure o atendimento para correções.');
     if(next===oldIndex&&tracking===previous)return detail(row,found.items);
     const revision=row.dispatch_revision+1;
     await c.query('UPDATE orders SET dispatch_status=$3,tracking_code=$4,dispatch_revision=$5,dispatch_updated_at=now(),updated_at=now() WHERE environment=$1 AND id=$2',[environment,id,input.status,tracking||null,revision]);
     await c.query('INSERT INTO dispatch_changes(environment,order_id,revision,from_status,to_status,tracking_changed,actor) VALUES($1,$2,$3,$4,$5,$6,$7)',[environment,id,revision,row.dispatch_status,input.status,tracking!==previous,actor]);
     await auditEvent(c,environment,actor,'fulfillment_update',id);
     await c.query('INSERT INTO outbox(environment,id,event_key,event_type,payload) VALUES($1,$2,$3,$4,$5)',[environment,randomUUID(),'dispatch:'+id+':'+revision,'order.fulfillment_changed',JSON.stringify({orderId:id,status:input.status,revision})]);
     const updated=await readDetail(c,id);if(!updated)throw Error('Pedido não encontrado.');return detail(updated.row,updated.items);
   });
 }
 /** @param {Client} c */
 async function reportSnapshot(c){
   const counts=(await c.query('SELECT status,count(*) n FROM orders WHERE environment=$1 GROUP BY status ORDER BY status',[environment])).rows.map(r=>({status:r.status,n:number(r.n)}));
   const totals=(await c.query("SELECT count(*) approved,COALESCE(sum(total_cents),0) gross,COALESCE(sum(shipping_cents),0) freight,COALESCE(sum(subtotal_cents),0) products FROM orders WHERE environment=$1 AND status='approved'",[environment])).rows[0];
   const unitRows=(await c.query("SELECT COALESCE(sum(i.quantity),0) units FROM order_items i JOIN orders o ON o.environment=i.environment AND o.id=i.order_id WHERE i.environment=$1 AND o.status='approved'",[environment])).rows[0];
   const top=(await c.query("SELECT i.sku id,(array_agg(i.name ORDER BY o.created_at DESC,o.id DESC))[1] name,sum(i.quantity) units,sum(i.quantity*i.unit_price_cents) revenue FROM order_items i JOIN orders o ON o.environment=i.environment AND o.id=i.order_id WHERE i.environment=$1 AND o.status='approved' GROUP BY i.sku ORDER BY units DESC,i.sku LIMIT 20",[environment])).rows.map(r=>({id:r.id,name:r.name,units:number(r.units),revenueCents:number(r.revenue)}));
   const sources=(await c.query("SELECT "+sourceSql+" source,count(*) orders,sum(o.total_cents) revenue FROM orders o WHERE o.environment=$1 AND o.status='approved' GROUP BY 1 ORDER BY revenue DESC,source",[environment])).rows.map(r=>({source:r.source,orders:number(r.orders),revenueCents:number(r.revenue)}));
   const reviewCount=number((await c.query("SELECT count(*) n FROM orders o WHERE environment=$1 AND (status='review' OR EXISTS(SELECT 1 FROM payment_reviews p WHERE p.environment=o.environment AND p.order_id=o.id))",[environment])).rows[0].n);
   return {counts,grossCents:number(totals.gross),freightCents:number(totals.freight),productsCents:number(totals.products),units:number(unitRows.units),approved:number(totals.approved),top,sources,reviewCount,environment};
 }
 async function report(){return transaction(pool,name,async c=>{await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');return reportSnapshot(c)})}
 async function overview(){return transaction(pool,name,async c=>{await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');const report=await reportSnapshot(c);const recent=(await c.query('SELECT '+columns+' FROM orders o WHERE o.environment=$1 ORDER BY o.created_at DESC,o.id DESC LIMIT 5',[environment])).rows.map(summary);return {report,recent}})}
 return {list,getDetail,publicStatus,dispatch,report,overview};
}
