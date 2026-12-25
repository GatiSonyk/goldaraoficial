import {randomUUID} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
import {auditEvent} from './admin-audit.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const queueStates=['blocked','pending','preparing','ready','collected','label_ready','posted','delivered','exception','shipped'];
const stateSql=`CASE WHEN o.status<>'approved' OR EXISTS(SELECT 1 FROM payment_reviews p WHERE p.environment=o.environment AND p.order_id=o.id) THEN 'blocked'
 WHEN s.state IS NOT NULL THEN s.state ELSE o.dispatch_status END`;
export function logisticsRepository(pool,schema,environment,{simulate=false}={}){
 const name=validatedSchema(schema);
 if(!['test','live'].includes(environment)||simulate&&(environment!=='test'||!/^goldara_test_[a-f0-9]{16}$/.test(name)))throw Error('Logística fictícia somente em banco de teste exclusivo.');
 const from=' FROM orders o LEFT JOIN logistics_shipments s ON s.environment=o.environment AND s.order_id=o.id WHERE o.environment=$1';
 const fields=`o.id,o.status,o.created_at,o.dispatch_status,o.dispatch_revision,o.shipping_cents,o.fulfillment->>'type' modality,o.fulfillment->>'label' service,o.fulfillment->'days' days,o.fulfillment->'shippingQuote'->>'simulated' quoted_simulation, o.preference_id='sim-'||o.id::text AND o.payment_url IS NULL simulated, s.state shipment_state,s.revision shipment_revision, ${stateSql} phase`;
 const project=r=>({id:r.id,status:r.status,createdAt:r.created_at,dispatchStatus:r.dispatch_status,dispatchRevision:r.dispatch_revision,modality:r.modality,service:r.service,days:r.days,priceCents:Number(r.shipping_cents),phase:r.phase,shipmentState:r.shipment_state,shipmentRevision:r.shipment_revision,canSimulate:simulate&&r.simulated===true&&r.quoted_simulation==='true'});
 async function list(url){
   const modality=url.searchParams.get('modality')||'',phase=url.searchParams.get('phase')||'',search=(url.searchParams.get('search')||'').trim().toLowerCase(),raw=Number(url.searchParams.get('page')||1),page=Number.isSafeInteger(raw)?Math.max(1,Math.min(10000,raw)):1;
   if(modality&&!['pickup','shipping'].includes(modality)||phase&&!queueStates.includes(phase)||search&&!/^[0-9a-f-]{1,36}$/.test(search))throw Error('Filtro logístico inválido.');
   const params=[environment];let filter=from;
   if(modality){params.push(modality);filter+=' AND o.fulfillment->>\'type\'=$'+params.length}
   if(phase){params.push(phase);filter+=' AND '+stateSql+'=$'+params.length}
   if(search){params.push(search+'%');filter+=' AND o.id::text LIKE $'+params.length}
   return transaction(pool,name,async c=>{
     await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
     const counts=(await c.query('SELECT '+stateSql+' phase,count(*) n'+from+' GROUP BY 1',[environment])).rows;
     const total=Number((await c.query('SELECT count(*) n'+filter,params)).rows[0].n);
     const results=(await c.query('SELECT '+fields+filter+' ORDER BY o.created_at DESC,o.id DESC LIMIT 30 OFFSET $'+(params.length+1),[...params,(page-1)*30])).rows;
     return {simulation:simulate,counts:Object.fromEntries(counts.map(r=>[r.phase,Number(r.n)])),orders:results.map(project),total,page,pageSize:30};
   });
 }
 async function get(id){
   if(!UUID.test(id))return null;
   return transaction(pool,name,async c=>{
     const r=(await c.query('SELECT '+fields+',o.fulfillment->\'shippingQuote\' quote,s.tracking_code,s.updated_at,s.id shipment_id'+from+' AND o.id=$2',[environment,id])).rows[0];if(!r)return null;
     const history=(await c.query('SELECT state,created_at FROM logistics_events WHERE environment=$1 AND order_id=$2 ORDER BY revision DESC LIMIT 30',[environment,id])).rows;
     const q=r.quote;
     return {...project(r),quote:q?{carrier:q.carrier,service:q.service,priceCents:q.priceCents,days:q.days,packages:q.packages?.map(p=>({weight:p.weight,width:p.width,height:p.height,length:p.length,insuranceCents:p.insuranceCents,contents:p.contents}))??[]}:null,trackingCode:r.tracking_code??null,history:history.map(h=>({state:h.state,createdAt:h.created_at}))};
   });
 }
 async function lock(c,id){
   if(!simulate||!UUID.test(id))throw Error('Simulação logística não habilitada.');
   // Same lock order as payment reconciliation and fulfillment.
   const o=(await c.query("SELECT o.*,EXISTS(SELECT 1 FROM payment_reviews p WHERE p.environment=o.environment AND p.order_id=o.id) requires_review FROM orders o WHERE o.environment=$1 AND o.id=$2 FOR UPDATE OF o",[environment,id])).rows[0];
   if(!o||o.preference_id!=='sim-'+id||o.payment_url!==null||o.fulfillment?.type!=='shipping'||o.fulfillment?.shippingQuote?.simulated!==true)throw Error('Somente pedidos de envio fictícios cotados nesta etapa.');
   if(o.status!=='approved'||o.requires_review)throw Error('Pagamento não confirmado ou em revisão.');
   return o;
 }
 async function event(c,id,revision,state,actor){
   await c.query('INSERT INTO logistics_events(environment,order_id,revision,state,actor) VALUES($1,$2,$3,$4,$5)',[environment,id,revision,state,actor]);
   await auditEvent(c,environment,actor,'simulation_logistics',id);
   await c.query("INSERT INTO outbox(environment,id,event_key,event_type,payload) VALUES($1,$2,$3,'logistics.status',$4)",[environment,randomUUID(),'logistics:'+id+':'+revision,JSON.stringify({orderId:id,status:state})]);
 }
 async function label(id,actor,expectedRevision){
   if(!Number.isSafeInteger(expectedRevision))throw Error('Atualize o pedido.');
   return transaction(pool,name,async c=>{
     const o=await lock(c,id);
     const current=(await c.query('SELECT state,revision FROM logistics_shipments WHERE environment=$1 AND order_id=$2',[environment,id])).rows[0];
     if(current)return {state:current.state,revision:current.revision,created:false};
     if(o.dispatch_status!=='preparing'||o.dispatch_revision!==expectedRevision)throw Error('Prepare o pedido e atualize a página antes de gerar a etiqueta.');
     const q=o.fulfillment.shippingQuote;
     if(!Array.isArray(q.packages)||!q.packages.length||q.priceCents!==Number(o.shipping_cents))throw Error('Cotação original ausente ou divergente.');
     const shipmentId=randomUUID(),tracking='DEMO-'+shipmentId.replace(/-/g,'').slice(0,16);
     await c.query("INSERT INTO logistics_shipments(environment,order_id,id,state,tracking_code) VALUES($1,$2,$3,'label_ready',$4)",[environment,id,shipmentId,tracking]);
     await event(c,id,0,'label_ready',actor);
     return {state:'label_ready',revision:0,created:true};
   });
 }
 async function advance(id,actor,{status,expectedRevision}={}){
   if(!['posted','delivered','exception'].includes(status)||!Number.isSafeInteger(expectedRevision))throw Error('Evento logístico inválido.');
   return transaction(pool,name,async c=>{
     const o=await lock(c,id),s=(await c.query('SELECT * FROM logistics_shipments WHERE environment=$1 AND order_id=$2',[environment,id])).rows[0];
     if(!s)throw Error('Gere primeiro a etiqueta fictícia.');
     if(s.state===status)return {state:s.state,revision:s.revision,changed:false};
     if(s.revision!==expectedRevision)throw Error('Rastreio alterado. Atualize a página.');
     const transitions={label_ready:['posted'],posted:['delivered','exception'],exception:['posted','delivered'],delivered:[]};
     if(!transitions[s.state]?.includes(status))throw Error('Transição logística inválida.');
     let dispatch=o.dispatch_status;
     if(status==='posted'&&dispatch==='preparing')dispatch='shipped';
     if(status==='delivered'&&dispatch==='shipped')dispatch='delivered';
     if(status==='delivered'&&dispatch!=='delivered'||status==='posted'&&dispatch!=='shipped'||status==='exception'&&dispatch!=='shipped')throw Error('Situação de recebimento incompatível.');
     if(dispatch!==o.dispatch_status){
       const revision=o.dispatch_revision+1;
       await c.query('UPDATE orders SET dispatch_status=$3,tracking_code=$4,dispatch_revision=$5,dispatch_updated_at=now(),updated_at=now() WHERE environment=$1 AND id=$2',[environment,id,dispatch,s.tracking_code,revision]);
       await c.query('INSERT INTO dispatch_changes(environment,order_id,revision,from_status,to_status,tracking_changed,actor) VALUES($1,$2,$3,$4,$5,$6,$7)',[environment,id,revision,o.dispatch_status,dispatch,o.tracking_code!==s.tracking_code,actor]);
       await c.query("INSERT INTO outbox(environment,id,event_key,event_type,payload) VALUES($1,$2,$3,'order.fulfillment_changed',$4)",[environment,randomUUID(),'dispatch:'+id+':'+revision,JSON.stringify({orderId:id,status:dispatch,revision})]);
     }
     const revision=s.revision+1;
     await c.query('UPDATE logistics_shipments SET state=$3,revision=$4,updated_at=now() WHERE environment=$1 AND order_id=$2',[environment,id,status,revision]);
     await event(c,id,revision,status,actor);
     return {state:status,revision,changed:true};
   });
 }
 // Only trusted server adapters call this method; no raw webhook or browser
 // state is accepted here. This version's shipment IDs are exclusively fictitious.
 async function reconcileFixtureTracking(snapshot){
   if(!simulate||!UUID.test(snapshot?.providerId))throw Error('Rastreio fictício inválido.');
   const lookup=()=>transaction(pool,name,async c=>(await c.query('SELECT order_id,state,revision,tracking_code FROM logistics_shipments WHERE environment=$1 AND id=$2',[environment,snapshot.providerId])).rows[0]);
   let shipment=await lookup();if(!shipment||shipment.state==='delivered')return {result:'ignored'};
   const target=['undelivered','paused','suspended'].includes(snapshot.status)?'exception':snapshot.status;
   if(!['posted','delivered','exception'].includes(target))return {result:'ignored'};
   if(target==='posted'&&shipment.state==='exception')return {result:'manual_review'};
   if(snapshot.tracking!==shipment.tracking_code)throw Error('Rastreio não confirmado.');
   const actor='melhor-envio-fixture';
   if(target==='delivered'&&shipment.state==='label_ready'){
     // A verified delivered snapshot can advance both stages, but never infer
     // posting from an unsigned notification or an empty provider response.
     if(!Number.isFinite(Date.parse(snapshot.postedAt))||!Number.isFinite(Date.parse(snapshot.deliveredAt))||Date.parse(snapshot.postedAt)>Date.parse(snapshot.deliveredAt)||Date.parse(snapshot.deliveredAt)>Date.now()+60000)throw Error('Postagem não confirmada.');
     await advance(shipment.order_id,actor,{status:'posted',expectedRevision:shipment.revision});
     shipment=await lookup();
   }
   if(target==='exception'&&shipment.state==='label_ready')return {result:'manual_review'};
   return advance(shipment.order_id,actor,{status:target,expectedRevision:shipment.revision});
 }
 async function printable(id,actor){
   return transaction(pool,name,async c=>{
     const o=await lock(c,id),s=(await c.query('SELECT * FROM logistics_shipments WHERE environment=$1 AND order_id=$2',[environment,id])).rows[0];
     if(!s||s.state!=='label_ready')throw Error('Etiqueta fictícia disponível somente antes da postagem.');
     await auditEvent(c,environment,actor,'simulation_logistics',id);
     return {orderId:id,trackingCode:s.tracking_code,service:o.fulfillment.shippingQuote.service,packages:o.fulfillment.shippingQuote.packages.map(p=>({weight:p.weight,width:p.width,height:p.height,length:p.length}))};
   });
 }
 return {list,get,label,advance,printable,reconcileFixtureTracking};
}
