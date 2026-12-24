// @ts-check
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
import {auditEvent} from './admin-audit.mjs';
/** @typedef {import('pg').Pool} Pool */
/** @typedef {import('pg').PoolClient} Client */
/** @typedef {import('../commerce-types.js').Environment} Environment */
/** @typedef {'MP_ACCESS_TOKEN'|'MP_WEBHOOK_SECRET'|'MELHOR_ENVIO_TOKEN'|'MELHOR_ENVIO_USER_AGENT'|'MELHOR_ENVIO_WEBHOOK_SECRET'} Field */
/** @typedef {'mercadoPago'|'melhorEnvio'} Provider */
/** @typedef {{name:Field,key_version:number,iv:Buffer,tag:Buffer,ciphertext:Buffer,updated_at:Date}} Row */
const providers=/** @type {const} */({mercadoPago:['MP_ACCESS_TOKEN','MP_WEBHOOK_SECRET'],melhorEnvio:['MELHOR_ENVIO_TOKEN','MELHOR_ENVIO_USER_AGENT','MELHOR_ENVIO_WEBHOOK_SECRET']});
const fields=Object.values(providers).flat();
/** @param {unknown} value @returns {value is Provider} */
function isProvider(value){return typeof value==='string'&&Object.hasOwn(providers,value)}
/** @param {unknown} value @returns {value is Field} */
function isField(value){return typeof value==='string'&&fields.some(f=>f===value)}
/**
 * Secret values have no HTTP getter, no environment-variable fallback, and no outbox.
 * All rows are authenticated before any replacement; a missing/wrong key cannot
 * silently replace existing ciphertext. Until actual payment adapters exist,
 * homologation accepts explicitly fictitious FAKE- values only.
 * @param {Pool} pool @param {string} schema @param {Environment} environment
 * @param {{keyHex?:string,allowWrite?:boolean,checkoutEnabled?:boolean,fixturesOnly?:boolean}} options
 */
export function integrationVault(pool,schema,environment,{keyHex,allowWrite=false,checkoutEnabled=false,fixturesOnly=true}={}){
 const name=validatedSchema(schema);
 if(!['test','live'].includes(environment))throw Error('Ambiente inválido.');
 const key=typeof keyHex==='string'&&/^[0-9a-fA-F]{64}$/.test(keyHex)?Buffer.from(keyHex,'hex'):null;
 const unlocked=!!key&&allowWrite===true&&!checkoutEnabled;
 /** @param {Field} field */
 const aad=field=>Buffer.from('goldara-postgres-vault:v1:'+name+':'+environment+':'+field);
 /** @param {Row} row */
 function decrypt(row){
   if(!key||row.key_version!==1)throw Error('Não foi possível desbloquear as credenciais. Verifique a chave no servidor.');
   try{
     const d=createDecipheriv('aes-256-gcm',key,row.iv);
     d.setAAD(aad(row.name));d.setAuthTag(row.tag);
     return Buffer.concat([d.update(row.ciphertext),d.final()]).toString('utf8');
   }catch{throw Error('Não foi possível desbloquear as credenciais. Verifique a chave no servidor.')}
 }
 /** @param {Client} c @returns {Promise<Row[]>} */
 async function rows(c){return (await c.query('SELECT name,key_version,iv,tag,ciphertext,updated_at FROM shop_integration_secrets WHERE environment=$1 ORDER BY name',[environment])).rows}
 /** @param {Row[]} data */
 function summarize(data){
   let readable=!!key;
   const result=/** @type {Record<Field,boolean>} */(Object.fromEntries(fields.map(f=>[f,false])));
   const updatedAt=Object.fromEntries(fields.map(f=>[f,/** @type {string|null} */(null)]));
   for(const row of data){
     updatedAt[row.name]=row.updated_at.toISOString();
     try{result[row.name]=!!decrypt(row)}catch{readable=false}
   }
   return {writable:unlocked&&readable,readable,protected:!!key,locked:checkoutEnabled,environment,fields:result,mercadoPagoConfigured:result.MP_ACCESS_TOKEN&&result.MP_WEBHOOK_SECRET,melhorEnvioConfigured:result.MELHOR_ENVIO_TOKEN,melhorEnvioWebhookConfigured:result.MELHOR_ENVIO_WEBHOOK_SECRET,updatedAt,fixturesOnly,providerVerified:false};
 }
 async function status(){return transaction(pool,name,async c=>summarize(await rows(c)))}
 /** Only for future trusted server-side gateway adapters, never a UI response. @param {Field} field */
 async function get(field){
   if(!isField(field))throw Error('Credencial inválida.');
   return transaction(pool,name,async c=>{
     const r=(await rows(c)).find(row=>row.name===field);
     return r?decrypt(r):'';
   });
 }
 /** @param {unknown} provider @param {unknown} values @param {string} actor */
 async function save(provider,values,actor){
   if(!unlocked||!key)throw Error('O cofre exige chave de criptografia, armazenamento privado e checkout desativado.');
   if(!isProvider(provider)||!values||typeof values!=='object'||Array.isArray(values)||typeof actor!=='string'||!actor.trim()||actor.length>120)throw Error('Integração inválida.');
   const input=/** @type {Record<string,unknown>} */(values),allowed=providers[provider];
   if(Object.keys(input).some(k=>!allowed.some(f=>f===k)))throw Error('Integração inválida.');
   /** @type {Array<[Field,string]>} */
   const changes=[];
   for(const field of allowed){
     const value=input[field];
     // Blank field preserves previous value; no implicit deletion.
     if(value===undefined||value==='')continue;
     if(typeof value!=='string'||value.length<4||value.length>8192||/[\x00-\x1f\x7f]/.test(value)||value.trim()!==value)throw Error('Confira o formato da credencial.');
     if(fixturesOnly&&!value.startsWith('FAKE-'))throw Error('Nesta homologação, use somente valores fictícios iniciados por FAKE-. Não informe credenciais reais.');
     if(field==='MELHOR_ENVIO_USER_AGENT'&&(value.length>200||!value.includes('@')))throw Error('Informe o nome da aplicação e e-mail de suporte.');
     changes.push([field,value]);
   }
   if(!changes.length)throw Error('Informe ao menos uma credencial para salvar.');
   return transaction(pool,name,async c=>{
     await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['vault:'+name+':'+environment]);
     for(const row of await rows(c))decrypt(row); // fail closed, even for edits to another provider
     for(const [field,value] of changes){
       const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
       cipher.setAAD(aad(field));
       const ciphertext=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
       await c.query('INSERT INTO shop_integration_secrets(environment,name,key_version,iv,tag,ciphertext) VALUES($1,$2,1,$3,$4,$5) ON CONFLICT(environment,name) DO UPDATE SET key_version=EXCLUDED.key_version,iv=EXCLUDED.iv,tag=EXCLUDED.tag,ciphertext=EXCLUDED.ciphertext,updated_at=now()',[environment,field,iv,cipher.getAuthTag(),ciphertext]);
     }
     await auditEvent(c,environment,actor,'integration_update',provider);
     return summarize(await rows(c));
   });
 }
 return {status,get,save};
}
