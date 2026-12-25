import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {verifyPaymentWebhook,mercadoPagoGateway,startPaymentCheckout} from './mercado-pago.mjs';
const secret='fixture-webhook-secret-only',now=Date.now();
function signed(id='123',ts=String(Math.floor(now/1000)),requestId='test-request'){
 const canonical='id:'+id+';request-id:'+requestId+';ts:'+ts+';';
 return {url:'/loja/api/webhook?type=payment&data.id='+id,headers:{'x-request-id':requestId,'x-signature':'ts='+ts+',v1='+createHmac('sha256',secret).update(canonical).digest('hex')}};
}
test('webhook: assinatura genuína, replay identificável e mensagens inválidas',()=>{
 const req=signed();const a=verifyPaymentWebhook(req,secret,now);assert.equal(a.paymentId,'123');assert.equal(verifyPaymentWebhook(req,secret,now).eventKey,a.eventKey);
 assert.equal(verifyPaymentWebhook({...req,url:req.url.replace('123','456')},secret,now),null);
 assert.equal(verifyPaymentWebhook({...req,url:req.url+'&data.id=123'},secret,now),null);
 assert.equal(verifyPaymentWebhook({...req,headers:{...req.headers,'x-request-id':'alterado'}},secret,now),null);
 assert.equal(verifyPaymentWebhook(signed('123',String(Math.floor(now/1000)-601)),secret,now),null);
 assert.equal(verifyPaymentWebhook(signed('123',String(now)),secret,now).paymentId,'123');
});
const fixture=(id,extras={})=>({id:123,collector_id:456,live_mode:false,external_reference:id,status:'approved',currency_id:'BRL',transaction_amount:10.01,transaction_amount_refunded:0,date_last_updated:new Date().toISOString(),payer:{email:'fake@example.com'},...extras});
test('consulta autentica, valida conta/ambiente e minimiza o retorno',async()=>{
 const id=randomUUID();let payload=fixture(id);
 const gateway=mercadoPagoGateway({environment:'test',accessToken:'TEST-FAKE',sellerId:'456',fetchImpl:async(url,options)=>{assert.equal(url,'https://api.mercadopago.com/v1/payments/123');assert.equal(options.headers.Authorization,'Bearer TEST-FAKE');assert.equal(options.redirect,'error');return Response.json(payload)}});
 const p=await gateway.readPayment('123');assert.equal(p.amountCents,1001);assert.equal(p.orderId,id);assert.equal(p.payer,undefined);
 for(const extra of [{collector_id:1},{live_mode:true},{id:124},{transaction_amount:10.001}]){payload=fixture(id,extra);await assert.rejects(gateway.readPayment('123'));}
 payload=fixture('outro-projeto');assert.equal(await gateway.readPayment('123'),null);
});
test('preferência única: referência, total, limites e nenhum retry após POST ambíguo',async()=>{
 const id=randomUUID(),intent={orderId:id,shippingCents:500,items:[{id:'capa',name:'Capa',quantity:2,priceCents:1000,installmentsMax:4}]};
 let sends=0,claimed=false;
 const gateway=mercadoPagoGateway({environment:'test',accessToken:'TEST-FAKE',sellerId:'456',fetchImpl:async(url,options)=>{sends++;assert.equal(url,'https://api.mercadopago.com/checkout/preferences');assert.equal(options.headers['X-Idempotency-Key'],id);const p=JSON.parse(options.body);assert.equal(p.external_reference,id);assert.equal(p.items.reduce((n,i)=>n+i.quantity*i.unit_price,0),25);assert.equal(p.payment_methods.installments,4);assert.equal(new URL(p.back_urls.success).searchParams.get('order'),id);throw Error('timeout fictício')}});
 const commerce={claimPreferenceCreation:async()=>{if(claimed)return null;claimed=true;return intent},getOrder:async()=>({id,status:'creating'}),recordPreference:async()=>assert.fail('Sem resposta não registre preferência')};
 await assert.rejects(startPaymentCheckout({commerce,gateway,orderId:id,origin:'https://example.com'}));
 assert.equal((await startPaymentCheckout({commerce,gateway,orderId:id,origin:'https://example.com'})).status,'creating');assert.equal(sends,1);
});
