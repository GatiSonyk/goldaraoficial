// Test-only in-process adapter. No network calls, no real personal data,
// no external payment preference or shipping label.
import {checkoutFingerprint,checkoutRequestKey} from '../checkout-idempotency.mjs';
import {buildShippingRequest,fixtureShippingQuotes,publicShippingQuote} from '../melhor-envio.mjs';
import {validateCart,customerInfo,shippingAddress} from '../checkout.mjs';
import {TERMS_VERSION} from '../privacy-model.mjs';
import {orderAccessCookie,verifyOrderAccess,orderAccessKeyValid} from '../order-access.mjs';
const customerFixture={name:'Teste Goldara',email:'teste@example.com',phone:'00000000000'};
const shippingFixture={cep:'00000000',state:'RS',city:'Teste',district:'Teste',street:'Teste',number:'0',complement:''};
export function simulatedCheckout({schema,origin,accessKey,commerce,orders,config}){
 if(!/^goldara_test_[a-f0-9]{16}$/.test(schema)||!orderAccessKeyValid(accessKey)||!['https://localhost','https://127.0.0.1'].some(s=>origin===s||origin.startsWith(s+':')))throw Error('Simulação exige configuração local exclusiva.');
 const pickupReady=c=>c.fulfillment?.pickup?.enabled===true&&Number.isSafeInteger(c.fulfillment.pickup.preparationDays)&&c.fulfillment.pickup.preparationDays>=0&&!!c.fulfillment.pickup.label;
 const shippingReady=c=>c.fulfillment?.shipping?.enabled===true&&/^\d{8}$/.test(c.fulfillment.shipping.fromPostalCode)&&c.fulfillment.shipping.serviceIds?.some(n=>n===1||n===2)&&Number.isSafeInteger(c.fulfillment.shipping.dispatchDays);
 const ready=c=>pickupReady(c)||shippingReady(c);
 const verify=(req,id)=>verifyOrderAccess(req.headers.cookie||'',id,origin,accessKey);
 function planned(input,c){return validateCart(input,c.products,p=>p.stockAvailable)}
 function quotes(input,c,items){
   if(!shippingReady(c)||String(input.cep).replace(/\D/g,'')!==shippingFixture.cep)throw Error('Simulação: use CEP 00000-000 e configure envio no painel.');
   return fixtureShippingQuotes(buildShippingRequest({items,products:c.products,shipping:c.fulfillment.shipping,destination:shippingFixture.cep}));
 }
 async function freight(data){const c=await config();return {quotes:quotes(data,c,planned(data.items,c)).map(publicShippingQuote)};}
 function customer(data){
   const c=customerInfo(data);
   if(Object.entries(customerFixture).some(([k,v])=>c[k]!==v))throw Error('Somente dados fictícios: Teste Goldara, teste@example.com, 00000000000.');
   return customerFixture;
 }
 function shipment(data){
   const a=shippingAddress(data);
   if(Object.entries(shippingFixture).some(([k,v])=>a[k]!==v))throw Error('Endereço fictício obrigatório: CEP 00000-000, RS, cidade/bairro/rua Teste, número 0, complemento vazio.');
   return shippingFixture;
 }
 async function checkout(data){
   if(data.acceptedTerms!==true||data.termsVersion!==TERMS_VERSION)throw Error('Confirme os termos vigentes.');
   const key=checkoutRequestKey(data.checkoutRequestId);if(!key)throw Error('Atualize a página antes de iniciar a compra.');
   const person=customer(data.customer),f=data.fulfillment;
   if(f.type==='shipping')shipment(f.address);
   const fingerprint=checkoutFingerprint(data,key);
   const previous=await commerce.findIntent(key,fingerprint);
   if(previous){
     const retry=previous.status==='creating'?await commerce.markSimulatedPending(previous.id):previous;
     if(retry.preferenceId!=='sim-'+retry.id||retry.paymentUrl!==null||retry.status!=='pending'||Date.parse(retry.preferenceExpiresAt)<=Date.now())throw Error('Pedido já iniciado. Consulte o painel.');
     return {orderId:previous.id,simulation:true};
   }
   const c=await config(),items=planned(data.items,c);let fulfillment;
   if(f.type==='pickup'&&pickupReady(c))fulfillment={type:'pickup',label:c.fulfillment.pickup.label,days:c.fulfillment.pickup.preparationDays,priceCents:0};
   else if(f.type==='shipping'){
     const offered=quotes({cep:f.address.cep},c,items).find(q=>q.serviceId===f.serviceId);
     if(!offered||f.expectedPriceCents!==offered.priceCents||f.expectedDays!==offered.days)throw Error('Frete fictício alterado. Calcule novamente.');
     fulfillment={type:'shipping',label:offered.name,days:offered.days,priceCents:offered.priceCents,serviceId:offered.serviceId,address:shippingFixture,shippingQuote:offered};
   }else throw Error('Recebimento indisponível.');
   const reserved=await commerce.reserveOrder({requestKey:key,fingerprint,items,shippingCents:fulfillment.priceCents,customer:person,fulfillment,acceptedTerms:true,privacyConsent:data.privacyConsent,trackingApproved:false});
   const order=await commerce.markSimulatedPending(reserved.order.id);
   if(order.status!=='pending'||Date.parse(order.preferenceExpiresAt)<=Date.now())throw Error('Pedido já iniciado. Consulte o painel.');
   return {orderId:order.id,simulation:true};
 }
 async function payment(id,data,actor){
   const order=await commerce.getOrder(id);
   if(!order||order.preferenceId!=='sim-'+id||order.paymentUrl!==null)throw Error('Pedido fictício não encontrado.');
   const status=data?.status;
   if(!['approved','refunded','pending','cancelled'].includes(status))throw Error('Status de simulação inválido.');
   if(['pending','cancelled'].includes(status)&&order.status!=='pending'&&!(status==='cancelled'&&order.status==='cancelled'))throw Error('Pedido não está pendente.');
   if(status==='cancelled'&&order.status==='cancelled')return {result:'duplicate'};
   if(status==='approved'&&!['pending','approved'].includes(order.status)||status==='refunded'&&!['approved','refunded'].includes(order.status))throw Error('Status de simulação inválido.');
   if(status==='approved'&&order.status==='pending'&&Date.parse(order.preferenceExpiresAt)<=Date.now())throw Error('Simulação vencida; não confirme.');
   const paymentId=BigInt('0x'+id.replace(/-/g,'').slice(0,20)).toString();
   const result=await commerce.reconcileVerifiedPayment({environment:'test',orderId:id,externalReference:id,paymentId,status,amountCents:order.totalCents,refundedCents:status==='refunded'?order.totalCents:0,currency:'BRL',providerUpdatedAt:new Date().toISOString()},{simulationActor:actor});
   if(status==='cancelled')return commerce.releaseVerifiedUnpaidOrder({environment:'test',orderId:id,preferenceId:order.preferenceId,providerClosed:true,noSuccessfulOrPendingPayments:true,evidenceReference:'sim-'+id,verifiedAt:new Date().toISOString()},{simulationActor:actor});
   return result;
 }
 return {pickupReady,shippingReady,ready,freight,checkout,payment,cookie:id=>orderAccessCookie(id,origin,accessKey),publicStatus:(req,id)=>verify(req,id)?orders.publicStatus(id):null};
}
