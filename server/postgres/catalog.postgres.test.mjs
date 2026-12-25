import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {migrateCommerce,transaction} from './connection.mjs';
import {commerceRepository} from './commerce-repository.mjs';
import {catalogRepository} from './catalog-repository.mjs';
import {createCatalogHomologation,validateTestTarget} from './catalog-homologation.mjs';
import {passwordHash} from '../admin-auth.mjs';
const connectionString=process.env.GOLDARA_TEST_DATABASE_URL;
const origin='https://localhost:8443';
const seed={merchant:{legalName:'Teste'},fulfillment:{pickup:{enabled:false},shipping:{enabled:false,serviceIds:[]}}};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=','base64');
const photo='/loja/media/teste.png';
const basic=(id='capa')=>({id,name:'Capa teste',category:'capas',brand:'Teste',description:'Capa resistente',compatibility:'iPhone',condition:'Novo',warranty:'Garantia teste',priceCents:1000,stockAvailable:2,active:true,images:[photo],shipping:{enabled:false},instagramUrl:'https://instagram.com/reel/Test123/?igsh=test',metaCondition:'new'});
const intent=(id='capa')=>({requestKey:randomUUID(),fingerprint:createHash('sha256').update(randomUUID()).digest('hex'),items:[{id,name:'Ignorado',quantity:1,priceCents:1000}],shippingCents:0,customer:{name:'Teste',email:'teste@example.com',phone:'11999999999'},fulfillment:{type:'pickup'}});
async function fixture(t,{beforeMigration=false}={}){
 const schema='goldara_test_'+randomBytes(8).toString('hex');
 validateTestTarget(connectionString,schema,origin);
 const pool=new pg.Pool({connectionString,max:8,connectionTimeoutMillis:5000});
 const mediaDir=await mkdtemp(join(tmpdir(),'goldara-catalog-test-'));
 t.after(async()=>{try{await pool.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE')}finally{await pool.end();await rm(mediaDir,{recursive:true,force:true})}});
 await writeFile(join(mediaDir,'teste.png'),png);
 if(beforeMigration){
   const sql=await readFile(new URL('./001-commerce.sql',import.meta.url),'utf8');
   await transaction(pool,schema,async c=>{await c.query('CREATE SCHEMA "'+schema+'"');await c.query('CREATE TABLE schema_migrations(version integer PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');await c.query(sql);await c.query('INSERT INTO schema_migrations(version,checksum) VALUES(1,$1)',[createHash('sha256').update(sql).digest('hex')]);});
   await commerceRepository(pool,schema,'test').createSku({sku:'v1-original',name:'Original',active:true,priceCents:999,stockOnHand:4});
 }
 await migrateCommerce(pool,schema);
 const catalog=catalogRepository(pool,schema,'test',{mediaDir});
 await catalog.initialize(seed);
 const repo=commerceRepository(pool,schema,'test');
 return {schema,pool,mediaDir,catalog,repo,query:(sql,args=[])=>transaction(pool,schema,c=>c.query(sql,args))};
}
test('migração v2 preserva dados v1, não altera checksum e aceita rascunho sem preço',async t=>{
 const {pool,schema,catalog,repo,query}=await fixture(t,{beforeMigration:true});
 assert.deepEqual(await repo.getStock('v1-original'),{onHand:4,reserved:0,available:4});
 assert.equal((await migrateCommerce(pool,schema)).applied,false);
 const draft={...basic(),active:false,priceCents:null,images:[]};
 await catalog.save({revision:(await catalog.list()).revision,product:draft},undefined,'admin-test');
 const result=(await catalog.list()).products[0];assert.equal(result.priceCents,null);assert.equal(result.active,false);
 assert.deepEqual(await repo.getStock('capa'),{onHand:2,reserved:0,available:2});
 await assert.rejects(repo.reserveOrder(intent()),/alterado/);
 await assert.rejects(catalog.save({revision:(await catalog.list()).revision,product:{...draft,active:true}},'capa','admin-test'),/Para publicar/);
 assert.equal((await query('SELECT COUNT(*) n FROM schema_migrations')).rows[0].n,'8');
});
test('catálogo, estoque e reservas compartilham SKU; revisão antiga nunca repõe unidade vendida',async t=>{
 const {catalog,repo,query}=await fixture(t);
 await catalog.save({revision:(await catalog.list()).revision,product:basic()},undefined,'admin-test');
 const old=await catalog.list();const {order}=await repo.reserveOrder(intent());
 const held=await catalog.list();assert.equal(held.products[0].stockAvailable,1);assert.equal(held.products[0].stockCommitted,1);
 await assert.rejects(catalog.save({revision:old.revision,product:basic()},'capa','admin-test'),/catálogo ou estoque mudou/);
 await catalog.save({revision:held.revision,product:{...basic(),name:'Capa editada',stockAvailable:3}},'capa','admin-test');
 assert.deepEqual(await repo.getStock('capa'),{onHand:4,reserved:1,available:3});
 const beforePaid=await catalog.list();
 await repo.reconcileVerifiedPayment({environment:'test',orderId:order.id,externalReference:order.id,paymentId:'99',status:'approved',amountCents:1000,currency:'BRL',providerUpdatedAt:new Date().toISOString()});
 assert.deepEqual(await repo.getStock('capa'),{onHand:3,reserved:0,available:3});
 await assert.rejects(catalog.save({revision:beforePaid.revision,product:{...basic(),stockAvailable:3}},'capa','admin-test'),/catálogo ou estoque mudou/);
 const s=await catalog.list();await catalog.save({revision:s.revision,product:{...basic(),stockAvailable:3,priceCents:1500}},'capa','admin-test');
 await assert.rejects(repo.reserveOrder(intent()),/alterado/);
 assert.equal((await query('SELECT count(*) n FROM catalog_stock_adjustments')).rows[0].n,'2');
 assert.equal((await query("SELECT count(*) n FROM outbox WHERE event_type='catalog.product_changed'")).rows[0].n,'3');
});
test('ajuste de estoque e reserva realmente concorrentes: apenas uma operação pode vencer',async t=>{
 const {catalog,repo}=await fixture(t);
 await catalog.save({revision:(await catalog.list()).revision,product:{...basic(),stockAvailable:1}},undefined,'admin-test');
 const {revision}=await catalog.list();
 const results=await Promise.allSettled([catalog.save({revision,product:{...basic(),stockAvailable:0}},'capa','admin-test'),repo.reserveOrder(intent())]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const stock=await repo.getStock('capa');assert.equal(stock.available,0);
 assert.deepEqual(stock,results[0].status==='fulfilled'?{onHand:0,reserved:0,available:0}:{onHand:1,reserved:1,available:0});
});
test('edição concorrente, variante duplicada e isolamento entre ambientes',async t=>{
 const {catalog,pool,schema,mediaDir}=await fixture(t);
 const base={...basic(),groupId:'capa-modelos',model:'iPhone 17',color:'Preto'};
 const rev=(await catalog.list()).revision;
 const results=await Promise.allSettled([catalog.save({revision:rev,product:base},undefined,'admin-test'),catalog.save({revision:rev,product:{...base,id:'capa-duplicada'}},undefined,'admin-test')]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const current=await catalog.list();assert.equal(current.products.length,1);
 await assert.rejects(catalog.save({revision:current.revision,product:{...base,id:'capa-nova'}},undefined,'admin-test'),/Já existe uma variante/);
 const live=catalogRepository(pool,schema,'live',{mediaDir});await live.initialize(seed);assert.equal((await live.list()).products.length,0);
 await live.save({revision:(await live.list()).revision,product:{...base,stockAvailable:9}},undefined,'live-admin-test');
 assert.equal((await catalog.list()).products[0].stockAvailable,2);assert.equal((await live.list()).products[0].stockAvailable,9);
});
test('configuração, mídia e SEO: validação compartilhada e persistência após nova instância',async t=>{
 const {catalog,pool,schema,mediaDir}=await fixture(t);
 await assert.rejects(catalog.save({revision:(await catalog.list()).revision,product:{...basic(),images:['/loja/media/inexistente.png']}},undefined,'admin-test'),/Envie as fotos/);
 await catalog.save({revision:(await catalog.list()).revision,product:basic()},undefined,'admin-test');
 const p=(await catalog.list()).products[0];assert.equal(p.instagramUrl,'https://www.instagram.com/reel/Test123/');assert.ok(p.seoTitle);assert.ok(p.seoDescription);
 const settings=await catalog.settings();
 await catalog.saveSettings({revision:settings.revision,pickup:{enabled:true,label:'Retirar em loja',preparationDays:2},shipping:{enabled:false,serviceIds:[]}},'admin-test');
 const restarted=catalogRepository(pool,schema,'test',{mediaDir});await restarted.initialize({merchant:{legalName:'Não sobrescrever'},fulfillment:{}});
 assert.equal((await restarted.settings()).merchant.legalName,'Teste');assert.equal((await restarted.settings()).fulfillment.pickup.preparationDays,2);
 assert.equal((await restarted.list()).products.length,1);
});
test('HTTP do painel existente usa PostgreSQL em homologação e bloqueia ações de venda',async t=>{
 const {schema,mediaDir,repo,query}=await fixture(t);
 const auth={username:'homologacao-admin',passwordHash:await passwordHash('senha-de-teste-123')};
 let app=await createCatalogHomologation({connectionString,schema,origin,mediaDir,adminCredentials:auth});
 t.after(async()=>{if(app)await app.close()});
 async function start(){await app.listen({host:'127.0.0.1',port:0});return 'http://127.0.0.1:'+app.server.address().port;}
 let base=await start(),cookie='',csrf='';
 const call=(route,method='GET',data,extra={})=>fetch(base+'/loja/admin/api/'+route,{method,headers:{Origin:origin,Cookie:cookie,'x-csrf-token':csrf,...(data!==undefined?{'Content-Type':'application/json'}:{}),...extra},body:data!==undefined?JSON.stringify(data):undefined});
 const json=async(r,status=200)=>{const d=await r.json();assert.equal(r.status,status,JSON.stringify(d));return d};
 async function login(){const r=await call('login','POST',{username:auth.username,password:'senha-de-teste-123'});cookie=r.headers.get('set-cookie').split(';')[0];csrf=(await json(r)).csrf;}
 assert.equal((await call('products')).status,401);assert.equal((await call('meta')).status,401);assert.equal((await call('meta/export','POST')).status,401);await login();
 assert.equal((await call('meta/export','POST')).status,409);
 const init=await json(await call('products'));
 assert.equal((await call('products','POST',{revision:init.revision,product:basic()},{'x-csrf-token':'invalid'})).status,403);
 const uploaded=await json(await fetch(base+'/loja/admin/api/media',{method:'POST',headers:{Origin:origin,Cookie:cookie,'x-csrf-token':csrf,'Content-Type':'image/png'},body:png}),201);
 assert.equal((await fetch(base+uploaded.url)).status,404);
 await json(await call('products','POST',{revision:init.revision,product:{...basic(),images:[uploaded.url],active:false}}),201);
 assert.equal((await fetch(base+uploaded.url)).status,404);
 let list=await json(await call('products'));await json(await call('products/capa','PUT',{revision:list.revision,product:{...basic(),images:[uploaded.url]}}));
 const publicData=await json(await fetch(base+'/loja/api/catalog'));assert.equal(publicData.products.length,1);assert.equal(publicData.products[0].priceCents,1000);assert.equal(publicData.products[0].stock,2);assert.equal(publicData.products[0].available,false);assert.equal(publicData.store.checkoutEnabled,false);
 assert.equal(publicData.products[0].stockCommitted,undefined);assert.equal((await fetch(base+uploaded.url)).status,200);
 assert.equal((await json(await call('dashboard'))).catalogOnly,false);
 const meta=await json(await call('meta'));assert.equal(meta.catalogName,'LVMKT');assert.equal(meta.eligible,1);assert.equal(meta.ready,false);assert.equal(meta.inStock,1);assert.equal(meta.history.length,0);
 assert.equal((await call('meta/export','POST',undefined,{'x-csrf-token':'invalid'})).status,403);
 const exported=await call('meta/export','POST');assert.equal(exported.status,200);assert.match(exported.headers.get('content-type'),/text\/csv/);assert.match(exported.headers.get('content-disposition'),/test-preview/);const csv=await exported.text();assert.match(csv,/"capa","Capa teste"/);assert.match(csv,/"10.00 BRL"/);assert.match(csv,/"in stock"/);
 const afterExport=await json(await call('meta'));assert.equal(afterExport.history.length,1);assert.equal(afterExport.history[0].sha256,createHash('sha256').update(csv).digest('hex'));
 await repo.reserveOrder({...intent(),items:[{id:'capa',name:'Ignorado',quantity:2,priceCents:1000}]});
 const heldMeta=await json(await call('meta'));assert.equal(heldMeta.outOfStock,1);assert.equal(heldMeta.items[0].stock,0);assert.notEqual(heldMeta.sha256,meta.sha256);
 const heldFeed=await call('meta/export','POST');assert.match(await heldFeed.text(),/"out of stock"/);

 assert.equal((await call('orders')).status,200);assert.equal((await call('settings/integrations','PATCH',{provider:'mercadoPago',values:{MP_ACCESS_TOKEN:'FAKE'}})).status,409);
 assert.equal((await fetch(base+'/loja/feed-meta.csv')).status,409);assert.equal((await fetch(base+'/loja/api/webhook',{method:'POST'})).status,409);
 assert.equal((await query('SELECT count(*) n FROM orders')).rows[0].n,'1');
 assert.deepEqual(await repo.getStock('capa'),{onHand:2,reserved:2,available:0});
 await app.close();app=undefined;
 app=await createCatalogHomologation({connectionString,schema,origin,mediaDir,adminCredentials:auth});base=await start();
 assert.equal((await call('products')).status,200);assert.equal((await json(await call('session'))).csrf,csrf);
 assert.equal((await json(await call('products'))).products[0].name,'Capa teste');
 assert.equal((await json(await call('meta'))).history.length,2);
 assert.equal((await json(await fetch(base+'/loja/api/catalog'))).products[0].image,uploaded.url);
});
test('homologação rejeita host, schema, usuário, origem ou banco de produção',()=>{
 const schema='goldara_test_'+randomBytes(8).toString('hex');
 assert.throws(()=>validateTestTarget('postgresql://goldara_test@127.0.0.1/goldara_shop',schema,origin),/exclusivamente/);
 assert.throws(()=>validateTestTarget(connectionString,'goldara_shop',origin),/exclusivamente/);
 assert.throws(()=>validateTestTarget(connectionString,schema,'https://goldaraoficial.com.br'),/local exclusiva/);
});
