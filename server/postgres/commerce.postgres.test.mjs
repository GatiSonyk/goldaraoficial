import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import {migrateCommerce,transaction} from './connection.mjs';
import {commerceRepository} from './commerce-repository.mjs';
import {outboxRepository} from './outbox.mjs';
import {newConsent,TERMS_VERSION} from '../privacy-model.mjs';

const connectionString=process.env.GOLDARA_TEST_DATABASE_URL;
if(!connectionString)throw Error('Configure GOLDARA_TEST_DATABASE_URL para um PostgreSQL descartável.');
const u=new URL(connectionString);
if(!['postgres:','postgresql:'].includes(u.protocol)||!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/goldara_shop_test'||u.username!=='goldara_test'||u.search||u.hash)throw Error('Testes só podem usar o banco local e descartável goldara_shop_test, usuário goldara_test.');
const sku=(id,stock=1,priceCents=1000)=>({sku:id,name:'Produto fictício '+id,active:true,priceCents,stockOnHand:stock});
const line=(id,q=1,p=1000)=>({id,name:'Nome não confiado',quantity:q,priceCents:p});
const intent=(items,key=randomUUID())=>({requestKey:key,fingerprint:createHash('sha256').update(JSON.stringify({key,items})).digest('hex'),items,shippingCents:0,customer:{name:'Cliente de teste',email:'teste@example.com',phone:'11999999999'},fulfillment:{type:'pickup'}});
const payment=(orderId,paymentId='123456',overrides={})=>({environment:'test',orderId,externalReference:orderId,paymentId,status:'approved',amountCents:1000,currency:'BRL',refundedCents:0,providerUpdatedAt:new Date().toISOString(),...overrides});
const pref=(id,expiresAt=new Date(Date.now()+1800000).toISOString())=>({id,url:'https://sandbox.mercadopago.com.br/checkout/teste',expiresAt});
async function fixture(t){
 const pool=new pg.Pool({connectionString,max:8,connectionTimeoutMillis:5000});
 const schema='goldara_test_'+randomBytes(8).toString('hex');
 t.after(async()=>{try{await pool.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE')}finally{await pool.end()}});
 assert.equal((await migrateCommerce(pool,schema)).applied,true);
 return {pool,schema,repo:commerceRepository(pool,schema,'test'),outbox:outboxRepository(pool,schema,'test'),query:(sql,args=[])=>transaction(pool,schema,c=>c.query(sql,args))};
}
test('migração PostgreSQL versionada, isolada e repetível',async t=>{
 const {pool,schema,repo}=await fixture(t);assert.equal((await migrateCommerce(pool,schema)).applied,false);await assert.rejects(migrateCommerce(pool,'public'),/Schema exclusivo/);
 await repo.createSku(sku('capa'));const live=commerceRepository(pool,schema,'live');assert.equal(await live.getStock('capa'),null);
 await live.createSku(sku('capa',3));assert.deepEqual(await live.getStock('capa'),{onHand:3,reserved:0,available:3});assert.deepEqual(await repo.getStock('capa'),{onHand:1,reserved:0,available:1});
 await assert.rejects(repo.createSku(sku('capa',10)),/SKU já existe/);
});
test('duas compras concorrentes pelo último item: somente uma reserva',async t=>{
 const {repo,query}=await fixture(t);await repo.createSku(sku('capa'));
 const results=await Promise.allSettled([repo.reserveOrder(intent([line('capa')])),repo.reserveOrder(intent([line('capa')]))]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(results.filter(x=>x.status==='rejected').length,1);
 assert.deepEqual(await repo.getStock('capa'),{onHand:1,reserved:1,available:0});
 assert.equal((await query('SELECT count(*) n FROM orders')).rows[0].n,'1');
 assert.equal((await query('SELECT count(*) n FROM stock_movements')).rows[0].n,'1');
});
test('reenvio concorrente da mesma intenção não duplica pedido ou reserva',async t=>{
 const {repo,query}=await fixture(t);await repo.createSku(sku('cabo',2));
 const data=intent([line('cabo')]);const [a,b]=await Promise.all([repo.reserveOrder(data),repo.reserveOrder(data)]);
 assert.equal(a.order.id,b.order.id);assert.equal(Number(a.created)+Number(b.created),1);assert.deepEqual(await repo.getStock('cabo'),{onHand:2,reserved:1,available:1});
 await assert.rejects(repo.reserveOrder({...data,fingerprint:'1'.repeat(64)}),/Chave de compra/);
 await repo.recordPreference(a.order.id,pref('pref-safe'));const replay=await repo.reserveOrder(data);assert.equal(replay.order.preferenceId,'pref-safe');
 assert.equal((await query('SELECT count(*) n FROM orders')).rows[0].n,'1');
});
test('revalidação de preço e estoque reverte carrinho inteiro, inclusive reserva anterior',async t=>{
 const {repo,query}=await fixture(t);await repo.createSku(sku('a',2));await repo.createSku(sku('b',0));
 await assert.rejects(repo.reserveOrder(intent([line('a'),line('b')])),/Preço, condição ou estoque alterado/);
 await assert.rejects(repo.reserveOrder(intent([line('a',1,1)])),/Preço, condição ou estoque alterado/);
 assert.deepEqual(await repo.getStock('a'),{onHand:2,reserved:0,available:2});assert.equal((await query('SELECT count(*) n FROM orders')).rows[0].n,'0');assert.equal((await query('SELECT count(*) n FROM stock_movements')).rows[0].n,'0');assert.equal((await query('SELECT count(*) n FROM outbox')).rows[0].n,'0');
});
test('aprovação concorrente consome reserva uma vez; preferência tardia não regride; estorno não devolve estoque',async t=>{
 const {repo,query}=await fixture(t);await repo.createSku(sku('pelicula',2));
 const {order}=await repo.reserveOrder(intent([line('pelicula')]));
 const p=payment(order.id);const results=await Promise.all([repo.reconcileVerifiedPayment(p),repo.reconcileVerifiedPayment(p)]);
 assert.deepEqual(results.map(x=>x.result).sort(),['approved','duplicate']);
 assert.equal((await repo.recordPreference(order.id,pref('pref-late'))).status,'approved');
 assert.deepEqual(await repo.getStock('pelicula'),{onHand:1,reserved:0,available:1});
 assert.equal((await repo.reconcileVerifiedPayment(payment(order.id,'123456',{status:'pending',providerUpdatedAt:new Date(Date.now()+1000).toISOString()}))).result,'stale');
 const refund=payment(order.id,'123456',{status:'refunded',refundedCents:1000,providerUpdatedAt:new Date(Date.now()+2000).toISOString()});
 assert.equal((await repo.reconcileVerifiedPayment(refund)).result,'refunded');assert.equal((await repo.reconcileVerifiedPayment(refund)).result,'duplicate');assert.equal((await repo.getOrder(order.id)).status,'refunded');
 assert.deepEqual(await repo.getStock('pelicula'),{onHand:1,reserved:0,available:1});assert.equal((await query("SELECT count(*) n FROM outbox WHERE event_type='payment.approved'")).rows[0].n,'1');
});
test('valor divergente e pagamento em dobro entram em revisão sem duplicar baixa',async t=>{
 const {repo,query}=await fixture(t);await repo.createSku(sku('fone',2));const {order}=await repo.reserveOrder(intent([line('fone')]));
 assert.equal((await repo.reconcileVerifiedPayment(payment(order.id,'1001',{amountCents:10}))).result,'review');assert.equal((await repo.getOrder(order.id)).status,'review');assert.equal((await repo.getStock('fone')).reserved,1);
 assert.equal((await repo.reconcileVerifiedPayment(payment(order.id,'1002'))).result,'approved');
 assert.equal((await repo.reconcileVerifiedPayment(payment(order.id,'1003'))).result,'review');assert.equal((await repo.getOrder(order.id)).status,'approved');
 assert.deepEqual(await repo.getStock('fone'),{onHand:1,reserved:0,available:1});
 assert.equal((await query('SELECT count(*) n FROM payment_reviews')).rows[0].n,'2');
});
test('reserva só libera com encerramento verificado; recebimento tardio não tira estoque de outra venda',async t=>{
 const {repo}=await fixture(t);await repo.createSku(sku('carregador'));
 const {order}=await repo.reserveOrder(intent([line('carregador')]));await repo.recordPreference(order.id,pref('pref-closed',new Date(Date.now()-1000).toISOString()));
 const proof={environment:'test',orderId:order.id,preferenceId:'pref-closed',providerClosed:true,noSuccessfulOrPendingPayments:true,evidenceReference:'test-provider-proof',verifiedAt:new Date().toISOString()};
 await assert.rejects(repo.releaseVerifiedUnpaidOrder({...proof,providerClosed:false}),/Encerramento não comprovado/);
 assert.equal((await repo.reconcileVerifiedPayment(payment(order.id,'456',{status:'rejected'}))).result,'observed');assert.equal((await repo.getStock('carregador')).available,0);
 assert.equal((await repo.releaseVerifiedUnpaidOrder(proof)).released,true);assert.equal((await repo.releaseVerifiedUnpaidOrder(proof)).released,false);
 const next=await repo.reserveOrder(intent([line('carregador')]));assert.equal(next.created,true);
 assert.equal((await repo.reconcileVerifiedPayment(payment(order.id,'789'))).result,'review');assert.equal((await repo.getOrder(order.id)).status,'review');
 assert.deepEqual(await repo.getStock('carregador'),{onHand:1,reserved:1,available:0});
});
test('outbox: concorrência SKIP LOCKED, lease, retry e deduplicação',async t=>{
 const {repo,outbox,query}=await fixture(t);await repo.createSku(sku('capa',4));await Promise.all([1,2,3,4].map(()=>repo.reserveOrder(intent([line('capa')]))));
 const [a,b]=await Promise.all([outbox.claim(2,60),outbox.claim(2,60)]);
 assert.equal(a.length,2);assert.equal(b.length,2);assert.equal(new Set([...a,...b].map(x=>x.id)).size,4);
 const x=a[0];assert.equal(await outbox.acknowledge(x.id,randomUUID()),false);assert.equal(await outbox.acknowledge(x.id,x.lease_token),true);assert.equal(await outbox.acknowledge(x.id,x.lease_token),false);
 const y=a[1];assert.equal(await outbox.retry(y.id,y.lease_token,'provider_timeout',1),true);
 await query("UPDATE outbox SET available_at=now()-interval '1 second' WHERE id=$1",[y.id]);
 const [again]=await outbox.claim(1,60);assert.equal(again.id,y.id);assert.equal(again.attempts,2);assert.notEqual(again.lease_token,y.lease_token);
 assert.equal(await outbox.acknowledge(y.id,y.lease_token),false);assert.equal(await outbox.acknowledge(again.id,again.lease_token),true);
 const z=b[0];await query("UPDATE outbox SET leased_until=now()-interval '1 second',attempts=8 WHERE id=$1",[z.id]);
 await outbox.claim(1,60);assert.equal((await query('SELECT state FROM outbox WHERE id=$1',[z.id])).rows[0].state,'dead');
});
test('o mesmo pagamento não pode aprovar dois pedidos concorrentes',async t=>{
 const {repo,query}=await fixture(t);await repo.createSku(sku('capa',2));
 const [a,b]=await Promise.all([repo.reserveOrder(intent([line('capa')])),repo.reserveOrder(intent([line('capa')]))]);
 const results=await Promise.all([repo.reconcileVerifiedPayment(payment(a.order.id,'9001')),repo.reconcileVerifiedPayment(payment(b.order.id,'9001'))]);
 assert.deepEqual(results.map(x=>x.result).sort(),['approved','review']);
 assert.equal((await query('SELECT count(*) n FROM payment_attempts')).rows[0].n,'1');
 assert.deepEqual(await repo.getStock('capa'),{onHand:1,reserved:1,available:0});
});
test('preferência vencida não libera pendência; estorno de valor incerto exige revisão',async t=>{
 const {repo}=await fixture(t);await repo.createSku(sku('cabo',2));
 const a=await repo.reserveOrder(intent([line('cabo')]));await repo.recordPreference(a.order.id,pref('pref-pending',new Date(Date.now()-1000).toISOString()));
 await repo.reconcileVerifiedPayment(payment(a.order.id,'9002',{status:'pending'}));
 const proof={environment:'test',orderId:a.order.id,preferenceId:'pref-pending',providerClosed:true,noSuccessfulOrPendingPayments:true,evidenceReference:'test-evidence',verifiedAt:new Date().toISOString()};
 await assert.rejects(repo.releaseVerifiedUnpaidOrder(proof),/Pagamento incerto/);
 const b=await repo.reserveOrder(intent([line('cabo')]));await repo.reconcileVerifiedPayment(payment(b.order.id,'9003'));
 assert.equal((await repo.reconcileVerifiedPayment(payment(b.order.id,'9003',{status:'refunded',refundedCents:100,providerUpdatedAt:new Date(Date.now()+1000).toISOString()}))).result,'review');
 assert.equal((await repo.getOrder(b.order.id)).status,'approved');assert.deepEqual(await repo.getStock('cabo'),{onHand:1,reserved:1,available:0});
});

test('PostgreSQL guarda escolha e contrato separados; atribuição sem consentimento é descartada',async t=>{
 const {repo,query}=await fixture(t);await repo.createSku(sku('capa',3));
 const attr={utm_source:'instagram',utm_medium:'direct',utm_content:'eu_quero',utm_campaign:'goldara_capa',email:'privado@example.com'};
 const a=await repo.reserveOrder({...intent([line('capa')]),acceptedTerms:true,trackingApproved:true,attribution:attr});
 const b=await repo.reserveOrder({...intent([line('capa')]),acceptedTerms:true,trackingApproved:true,privacyConsent:newConsent(true,false),attribution:attr});
 const first=(await query('SELECT attribution,privacy_context FROM orders WHERE id=$1',[a.order.id])).rows[0];
 const second=(await query('SELECT attribution,privacy_context FROM orders WHERE id=$1',[b.order.id])).rows[0];
 assert.deepEqual(first.attribution,{});assert.equal(first.privacy_context.optionalConsent,null);assert.equal(first.privacy_context.contract.termsVersion,TERMS_VERSION);
 assert.deepEqual(second.attribution,{utm_source:'instagram',utm_medium:'direct',utm_content:'eu_quero',utm_campaign:'goldara_capa'});assert.equal(second.privacy_context.optionalConsent.marketing,false);
 assert.ok(!JSON.stringify(second).includes('privado@example.com'));
});

test('pipeline: criação exclusiva, webhook durável, retry, baixa única, caixa de entrada e reserva pendente',async t=>{
 const {repo,pool,schema,query}=await fixture(t);
 const {paymentPipeline}=await import('./payment-pipeline.mjs');
 const {notificationRepository}=await import('./notifications.mjs');
 const {mercadoPagoGateway,startPaymentCheckout}=await import('../mercado-pago.mjs');
 const {createHmac}=await import('node:crypto');
 await repo.createSku(sku('pipeline',3));
 const {order}=await repo.reserveOrder(intent([line('pipeline')]));
 let posts=0,fail=true,status='pending',paymentOrder=order.id, providerTimestamp=Date.now();
 const gateway=mercadoPagoGateway({environment:'test',accessToken:'TEST-FAKE',sellerId:'456',fetchImpl:async(url,options)=>{
   if(options.method==='POST'){posts++;return Response.json({id:'pref-fixture-'+order.id,sandbox_init_point:'https://sandbox.mercadopago.com.br/checkout/fixture'});}
   if(fail)throw Error('indisponibilidade fictícia');
   if(url.includes('/search?'))return Response.json({results:[{id:123}]});
   return Response.json({id:123,collector_id:456,live_mode:false,external_reference:paymentOrder,status,transaction_amount:10,currency_id:'BRL',date_last_updated:new Date(providerTimestamp).toISOString(),payer:{email:'fake@example.com'}});
 }});
 const start=()=>startPaymentCheckout({commerce:repo,gateway,orderId:order.id,origin:'https://example.com'});
 await Promise.all([start(),start(),start()]);assert.equal(posts,1);assert.equal((await repo.getOrder(order.id)).status,'pending');
 const pipeline=paymentPipeline({pool,schema,environment:'test',gateway,webhookSecret:'fixture-webhook-secret-only',commerce:repo});
 const ts=String(Math.floor(Date.now()/1000));
 const sign=requestId=>({url:'/loja/api/webhook?type=payment&data.id=123',headers:{'x-request-id':requestId,'x-signature':'ts='+ts+',v1='+createHmac('sha256','fixture-webhook-secret-only').update('id:123;request-id:'+requestId+';ts:'+ts+';').digest('hex')}});
 assert.equal((await pipeline.acceptWebhook({...sign('a'),headers:{}})).status,401);
 await Promise.all([pipeline.acceptWebhook(sign('a')),pipeline.acceptWebhook(sign('a'))]);
 assert.equal((await query("SELECT count(*) n FROM outbox WHERE event_type='payment.webhook_received'")).rows[0].n,'1');
 assert.deepEqual(await pipeline.runBatch(),{processed:0,retried:1});
 await query("UPDATE outbox SET available_at=now() WHERE event_type='payment.webhook_received'");
 fail=false;assert.deepEqual(await pipeline.runBatch(),{processed:1,retried:0});
 assert.deepEqual(await repo.getStock('pipeline'),{onHand:3,reserved:1,available:2});
 status='cancelled';providerTimestamp+=1000;await pipeline.schedulePending();await pipeline.runBatch();
 assert.equal((await repo.getOrder(order.id)).status,'pending');assert.equal((await repo.getStock('pipeline')).reserved,1);
 status='approved';providerTimestamp+=1000;
 await Promise.all([pipeline.acceptWebhook(sign('b')),pipeline.acceptWebhook(sign('c'))]);
 await Promise.all([pipeline.runBatch(),pipeline.runBatch()]);
 assert.equal((await repo.getOrder(order.id)).status,'approved');assert.deepEqual(await repo.getStock('pipeline'),{onHand:2,reserved:0,available:2});
 assert.equal((await query("SELECT count(*) n FROM stock_movements WHERE kind='consume'")).rows[0].n,'1');
 const notifications=notificationRepository(pool,schema,'test'),inbox=await notifications.list();
 assert.equal(inbox.unread,4);assert.ok(!JSON.stringify(inbox).includes('fake@example.com'));
 assert.equal(inbox.notifications.filter(n=>n.type==='payment.approved').length,1);
 assert.equal(await notifications.markRead(inbox.notifications[0].id),true);assert.equal(await notifications.markRead(inbox.notifications[0].id),true);
 assert.equal((await notifications.list()).unread,3);assert.equal((await notificationRepository(pool,schema,'live').list()).unread,0);
 assert.equal((await query("SELECT count(*) n FROM outbox WHERE event_type='order.reserved' AND state='pending'")).rows[0].n,'1');
});
