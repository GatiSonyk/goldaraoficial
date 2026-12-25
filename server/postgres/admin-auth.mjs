// @ts-check
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {checkPassword,normalizeMasterEmail,MASTER_ROLE} from '../admin-auth.mjs';
import {transaction,validatedSchema} from './connection.mjs';
import {auditEvent} from './admin-audit.mjs';
/** @typedef {import('pg').Pool} Pool */
/** @typedef {import('node:http').IncomingMessage} Request */
/** @typedef {import('node:http').ServerResponse} Response */
/** @typedef {import('../commerce-types.js').Environment} Environment */
/** @typedef {{username:string,tokenHash:string,csrf:string,role:'master'}} Session */
const TTL=8*60*60,format=/^scrypt:[0-9a-f]{32}:[0-9a-f]{64}$/;
/** @param {string} s */
const digest=s=>createHash('sha256').update(s).digest('hex');
/** @param {unknown} a @param {unknown} b */
function equal(a,b){if(typeof a!=='string'||typeof b!=='string')return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
/** @param {Pool} pool @param {string} schema @param {Environment} environment @param {{username:string,passwordHash:string,origin:string,emailLogin?:boolean}} options */
export function createPostgresAdminAuth(pool,schema,environment,{username,passwordHash:hash,origin,emailLogin=false}){
 const name=validatedSchema(schema);
 if(!['test','live'].includes(environment))throw Error('Ambiente inválido.');
 const u=new URL(origin);
 const configured=typeof username==='string'&&username.trim()===username&&username.length>0&&username.length<=120&&(!emailLogin||normalizeMasterEmail(username)===username)&&format.test(hash||'')&&u.protocol==='https:'&&u.origin===origin;
 const scope=digest('goldara-admin-scope:v1:'+name+':'+environment+':'+origin);
 const fingerprint=configured?digest('master:v1\0'+username+'\0'+hash+'\0'+scope+'\0'+emailLogin):'';
 // Distinct cookie name avoids mixing legacy and new sessions.
 const cookie='goldara_pg_admin_'+environment;
 /** @param {Request} req */
 function rawCookie(req){
   const all=String(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(cookie+'='));
   const raw=all.length===1?all[0].slice(cookie.length+1):'';
   return /^[0-9a-f]{64}$/.test(raw)?raw:'';
 }
 /** @param {string} raw */
 const tokenHash=raw=>digest('goldara-admin-token:v1:'+scope+':'+raw);
 /** @param {string} raw */
 const csrf=raw=>digest('goldara-admin-csrf:v1:'+scope+':'+raw);
 /** @param {Response} res @param {string} value @param {number} seconds */
 function setCookie(res,value,seconds){res.setHeader('Set-Cookie',cookie+'='+value+'; Path=/loja/; HttpOnly; Secure; SameSite=Strict; Max-Age='+seconds)}
 /** @param {Request} req @returns {Promise<Session|null>} */
 async function session(req){
   const raw=rawCookie(req);if(!configured||!raw)return null;
   return transaction(pool,name,async c=>{
     const hashed=tokenHash(raw);
     const r=await c.query('SELECT username FROM shop_admin_sessions WHERE environment=$1 AND scope=$2 AND token_hash=$3 AND credential_fingerprint=$4 AND expires_at>now()',[environment,scope,hashed,fingerprint]);
     return r.rowCount?{username:r.rows[0].username,tokenHash:hashed,csrf:csrf(raw),role:MASTER_ROLE}:null;
   });
 }
 /** @param {Request} req */
 async function loginLimit(req){
   // Per-origin global lock serializes the short check/increment, not password derivation.
   // Trust only socket remote address (no arbitrary forwarded header).
   const buckets=[{id:digest('global:'+scope),max:35},{id:digest('ip:'+scope+':'+(req.socket.remoteAddress||'local')),max:6}];
   return transaction(pool,name,async c=>{
     await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['login:'+scope]);
     await c.query('DELETE FROM shop_admin_login_windows WHERE environment=$1 AND scope=$2 AND expires_at<=now()',[environment,scope]);
     for(const b of buckets){
       const r=await c.query('SELECT attempts FROM shop_admin_login_windows WHERE environment=$1 AND scope=$2 AND bucket=$3',[environment,scope,b.id]);
       if(r.rowCount&&r.rows[0].attempts>=b.max)return true;
     }
     for(const b of buckets)await c.query("INSERT INTO shop_admin_login_windows(environment,scope,bucket,attempts,expires_at) VALUES($1,$2,$3,1,now()+interval '60 seconds') ON CONFLICT(environment,scope,bucket) DO UPDATE SET attempts=shop_admin_login_windows.attempts+1",[environment,scope,b.id]);
     return false;
   });
 }
 /** @param {Request} req @param {Response} res @param {{username?:unknown,password?:unknown}|null} credentials */
 async function login(req,res,credentials){
   if(!configured)return {status:503,error:'Acesso administrativo ainda não configurado.'};
   if(req.headers.origin!==origin)return {status:403,error:'Origem não autorizada.'};
   if(await loginLimit(req))return {status:429,error:'Muitas tentativas. Aguarde um minuto.'};
   const valid=await checkPassword(credentials?.password,hash);
   if(!valid||!equal(emailLogin?normalizeMasterEmail(credentials?.username):credentials?.username,username))return {status:401,error:'Usuário ou senha inválidos.'};
   const raw=randomBytes(32).toString('hex'),old=rawCookie(req);
   await transaction(pool,name,async c=>{
     // A new password hash invalidates previous sessions under this deployment scope.
     await c.query('DELETE FROM shop_admin_sessions WHERE environment=$1 AND scope=$2 AND (expires_at<=now() OR credential_fingerprint<>$3 OR token_hash=$4)',[environment,scope,fingerprint,old?tokenHash(old):'']);
     await c.query("INSERT INTO shop_admin_sessions(environment,scope,token_hash,credential_fingerprint,username,expires_at) VALUES($1,$2,$3,$4,$5,now()+($6 * interval '1 second'))",[environment,scope,tokenHash(raw),fingerprint,username,TTL]);
     await auditEvent(c,environment,username,'login');
   });
   setCookie(res,raw,TTL);
   return {status:200,data:{authenticated:true,configured:true,user:username,role:MASTER_ROLE,csrf:csrf(raw)}};
 }
 /** @param {Request} req @param {Response} res */
 async function logout(req,res){
   const s=await session(req);
   if(s)await transaction(pool,name,async c=>{
     const deleted=await c.query('DELETE FROM shop_admin_sessions WHERE environment=$1 AND scope=$2 AND token_hash=$3 AND credential_fingerprint=$4',[environment,scope,s.tokenHash,fingerprint]);
     if(deleted.rowCount)await auditEvent(c,environment,s.username,'logout');
   });
   setCookie(res,'',0);
 }
 return {configured,session,login,logout,
   /** @param {Request} req @param {Session} s */ csrfValid:(req,s)=>equal(req.headers['x-csrf-token'],s?.csrf),
   /** @param {Request} req */ originValid:req=>req.headers.origin===origin};
}
