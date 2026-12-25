import {test} from 'node:test';import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {newConsent,validConsent,minimizeAttribution,orderPrivacy,PRIVACY_VERSION,TERMS_VERSION,CONSENT_TTL} from './privacy-model.mjs';
import {orderAccessCookie,verifyOrderAccess} from './order-access.mjs';
test('consentimento granular exige versão atual, escolhas explícitas e validade',()=>{
 const now=Date.now(),choice=newConsent(true,false,now);
 assert.deepEqual(validConsent(choice,now),choice);assert.equal(validConsent('accepted',now),null);
 assert.equal(validConsent({...choice,version:'old'},now),null);assert.equal(validConsent({...choice,analytics:'true'},now),null);
 assert.equal(validConsent({...choice,chosenAt:now-CONSENT_TTL},now),null);assert.equal(validConsent({...choice,chosenAt:now+600000},now),null);
 assert.equal(validConsent({...choice,extra:'private'},now).extra,undefined);
});
test('pedido separa contrato de opções e minimiza atribuição, sem consentimento presumido',()=>{
 const now=Date.now(),attribution={utm_source:'Instagram',utm_medium:'direct',utm_content:'eu_quero',utm_campaign:'goldara_capa',email:'privado@example.com',fbclid:'private'};
 const req={acceptedTerms:true,trackingApproved:true,attribution,skus:['capa']};
 const without=orderPrivacy(req,now);assert.deepEqual(without.attribution,{});assert.equal(without.context.contract.termsVersion,TERMS_VERSION);assert.equal(without.context.privacyVersion,PRIVACY_VERSION);
 const marketingOnly=orderPrivacy({...req,privacyConsent:newConsent(false,true,now)},now);assert.deepEqual(marketingOnly.attribution,{});
 const disabled=orderPrivacy({...req,trackingApproved:false,privacyConsent:newConsent(true,true,now)},now);assert.deepEqual(disabled.attribution,{});
 const yes=orderPrivacy({...req,privacyConsent:newConsent(true,false,now)},now);
 assert.deepEqual(yes.attribution,{utm_source:'instagram',utm_medium:'direct',utm_content:'eu_quero',utm_campaign:'goldara_capa'});
 assert.deepEqual(minimizeAttribution({utm_source:'instagram',utm_medium:'11999999999',utm_content:'email@example.com',utm_campaign:'goldara_outro'},['capa']),{utm_source:'instagram'});
 assert.equal(yes.context.optionalConsent.marketing,false);
});
test('acesso ao pedido requer cookie assinado, específico por pedido, origem e prazo',()=>{
 const id=randomUUID(),other=randomUUID(),key=randomBytes(32).toString('hex'),origin='https://goldaraoficial.com.br',now=Date.now();
 const full=orderAccessCookie(id,origin,key,now),cookie=full.split(';')[0];
 assert.match(full,/HttpOnly; Secure; SameSite=Lax/);assert.ok(full.includes('Path=/loja/api/order/'+id));
 assert.equal(verifyOrderAccess(cookie,id,origin,key,now),true);
 assert.equal(verifyOrderAccess('',id,origin,key,now),false);
 assert.equal(verifyOrderAccess(cookie,other,origin,key,now),false);
 assert.equal(verifyOrderAccess(cookie,id,'https://outro.example',key,now),false);
 assert.equal(verifyOrderAccess(cookie,id,origin,key,now+48*3600000),false);
 assert.equal(verifyOrderAccess(cookie,id,origin,'',now),false);
 const last=cookie.at(-1);assert.equal(verifyOrderAccess(cookie.slice(0,-1)+(last==='0'?'1':'0'),id,origin,key,now),false);
 assert.equal(verifyOrderAccess(cookie+'; '+cookie,id,origin,key,now),false);
});

test('HTTP em modo live com checkout desativado: UUID sem prova não expõe pedido; cookie válido não expõe contato', {timeout:20000},async t=>{
 const {mkdtemp,rm,writeFile}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{spawn}=await import('node:child_process'),{DatabaseSync}=await import('node:sqlite');
 const dir=await mkdtemp(join(tmpdir(),'goldara-privacy-test-')),dbPath=join(dir,'orders.sqlite'),cfg=join(dir,'catalog.json');
 await writeFile(cfg,JSON.stringify({merchant:{legalName:'Teste',cnpj:'63721705000118'},products:[],fulfillment:{pickup:{enabled:true,label:'Teste',preparationDays:1}}}));
 const key=randomBytes(32).toString('hex'),origin='https://test.goldara.local';
 const child=spawn(process.execPath,['server/index.mjs'],{env:{...process.env,MP_MODE:'live',ENABLE_CHECKOUT:'false',SHOP_PRIVACY_READY:'false',SHOP_PRIVACY_TRACKING_APPROVED:'true',SHOP_ORDER_ACCESS_KEY:key,PUBLIC_ORIGIN:origin,STORE_CONFIG:cfg,ORDERS_DB:dbPath,PORT:'0'},stdio:['ignore','pipe','pipe']});
 t.after(async()=>{if(child.exitCode===null){child.kill();await new Promise(r=>child.once('exit',r))}await rm(dir,{recursive:true,force:true})});
 const port=await new Promise((resolve,reject)=>{let buffer='';child.stdout.on('data',v=>{buffer+=v;const m=buffer.match(/started:(\d+)/);if(m)resolve(Number(m[1]))});child.on('exit',n=>reject(Error('Servidor encerrou '+n)));child.on('error',reject)});
 const id=randomUUID(),db=new DatabaseSync(dbPath);
 db.prepare('INSERT INTO orders(id,status,items,totalCents,createdAt,customer,fulfillment,environment) VALUES(?,?,?,?,?,?,?,?)').run(id,'approved',JSON.stringify([{id:'capa',name:'Capa teste',quantity:1,priceCents:1000}]),1000,new Date().toISOString(),JSON.stringify({name:'Teste privado',email:'private@example.com'}),JSON.stringify({type:'shipping',priceCents:0,label:'Teste',address:{street:'Rua fictícia'}}),'live');db.close();
 const base='http://127.0.0.1:'+port+'/loja/api/';
 assert.equal((await fetch(base+'order/'+id)).status,404);
 const cookie=orderAccessCookie(id,origin,key).split(';')[0];
 const r=await fetch(base+'order/'+id,{headers:{Cookie:cookie}});assert.equal(r.status,200);const body=await r.json();assert.equal(body.status,'approved');assert.equal(body.customer,undefined);assert.equal(body.fulfillment.address,undefined);
 assert.equal((await fetch(base+'order/'+randomUUID(),{headers:{Cookie:cookie}})).status,404);
 const catalog=await fetch(base+'catalog').then(r=>r.json());assert.equal(catalog.store.checkoutEnabled,false);assert.equal(catalog.store.trackingEnabled,false);
});
