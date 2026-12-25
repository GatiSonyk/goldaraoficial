import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {migrateCommerce,transaction} from './connection.mjs';
import {createCatalogHomologation,validateTestTarget} from './catalog-homologation.mjs';
import {createPostgresAdminAuth} from './admin-auth.mjs';
import {integrationVault} from './integration-vault.mjs';
import {passwordHash,resolveAdminCredentials} from '../admin-auth.mjs';
import {catalogRepository} from './catalog-repository.mjs';
const connectionString=process.env.GOLDARA_TEST_DATABASE_URL;
const origin='https://localhost:8443';
const admin='homologacao-admin';
const testPassword='senha-exclusiva-de-teste';
const keyHex=randomBytes(32).toString('hex');
const values={MP_ACCESS_TOKEN:'FAKE-mp-access-test-fixture',MP_WEBHOOK_SECRET:'FAKE-mp-signature-test-fixture'};
const me={MELHOR_ENVIO_TOKEN:'FAKE-me-token-fixture',MELHOR_ENVIO_USER_AGENT:'FAKE-application (test@example.com)',MELHOR_ENVIO_WEBHOOK_SECRET:'FAKE-me-webhook-fixture'};
async function fixture(t){
 const schema='goldara_test_'+randomBytes(8).toString('hex');
 validateTestTarget(connectionString,schema,origin);
 const pool=new pg.Pool({connectionString,max:12,connectionTimeoutMillis:5000});
 const mediaDir=await mkdtemp(join(tmpdir(),'goldara-catalog-test-'));
 t.after(async()=>{try{await pool.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE')}finally{await pool.end();await rm(mediaDir,{recursive:true,force:true})}});
 await migrateCommerce(pool,schema);
 const query=(sql,args=[])=>transaction(pool,schema,c=>c.query(sql,args));
 const vault=(options={},env='test')=>integrationVault(pool,schema,env,{keyHex,allowWrite:true,fixturesOnly:true,...options});
 return {pool,schema,mediaDir,query,vault};
}
function response(){return {headers:{},setHeader(name,value){this.headers[name]=value}}}
function request(cookie='',ip='127.0.0.1',o=origin){return {headers:{origin:o,cookie},socket:{remoteAddress:ip}}}
async function login(auth,req=request(),password=testPassword){
 const res=response(),r=await auth.login(req,res,{username:admin,password});
 return {r,res,cookie:res.headers['Set-Cookie']?.split(';')[0]};
}
test('sessão persiste sem armazenar token ou CSRF; escopo, expiração e logout são isolados',async t=>{
 const {pool,schema,query}=await fixture(t);
 const hash=await passwordHash(testPassword);
 const create=(o=origin,env='test',h=hash)=>createPostgresAdminAuth(pool,schema,env,{username:admin,passwordHash:h,origin:o});
 const a=create(),{r,res,cookie}=await login(a);
 assert.equal(r.status,200);assert.match(res.headers['Set-Cookie'],/HttpOnly; Secure; SameSite=Strict/);
 assert.ok(cookie?.startsWith('goldara_pg_admin_test='));
 const raw=cookie.split('=')[1],csrf=r.data.csrf;
 const stored=(await query('SELECT * FROM shop_admin_sessions')).rows;
 assert.equal(stored.length,1);assert.ok(!JSON.stringify(stored).includes(raw));assert.ok(!JSON.stringify(stored).includes(csrf));assert.ok(!JSON.stringify(stored).includes(hash));
 const b=create();assert.equal((await b.session(request(cookie))).csrf,csrf);
 assert.equal(await create('https://localhost:9443').session(request(cookie)),null);
 assert.equal(await create(origin,'live').session(request(cookie)),null);
 assert.equal(await create(origin,'test',await passwordHash('outro-teste-123456')).session(request(cookie)),null);
 assert.equal(await b.session(request(cookie+'; '+cookie)),null);
 await query("UPDATE shop_admin_sessions SET expires_at=now()-interval '1 second'");
 assert.equal(await b.session(request(cookie)),null);
 const second=await login(b);assert.equal(second.r.status,200);assert.notEqual(second.cookie,cookie);
 const third=await login(b,request(second.cookie));assert.equal(third.r.status,200);
 assert.equal(await a.session(request(second.cookie)),null);
 assert.ok(await a.session(request(third.cookie)));
 await b.logout(request(third.cookie),response());assert.equal(await a.session(request(third.cookie)),null);
 assert.deepEqual((await query("SELECT action,count(*) n FROM shop_admin_audit GROUP BY action ORDER BY action")).rows,[{action:'login',n:'3'},{action:'logout',n:'1'}]);
});
test('limite de login persiste e é atômico entre instâncias concorrentes',async t=>{
 const {pool,schema,query}=await fixture(t);
 const hash=await passwordHash(testPassword),create=()=>createPostgresAdminAuth(pool,schema,'test',{username:admin,passwordHash:hash,origin});
 const a=create(),b=create();
 const results=await Promise.all(Array.from({length:9},(_,i)=>login(i%2?a:b,request(),'senha-ficticia-errada')));
 assert.equal(results.filter(x=>x.r.status===401).length,6);assert.equal(results.filter(x=>x.r.status===429).length,3);
 assert.equal((await login(create())).r.status,429);
 assert.equal((await query('SELECT count(*) n FROM shop_admin_sessions')).rows[0].n,'0');
 assert.deepEqual((await query('SELECT attempts FROM shop_admin_login_windows ORDER BY attempts')).rows,[{attempts:6},{attempts:6}]);
 await query("UPDATE shop_admin_login_windows SET expires_at=now()-interval '1 second'");
 assert.equal((await login(create())).r.status,200);
});
test('limite global por origem e escopo: não depende de IP fornecido pelo solicitante',async t=>{
 const {pool,schema,query}=await fixture(t);
 const a=createPostgresAdminAuth(pool,schema,'test',{username:admin,passwordHash:await passwordHash(testPassword),origin});
 // Different socket IPs; invalid credentials do not create sessions.
 const results=await Promise.all(Array.from({length:37},(_,i)=>login(a,request('', '192.0.2.'+(i+1)),'')));
 assert.equal(results.filter(x=>x.r.status===401).length,35);assert.equal(results.filter(x=>x.r.status===429).length,2);
 assert.equal((await query('SELECT max(attempts) n FROM shop_admin_login_windows')).rows[0].n,35);
});
test('cofre AES-GCM não retorna segredos, preserva campos em branco e separa ambientes',async t=>{
 const {vault,query}=await fixture(t);
 const a=vault();
 const before=await a.status();assert.equal(before.writable,true);assert.equal(before.mercadoPagoConfigured,false);
 const saved=await a.save('mercadoPago',values,admin);assert.equal(saved.mercadoPagoConfigured,true);assert.equal(saved.providerVerified,false);assert.ok(!JSON.stringify(saved).includes(values.MP_ACCESS_TOKEN));
 const meSaved=await a.save('melhorEnvio',me,admin);assert.equal(meSaved.melhorEnvioWebhookConfigured,true);assert.ok(!JSON.stringify(meSaved).includes(me.MELHOR_ENVIO_WEBHOOK_SECRET));assert.equal(await a.get('MELHOR_ENVIO_WEBHOOK_SECRET'),me.MELHOR_ENVIO_WEBHOOK_SECRET);
 assert.equal(await vault().get('MP_ACCESS_TOKEN'),values.MP_ACCESS_TOKEN);
 assert.equal(await vault({},'live').get('MP_ACCESS_TOKEN'),'');
 const original=(await query("SELECT * FROM shop_integration_secrets WHERE name='MP_ACCESS_TOKEN' AND environment='test'")).rows[0];
 assert.ok(!original.ciphertext.includes(Buffer.from(values.MP_ACCESS_TOKEN)));assert.equal(original.iv.length,12);assert.equal(original.tag.length,16);
 await a.save('mercadoPago',{MP_ACCESS_TOKEN:values.MP_ACCESS_TOKEN,MP_WEBHOOK_SECRET:''},admin);
 const changed=(await query("SELECT * FROM shop_integration_secrets WHERE name='MP_ACCESS_TOKEN' AND environment='test'")).rows[0];
 assert.notDeepEqual(changed.iv,original.iv);assert.notDeepEqual(changed.ciphertext,original.ciphertext);
 assert.equal(await a.get('MP_WEBHOOK_SECRET'),values.MP_WEBHOOK_SECRET);
 const audits=(await query("SELECT action,object_id FROM shop_admin_audit")).rows;
 assert.equal(audits.length,3);assert.ok(audits.every(r=>r.action==='integration_update'&&['mercadoPago','melhorEnvio'].includes(r.object_id)));
 assert.ok(!JSON.stringify(audits).includes(values.MP_ACCESS_TOKEN));
});
test('chave ausente/incorreta, checkout habilitado e credencial não fictícia bloqueiam escrita',async t=>{
 const {vault,query}=await fixture(t);
 await vault().save('mercadoPago',values,admin);
 const wrong=vault({keyHex:randomBytes(32).toString('hex')});
 assert.equal((await wrong.status()).readable,false);assert.equal((await wrong.status()).writable,false);
 await assert.rejects(wrong.get('MP_ACCESS_TOKEN'),/desbloquear/);
 await assert.rejects(wrong.save('melhorEnvio',me,admin),/desbloquear/);
 const missing=vault({keyHex:undefined});assert.equal((await missing.status()).writable,false);await assert.rejects(missing.save('mercadoPago',values,admin),/cofre exige/);
 await assert.rejects(vault({checkoutEnabled:true}).save('mercadoPago',values,admin),/cofre exige/);
 await assert.rejects(vault().save('mercadoPago',{MP_ACCESS_TOKEN:'not-a-fixture',MP_WEBHOOK_SECRET:'FAKE-new'},admin),/fictícios/);
 await assert.rejects(vault().save('mercadoPago',{MP_ACCESS_TOKEN:'FAKE-new',unknown:'FAKE-invalid'},admin),/Integração inválida/);
 assert.equal(await vault().get('MP_ACCESS_TOKEN'),values.MP_ACCESS_TOKEN);
 assert.equal(await vault().get('MP_WEBHOOK_SECRET'),values.MP_WEBHOOK_SECRET);
 assert.equal((await query('SELECT count(*) n FROM shop_admin_audit')).rows[0].n,'1');
});
test('troca de ciphertext entre campos detectada pelo AAD e impede sobrescrever outras credenciais',async t=>{
 const {vault,query}=await fixture(t);const a=vault();
 await a.save('mercadoPago',values,admin);
 const original=(await query("SELECT iv,tag,ciphertext FROM shop_integration_secrets WHERE name='MP_ACCESS_TOKEN'")).rows[0];
 await query("UPDATE shop_integration_secrets SET iv=$1,tag=$2,ciphertext=$3 WHERE name='MP_WEBHOOK_SECRET'",[original.iv,original.tag,original.ciphertext]);
 assert.equal((await a.status()).readable,false);await assert.rejects(a.get('MP_WEBHOOK_SECRET'),/desbloquear/);
 await assert.rejects(a.save('melhorEnvio',me,admin),/desbloquear/);assert.equal(await a.get('MELHOR_ENVIO_TOKEN'),'');
});
test('auditoria transacional de produtos e integração: erro de auditoria reverte a gravação',async t=>{
 const {pool,schema,mediaDir,vault,query}=await fixture(t);
 const catalog=catalogRepository(pool,schema,'test',{mediaDir});await catalog.initialize({merchant:{},fulfillment:{}});
 const draft={id:'capa',name:'Teste',category:'capas',brand:'Teste',stockAvailable:0,active:false,images:[],priceCents:null};
 await catalog.save({revision:(await catalog.list()).revision,product:draft},undefined,admin);
 assert.equal((await query("SELECT count(*) n FROM shop_admin_audit WHERE action='product_create'")).rows[0].n,'1');
 // Force an artificial DB write failure, not a mocked API, and verify no secret/catalog mutation.
 await query("ALTER TABLE shop_admin_audit ADD CONSTRAINT reject_changes CHECK (action NOT IN ('integration_update','product_update'))");
 await assert.rejects(vault().save('mercadoPago',values,admin));assert.equal(await vault().get('MP_ACCESS_TOKEN'),'');
 await assert.rejects(catalog.save({revision:(await catalog.list()).revision,product:{...draft,name:'Editado'}},'capa',admin));
 assert.equal((await catalog.list()).products[0].name,'Teste');
});
test('HTTP real do painel: cofre protegido por sessão/CSRF e persistente após reinício, sem expor valores',async t=>{
 const {schema,mediaDir,query}=await fixture(t);
 const adminCredentials={username:admin,passwordHash:await passwordHash(testPassword)};
 const newApp=()=>createCatalogHomologation({connectionString,schema,origin,mediaDir,adminCredentials,vaultKeyHex:keyHex});
 let app=await newApp();t.after(async()=>{if(app)await app.close()});
 async function start(){await app.listen({host:'127.0.0.1',port:0});return 'http://127.0.0.1:'+app.server.address().port;}
 let base=await start(),cookie='',csrf='';
 const call=(route,method='GET',data,extra={})=>fetch(base+'/loja/admin/api/'+route,{method,headers:{Origin:origin,Cookie:cookie,'x-csrf-token':csrf,...(data!==undefined?{'Content-Type':'application/json'}:{}),...extra},body:data!==undefined?JSON.stringify(data):undefined});
 const json=async(r,status=200)=>{const d=await r.json();assert.equal(r.status,status,JSON.stringify(d));return d};
 const patch=data=>call('settings/integrations','PATCH',data);
 assert.equal((await patch({provider:'mercadoPago',values})).status,401);
 const loginRes=await call('login','POST',{username:admin,password:testPassword});cookie=loginRes.headers.get('set-cookie').split(';')[0];csrf=(await json(loginRes)).csrf;
 assert.equal((await call('settings/integrations','PATCH',{provider:'mercadoPago',values},{'x-csrf-token':'bad'})).status,403);
 assert.equal((await call('settings/integrations','PATCH',{provider:'mercadoPago',values},{Origin:'https://invalid.local'})).status,403);
 const result=await json(await patch({provider:'mercadoPago',values}));assert.equal(result.fixturesOnly,true);assert.equal(result.mercadoPagoConfigured,true);assert.ok(!JSON.stringify(result).includes(values.MP_ACCESS_TOKEN));
 assert.equal((await json(await patch({provider:'melhorEnvio',values:me}))).melhorEnvioConfigured,true);
 assert.equal((await patch({provider:'mercadoPago',values:{MP_ACCESS_TOKEN:'not-a-fixture'}})).status,400);
 assert.equal((await call('settings/integrations')).status,404);
 await app.close();app=undefined;app=await newApp();base=await start();
 const session=await json(await call('session'));assert.equal(session.authenticated,true);assert.equal(session.csrf,csrf);
 const settings=await json(await call('settings'));assert.equal(settings.checkoutEnabled,false);assert.equal(settings.integrations.mercadoPagoConfigured,true);assert.equal(settings.integrations.melhorEnvioConfigured,true);
 for(const value of [...Object.values(values),...Object.values(me)])assert.ok(!JSON.stringify(settings).includes(value));
 assert.equal((await call('orders')).status,200);
 const checkout=await fetch(base+'/loja/api/checkout',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:'{}'});assert.ok(checkout.status>=400);
 assert.equal((await query('SELECT count(*) n FROM orders')).rows[0].n,'0');
 await json(await call('logout','POST',{}));assert.equal((await call('settings')).status,401);
});


test('MASTER PostgreSQL: e-mail explícito substitui identidade anterior, papel atribuído no servidor',async t=>{
 const {pool,schema}=await fixture(t);
 const hash=await passwordHash(testPassword);
 const oldAuth=createPostgresAdminAuth(pool,schema,'test',{username:admin,passwordHash:hash,origin});
 const prior=await login(oldAuth);assert.equal(prior.r.status,200);
 const options=resolveAdminCredentials({SHOP_HOMOLOGATION_MASTER_EMAIL:'Master@example.com',SHOP_HOMOLOGATION_MASTER_PASSWORD_HASH:hash},'SHOP_HOMOLOGATION');
 const auth=createPostgresAdminAuth(pool,schema,'test',{...options,origin});
 assert.equal(await auth.session(request(prior.cookie)),null);
 const denied=await auth.login(request(),response(),{username:admin,password:testPassword,role:'master'});assert.equal(denied.status,401);
 const res=response(),valid=await auth.login(request(),res,{username:'MASTER@EXAMPLE.COM',password:testPassword});
 assert.equal(valid.status,200);assert.equal(valid.data.user,'master@example.com');assert.equal(valid.data.role,'master');
 assert.equal((await auth.session(request(res.headers['Set-Cookie'].split(';')[0]))).role,'master');
});
