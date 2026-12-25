import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(scrypt);
const digest=s=>createHash('sha256').update(s).digest('hex');
const COOKIE='goldara_shop_admin',TTL=8*60*60*1000;
const format=/^scrypt:([0-9a-f]{32}):([0-9a-f]{64})$/;
function equal(a,b){if(typeof a!=='string'||typeof b!=='string')return false;const aa=Buffer.from(a),bb=Buffer.from(b);return aa.length===bb.length&&timingSafeEqual(aa,bb)}
export const MASTER_ROLE='master';
export function normalizeMasterEmail(value){
 if(typeof value!=='string')return '';
 const email=value.trim().toLowerCase();
 return email.length<=120&&/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)?email:'';
}
export function resolveAdminCredentials(env,prefix='SHOP'){
 const email=env[prefix+'_MASTER_EMAIL'],hash=env[prefix+'_MASTER_PASSWORD_HASH'];
 // Master credentials deliberately fail closed if either is partially configured.
 if(email||hash)return {username:normalizeMasterEmail(email),passwordHash:typeof hash==='string'?hash:'',emailLogin:true};
 return {username:env[prefix+'_ADMIN_USERNAME']||'',passwordHash:env[prefix+'_ADMIN_PASSWORD_HASH']||'',emailLogin:false};
}
export async function passwordHash(password){if(typeof password!=='string'||password.length<12||password.length>200)throw Error('Use uma senha de 12 a 200 caracteres.');const salt=randomBytes(16).toString('hex'),key=await derive(password,Buffer.from(salt,'hex'),32);return 'scrypt:'+salt+':'+key.toString('hex')}
export async function checkPassword(password,hash){const m=typeof hash==='string'&&hash.match(format);if(!m||typeof password!=='string'||password.length>200||password.length<1)return false;const key=await derive(password,Buffer.from(m[1],'hex'),32);return timingSafeEqual(key,Buffer.from(m[2],'hex'))}
export function createAdminAuth(db,{username,passwordHash:hash,origin,emailLogin=false}){const configured=typeof username==='string'&&username.trim().length>0&&username.length<=120&&(!emailLogin||normalizeMasterEmail(username)===username)&&format.test(hash||'')&&origin.startsWith('https://');const fingerprint=configured?digest('master:v1\0'+username+'\0'+hash+'\0'+emailLogin):'';db.exec("CREATE TABLE IF NOT EXISTS admin_sessions (tokenHash TEXT PRIMARY KEY,csrf TEXT NOT NULL,username TEXT NOT NULL,fingerprint TEXT NOT NULL,expiresAt INTEGER NOT NULL);");
db.prepare('DELETE FROM admin_sessions WHERE expiresAt<? OR fingerprint<>?').run(Date.now(),fingerprint);
function session(req){if(!configured)return null;const match=String(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(COOKIE+'='));const raw=match?.slice(COOKIE.length+1)||'';if(!/^[0-9a-f]{64}$/.test(raw))return null;const row=db.prepare('SELECT * FROM admin_sessions WHERE tokenHash=? AND expiresAt>? AND fingerprint=?').get(digest(raw),Date.now(),fingerprint);return row?{...row,role:MASTER_ROLE}:null}
function setCookie(res,token,seconds){res.setHeader('Set-Cookie',COOKIE+'='+token+'; Path=/loja/; HttpOnly; Secure; SameSite=Strict; Max-Age='+seconds)}
function loginLimit(req){const ip=req.socket.remoteAddress||'local',now=Date.now();db.prepare('DELETE FROM admin_login_attempts WHERE untilAt<?').run(now);for(const [key,max] of [['ip:'+ip,6],['global',35]]){const row=db.prepare('SELECT count,untilAt FROM admin_login_attempts WHERE key=?').get(key);if(row&&row.count>=max)return true}for(const key of ['ip:'+ip,'global'])db.prepare('INSERT INTO admin_login_attempts (key,count,untilAt) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1').run(key,now+60000);return false}
db.exec('CREATE TABLE IF NOT EXISTS admin_login_attempts (key TEXT PRIMARY KEY,count INTEGER NOT NULL,untilAt INTEGER NOT NULL)');
async function login(req,res,credentials){if(!configured)return {status:503,error:'Acesso administrativo ainda não configurado.'};if(loginLimit(req))return {status:429,error:'Muitas tentativas. Aguarde um minuto.'};const verified=await checkPassword(credentials?.password,hash);if(!verified||!equal(emailLogin?normalizeMasterEmail(credentials?.username):credentials?.username,username))return {status:401,error:'Usuário ou senha inválidos.'};const token=randomBytes(32).toString('hex'),csrf=randomBytes(32).toString('hex');const existing=session(req);if(existing)db.prepare('DELETE FROM admin_sessions WHERE tokenHash=?').run(existing.tokenHash);db.prepare('DELETE FROM admin_sessions WHERE expiresAt<?').run(Date.now());db.prepare('INSERT INTO admin_sessions (tokenHash,csrf,username,fingerprint,expiresAt) VALUES (?,?,?,?,?)').run(digest(token),csrf,username,fingerprint,Date.now()+TTL);setCookie(res,token,TTL/1000);return {status:200,data:{authenticated:true,configured:true,user:username,role:MASTER_ROLE,csrf}}}
function logout(req,res){const s=session(req);if(s)db.prepare('DELETE FROM admin_sessions WHERE tokenHash=?').run(s.tokenHash);setCookie(res,'',0)}
return {configured,session,login,logout,csrfValid:(req,s)=>equal(req.headers['x-csrf-token'],s?.csrf),originValid:req=>req.headers.origin===origin}}
