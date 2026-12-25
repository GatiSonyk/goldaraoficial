// Transport contract only. No requests at import and no real purchase activation.
import {createHmac,createHash,timingSafeEqual} from 'node:crypto';
import {canShip} from './checkout.mjs';
const cep=/^\d{8}$/, providerId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const finite=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const cents=v=>{
 if(typeof v!=='number'&&!(typeof v==='string'&&/^\d+(?:\.\d{1,2})?$/.test(v)))throw Error('Valor de frete inválido.');
 const n=Number(v)*100;if(!Number.isFinite(n)||!Number.isSafeInteger(Math.round(n))||Math.abs(n-Math.round(n))>0.0001||n<0||n>10000000000)throw Error('Valor de frete inválido.');return Math.round(n);
};
const numeric=(v,min,max)=>{const n=typeof v==='number'?v:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)?Number(v):NaN;if(!finite(n,min,max))throw Error('Volume inválido.');return n};
export function buildShippingRequest({items,products,shipping,destination}){
 if(shipping?.enabled!==true||!cep.test(shipping.fromPostalCode)||!cep.test(destination)||!Array.isArray(shipping.serviceIds)||!shipping.serviceIds.length||shipping.serviceIds.some(n=>!Number.isSafeInteger(n)||n<=0)||!Number.isSafeInteger(shipping.dispatchDays)||shipping.dispatchDays<0||shipping.dispatchDays>90)throw Error('Configure CEP, transportadoras e prazo de despacho.');
 if(!Array.isArray(items)||!items.length||items.length>20)throw Error('Itens de frete inválidos.');
 const seen=new Set(),lines=items.map(line=>{
   const p=products.find(x=>x.id===line.id);
   if(!p||!canShip(p)||seen.has(line.id)||!Number.isSafeInteger(line.quantity)||line.quantity<1||line.quantity>10||!Number.isSafeInteger(line.priceCents)||line.priceCents<1||p.priceCents!==line.priceCents)throw Error('Produto sem dimensões ou preço alterado.');
   seen.add(line.id);const {weight,width,height,length}=p.shipping;
   if(!finite(weight,0.001,100)||![width,height,length].every(n=>finite(n,0.1,300)))throw Error('Dimensões do produto inválidas.');
   return {id:line.id,width,height,length,weight,insurance_value:line.priceCents/100,quantity:line.quantity};
 });
 return {payload:{from:{postal_code:shipping.fromPostalCode},to:{postal_code:destination},products:lines,services:[...new Set(shipping.serviceIds)].join(','),options:{receipt:false,own_hand:false}},dispatchDays:shipping.dispatchDays};
}
// Persist only bounded commercial data. Reject unknown/duplicated/missing SKUs or
// multi-package prices that do not account for every ordered unit.
export function normalizeShippingQuotes(rows,request,{simulated=false}={}){
 if(!Array.isArray(rows)||rows.length>100)throw Error('Resposta de cotação inválida.');
 const permitted=new Set(request.payload.services.split(',')),expected=new Map(request.payload.products.map(p=>[p.id,p.quantity]));
 const valid=[];
 for(const r of rows){
   try{
     const serviceId=String(r.id);
     if(r.error||!permitted.has(serviceId)||valid.some(q=>q.serviceId===serviceId)||typeof r.name!=='string'||!r.name.trim()||r.name.length>100||typeof r.company?.name!=='string'||!r.company.name.trim()||r.company.name.length>100)continue;
     const priceCents=cents(r.custom_price??r.price),transportDays=numeric(r.custom_delivery_time??r.delivery_time,0,180);
     if(!Number.isInteger(transportDays)||!Array.isArray(r.packages)||!r.packages.length||r.packages.length>30)continue;
     const remaining=new Map(expected);
     const packages=r.packages.map(p=>{
       if(p.format!=='box'||!Array.isArray(p.products)||!p.products.length||p.products.length>20)throw Error('Volume inválido.');
       const contents=p.products.map(x=>{
         if(!remaining.has(x.id)||!Number.isInteger(x.quantity)||x.quantity<1||remaining.get(x.id)<x.quantity)throw Error('Conteúdo do frete divergente.');
         remaining.set(x.id,remaining.get(x.id)-x.quantity);return {id:x.id,quantity:x.quantity};
       });
       return {weight:numeric(p.weight,0.001,100),width:numeric(p.dimensions?.width,0.1,300),height:numeric(p.dimensions?.height,0.1,300),length:numeric(p.dimensions?.length,0.1,300),insuranceCents:cents(p.insurance_value),contents};
     });
     if([...remaining.values()].some(n=>n!==0))continue;
     const expectedInsurance=request.payload.products.reduce((n,p)=>n+cents(p.insurance_value)*p.quantity,0);
     if(packages.reduce((n,p)=>n+p.insuranceCents,0)!==expectedInsurance)continue;
     const carrier=r.company.name.trim(),service=r.name.trim();
     valid.push({serviceId,name:carrier+' — '+service+(simulated?' (simulação)':''),carrier,service,priceCents,transportDays,days:transportDays+request.dispatchDays,dispatchDays:request.dispatchDays,fromPostalCode:request.payload.from.postal_code,toPostalCode:request.payload.to.postal_code,packages,simulated});
   }catch{/* A malformed or unsupported quote is not offered. */}
 }
 return valid.sort((a,b)=>a.priceCents-b.priceCents||a.days-b.days);
}
export const publicShippingQuote=q=>({serviceId:q.serviceId,name:q.name,priceCents:q.priceCents,days:q.days});
export function fixtureShippingQuotes(request){
 const packages=request.payload.products.map(p=>({format:'box',dimensions:{height:p.height*p.quantity,width:p.width,length:p.length},weight:p.weight*p.quantity,insurance_value:p.insurance_value*p.quantity,products:[{id:p.id,quantity:p.quantity}]}));
 const units=request.payload.products.reduce((n,p)=>n+p.quantity,0);
 const rows=[{id:1,name:'Econômico',company:{name:'Transportadora teste A'},custom_price:(1234+(units-1)*300)/100,custom_delivery_time:4,packages},{id:2,name:'Expresso',company:{name:'Transportadora teste B'},custom_price:(1890+(units-1)*450)/100,custom_delivery_time:2,packages}];
 return normalizeShippingQuotes(rows,request,{simulated:true});
}
const events=new Set(['created','pending','released','generated','received','posted','delivered','cancelled','undelivered','paused','suspended']);
export function verifyShippingWebhook(raw,signature,secret){
 if(!Buffer.isBuffer(raw)||raw.length>32000||typeof signature!=='string'||!(/^[A-Za-z0-9+/]{43}=$/.test(signature))||typeof secret!=='string'||secret.length<16)return null;
 const digest=createHmac('sha256',secret).update(raw).digest();if(!timingSafeEqual(digest,Buffer.from(signature,'base64')))return null;
 let data;try{data=JSON.parse(raw.toString('utf8'));}catch{return null;}
 const d=data?.data,status=d?.status;
 if(!events.has(status)||data.event!=='order.'+status||!providerId.test(d.id))return null;
 return {providerId:d.id,eventKey:'me-webhook:'+createHash('sha256').update(raw).digest('hex')};
}
// Exact authenticated endpoint contracts. No implicit retries, no public print
// links. Sandbox mutation operations are never called by the application yet.
export function melhorEnvioGateway({environment,accessToken,userAgent,fetchImpl}){
 if(!['test','live'].includes(environment)||typeof accessToken!=='string'||!accessToken||typeof userAgent!=='string'||!/^.{2,100} \([^()\s]+@[^()\s]+\.[^()\s]+\)$/.test(userAgent)||typeof fetchImpl!=='function')throw Error('Configuração Melhor Envio inválida.');
 const base=environment==='test'?'https://sandbox.melhorenvio.com.br':'https://melhorenvio.com.br';
 async function post(path,payload){
   const r=await fetchImpl(base+'/api/v2'+path,{method:'POST',headers:{Authorization:'Bearer '+accessToken,Accept:'application/json','Content-Type':'application/json','User-Agent':userAgent},body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(8000)});
   if(!r.ok)throw Error('Melhor Envio indisponível ou operação recusada.');return r.json();
 }
 function sandbox(){if(environment!=='test')throw Error('Compra de frete real não habilitada.');}
 function ids(id){if(!providerId.test(id))throw Error('Etiqueta inválida.');return {orders:[id]};}
 return {environment,quote:async request=>normalizeShippingQuotes(await post('/me/shipment/calculate',request.payload),request),tracking:async id=>{
   const data=await post('/me/shipment/tracking',ids(id)),d=data?.[id]??(Array.isArray(data)?data.find(x=>x.id===id):null);
   if(!d||d.id&&d.id!==id||!events.has(d.status))throw Error('Rastreamento não confirmado.');
   const tracking=typeof d.tracking==='string'&&/^[-.a-zA-Z0-9]{2,80}$/.test(d.tracking)?d.tracking:null;
   return {providerId:id,status:d.status,tracking,postedAt:d.posted_at??null,deliveredAt:d.delivered_at??null};
 },sandboxCreateCart:async payload=>{sandbox();return post('/me/cart',payload);},sandboxBuy:async id=>{sandbox();return post('/me/shipment/checkout',ids(id));},sandboxGenerate:async id=>{sandbox();return post('/me/shipment/generate',ids(id));},sandboxPrint:async id=>{sandbox();return post('/me/shipment/print',ids(id));}};
}
