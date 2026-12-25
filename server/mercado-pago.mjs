// No network at import. Instantiate only with explicit credentials and transport.
import {createHmac,createHash,timingSafeEqual} from 'node:crypto';
const paymentId=/^[0-9]{1,30}$/;
const orderId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const states=new Set(['pending','approved','rejected','cancelled','in_process','authorized','refunded','charged_back']);
export function verifyPaymentWebhook({url,headers},secret,now=Date.now()){
 if(typeof secret!=='string'||secret.length<16)return null;
 const q=new URL(url,'https://invalid.example').searchParams,ids=q.getAll('data.id'),type=q.getAll('type');
 if(ids.length!==1||!paymentId.test(ids[0])||type.length>1||(type.length&&type[0]!=='payment'))return null;
 const requestId=headers['x-request-id'],signature=headers['x-signature'];
 if(typeof requestId!=='string'||!/^[a-zA-Z0-9_.-]{1,128}$/.test(requestId)||typeof signature!=='string')return null;
 const parts=signature.split(',').map(s=>s.trim());
 const ts=parts.filter(s=>/^ts=\d{10}(?:\d{3})?$/.test(s)),v1=parts.filter(s=>/^v1=[a-f0-9]{64}$/i.test(s));
 if(parts.length!==2||ts.length!==1||v1.length!==1)return null;
 const timestamp=ts[0].slice(3),ms=Number(timestamp)*(timestamp.length===10?1000:1);
 if(!Number.isFinite(ms)||ms<now-600000||ms>now+60000)return null;
 const canonical='id:'+ids[0]+';request-id:'+requestId+';ts:'+timestamp+';';
 const expected=createHmac('sha256',secret).update(canonical).digest();
 if(!timingSafeEqual(expected,Buffer.from(v1[0].slice(3),'hex')))return null;
 return {paymentId:ids[0],eventKey:'mp-webhook:'+createHash('sha256').update(canonical).digest('hex')};
}
function amount(v){
 if(typeof v!=='number'||!Number.isFinite(v)||v<0||!Number.isSafeInteger(Math.round(v*100))||Math.abs(v*100-Math.round(v*100))>0.0001)throw Error('Valor inválido do provedor.');
 return Math.round(v*100);
}
export function mercadoPagoGateway({environment,accessToken,sellerId,fetchImpl}){
 if(!['test','live'].includes(environment)||typeof accessToken!=='string'||!accessToken.length||!paymentId.test(String(sellerId))||typeof fetchImpl!=='function')throw Error('Configuração do Mercado Pago inválida.');
 async function call(path,options={}){
   const res=await fetchImpl('https://api.mercadopago.com'+path,{...options,headers:{Authorization:'Bearer '+accessToken,Accept:'application/json',...options.headers},redirect:'error',signal:AbortSignal.timeout(8000)});
   if(!res.ok)throw Error('Provedor indisponível.');
   return res.json();
 }
 async function readPayment(id){
   if(!paymentId.test(id))throw Error('Pagamento inválido.');
   const p=await call('/v1/payments/'+id);
   if(String(p.id)!==id||String(p.collector_id)!==String(sellerId)||p.live_mode!==(environment==='live'))throw Error('Origem do pagamento divergente.');
   if(!orderId.test(p.external_reference))return null;
   if(!states.has(p.status)||!Number.isFinite(Date.parse(p.date_last_updated))||typeof p.currency_id!=='string')throw Error('Resposta de pagamento inválida.');
   return {environment,orderId:p.external_reference,externalReference:p.external_reference,paymentId:id,status:p.status,amountCents:amount(p.transaction_amount),refundedCents:amount(p.transaction_amount_refunded??0),currency:p.currency_id,providerUpdatedAt:p.date_last_updated};
 }
 async function searchPayments(id){
   if(!orderId.test(id))throw Error('Pedido inválido.');
   const r=await call('/v1/payments/search?'+new URLSearchParams({external_reference:id,limit:'50',offset:'0'}));
   if(!Array.isArray(r.results)||r.results.length>50)throw Error('Consulta de pagamentos inválida.');
   // Search is discovery only; every hit is re-read via authenticated payment GET.
   return [...new Set(r.results.map(x=>{const id=String(x.id);if(!paymentId.test(id))throw Error('Pagamento inválido.');return id;}))];
 }
 async function createPreference(intent,{origin}){
   const o=new URL(origin);
   if(o.protocol!=='https:'||o.origin!==origin||o.username||o.password||!orderId.test(intent.orderId))throw Error('Origem inválida.');
   const start=new Date(),end=new Date(start.getTime()+30*60000);
   const items=intent.items.map(i=>({id:i.id,title:i.name,quantity:i.quantity,unit_price:i.priceCents/100,currency_id:'BRL'}));
   if(intent.shippingCents)items.push({id:'frete',title:'Frete',quantity:1,unit_price:intent.shippingCents/100,currency_id:'BRL'});
   const limits=intent.items.map(i=>i.installmentsMax).filter(n=>Number.isInteger(n)&&n>=1&&n<=12);
   const r=await call('/checkout/preferences',{method:'POST',headers:{'Content-Type':'application/json','X-Idempotency-Key':intent.orderId},body:JSON.stringify({items,...(limits.length?{payment_methods:{installments:Math.min(...limits)}}:{}),external_reference:intent.orderId,expires:true,expiration_date_from:start.toISOString(),expiration_date_to:end.toISOString(),notification_url:origin+'/loja/api/webhook?source_news=webhooks',back_urls:{success:origin+'/loja/pedido/?order='+intent.orderId,pending:origin+'/loja/pedido/?order='+intent.orderId,failure:origin+'/loja/pedido/?order='+intent.orderId}})});
   const url=environment==='test'?r.sandbox_init_point:r.init_point;
   if(typeof r.id!=='string'||typeof url!=='string')throw Error('Preferência inválida.');
   return {id:r.id,url,expiresAt:end.toISOString()};
 }
 return {environment,readPayment,searchPayments,createPreference};
}
export async function startPaymentCheckout({commerce,gateway,orderId,origin}){
 const intent=await commerce.claimPreferenceCreation(orderId);
 if(!intent)return commerce.getOrder(orderId);
 // Do not retry an ambiguous POST. Persisted claim survives process restart.
 const preference=await gateway.createPreference(intent,{origin});
 return commerce.recordPreference(orderId,preference);
}
