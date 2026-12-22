import http from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync, mkdirSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { validProduct, validateCart, total, approveStatus } from './checkout.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const dist=resolve(root,'dist');
const origin=(process.env.PUBLIC_ORIGIN||'https://goldaraoficial.com.br').replace(/\/$/,'');
const token=process.env.MP_ACCESS_TOKEN||'',secret=process.env.MP_WEBHOOK_SECRET||'';
const mode=process.env.MP_MODE==='live'?'live':'test';
const cfgPath=process.env.STORE_CONFIG||resolve(root,'server/catalog.example.json');
const dbPath=process.env.ORDERS_DB||resolve(root,'data/orders.sqlite');
mkdirSync(dirname(dbPath),{recursive:true});
const db=new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY,status TEXT NOT NULL,items TEXT NOT NULL,totalCents INTEGER NOT NULL,createdAt TEXT NOT NULL,paymentId TEXT,preferenceId TEXT);');
const getOrder=id=>{const row=db.prepare('SELECT * FROM orders WHERE id=?').get(id);return row?{...row,items:JSON.parse(row.items)}:null};
function config(){try{return JSON.parse(readFileSync(cfgPath,'utf8'))}catch{return {products:[],merchant:{},fulfillment:{}}}}
function enabled(c){return process.env.ENABLE_CHECKOUT==='true'&&!!token&&!!secret&&origin.startsWith('https://')&&c.merchant?.legalName?.trim()&&/^\d{14}$/.test(String(c.merchant?.cnpj||'').replace(/\D/g,''))&&c.fulfillment?.confirmed===true&&c.fulfillment?.type==='pickup'&&c.fulfillment?.label?.trim()&&Array.isArray(c.products)}
function available(p){let reserved=0;for(const r of db.prepare("SELECT items FROM orders WHERE status IN ('creating','pending','approved','refunded','review')").all()){for(const i of JSON.parse(r.items))if(i.id===p.id)reserved+=i.quantity}return Math.max(0,p.stock-reserved)}
function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))}
async function body(req){let size=0,parts=[];for await(const chunk of req){size+=chunk.length;if(size>16000)throw Error('Solicitação muito grande.');parts.push(chunk)}return JSON.parse(Buffer.concat(parts).toString()||'{}')}
async function mp(endpoint,opts={}){const r=await fetch('https://api.mercadopago.com'+endpoint,{...opts,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...opts.headers},signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Provedor de pagamento indisponível.');return r.json()}
function reserve(items){const id=randomUUID();db.exec('BEGIN IMMEDIATE');try{const c=config();if(!enabled(c))throw Error('Checkout não configurado.');const checked=validateCart(items,c.products,available);const sum=total(checked);db.prepare("INSERT INTO orders (id,status,items,totalCents,createdAt) VALUES (?,'creating',?,?,?)").run(id,JSON.stringify(checked),sum,new Date().toISOString());db.exec('COMMIT');return {id,items:checked,totalCents:sum}}catch(e){db.exec('ROLLBACK');throw e}}
async function reconcile(paymentId,expectedId){if(!token||!/^\d{1,30}$/.test(String(paymentId)))return null;const payment=await mp('/v1/payments/'+encodeURIComponent(paymentId));const id=String(payment.external_reference||'');if(expectedId&&expectedId!==id)return null;const order=getOrder(id);if(!order)return null;
const status=approveStatus(payment,order);if(!status){db.prepare("UPDATE orders SET status='review' WHERE id=? AND status NOT IN ('approved','refunded')").run(id);return null}if(status==='approved'&&order.paymentId&&String(order.paymentId)!==String(paymentId))return order;if(status==='pending'&&['approved','refunded'].includes(order.status))return order;if(order.status==='refunded'&&status==='approved')return order;db.prepare('UPDATE orders SET status=?,paymentId=? WHERE id=?').run(status,String(paymentId),id);return getOrder(id)}
function verifyWebhook(req,url){const sig=Object.fromEntries(String(req.headers['x-signature']||'').split(',').map(x=>x.trim().split('=')));const id=url.searchParams.get('data.id');const rid=req.headers['x-request-id'];if(!id||!rid||!sig.ts||!sig.v1||!/^[0-9a-f]{64}$/i.test(sig.v1)||!secret)return false;const mac=createHmac('sha256',secret).update('id:'+id.toLowerCase()+';request-id:'+rid+';ts:'+sig.ts+';').digest();return timingSafeEqual(mac,Buffer.from(sig.v1,'hex'))}
const rate=new Map();function limit(req){const key=req.socket.remoteAddress||'unknown';const now=Date.now();if(rate.size>10000)for(const [k,v] of rate)if(v.until<now)rate.delete(k);const v=rate.get(key);if(!v||v.until<now){rate.set(key,{n:1,until:now+60000});return false}v.n++;return v.n>8}
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.webp':'image/webp','.png':'image/png','.svg':'image/svg+xml','.jpg':'image/jpeg','.mp4':'video/mp4','.webm':'video/webm','.xml':'application/xml','.txt':'text/plain; charset=utf-8','.woff2':'font/woff2'};
const server=http.createServer(async(req,res)=>{const url=new URL(req.url,'http://localhost');const path=url.pathname;try{
if(path==='/api/shop/catalog'&&req.method==='GET'){const c=config();const ready=!!enabled(c);return json(res,200,{store:{checkoutEnabled:ready,mode:ready?mode:undefined,merchant:ready?c.merchant:undefined,fulfillment:ready?c.fulfillment:undefined},products:(Array.isArray(c.products)?c.products:[]).map(p=>({id:p.id,name:p.name,priceCents:ready&&validProduct(p)?p.priceCents:null,stock:ready&&validProduct(p)?available(p):0,available:ready&&validProduct(p)&&available(p)>0,condition:p.condition,color:p.color,warranty:p.warranty}))})}
if(path==='/api/shop/checkout'&&req.method==='POST'){
if(req.headers.origin!==origin)return json(res,403,{error:'Origem não autorizada.'});
if(limit(req))return json(res,429,{error:'Aguarde alguns instantes antes de tentar novamente.'});
const data=await body(req);if(data.acceptedTerms!==true)return json(res,400,{error:'Confirme os termos antes de prosseguir.'});let order;try{order=reserve(data.items)}catch(e){return json(res,409,{error:e.message})}
try{const back=origin+'/pedido/?order='+encodeURIComponent(order.id);
const pref=await mp('/checkout/preferences',{method:'POST',headers:{'X-Idempotency-Key':order.id},body:JSON.stringify({items:order.items.map(i=>({id:i.id,title:i.name,quantity:i.quantity,currency_id:'BRL',unit_price:i.priceCents/100})),external_reference:order.id,back_urls:{success:back,pending:back,failure:back},auto_return:'approved',notification_url:origin+'/api/shop/webhook',expires:true,expiration_date_from:new Date().toISOString(),expiration_date_to:new Date(Date.now()+30*60000).toISOString()})});
const target=mode==='test'?pref.sandbox_init_point:pref.init_point;if(!target||!pref.id)throw Error('Preferência incompleta');
db.prepare("UPDATE orders SET status='pending',preferenceId=? WHERE id=?").run(String(pref.id),order.id);return json(res,200,{orderId:order.id,paymentUrl:target})
}catch(e){db.prepare("UPDATE orders SET status='review' WHERE id=?").run(order.id);return json(res,503,{error:'Não foi possível iniciar o pagamento. Nenhuma cobrança foi solicitada neste site. Contate a Goldara antes de tentar novamente.'})}}
if(path==='/api/shop/webhook'&&req.method==='POST'){if(!verifyWebhook(req,url))return json(res,401,{error:'Assinatura inválida'});const data=await body(req);if(data.type==='payment'||url.searchParams.get('type')==='payment'){const id=url.searchParams.get('data.id');if(!id) return json(res,400,{error:'Notificação inválida'});await reconcile(id)}return json(res,200,{ok:true})}
if(path.startsWith('/api/shop/order/')&&req.method==='GET'){const id=path.split('/').pop();if(!/^[0-9a-f-]{36}$/.test(id))return json(res,404,{error:'Pedido não localizado.'});let order=getOrder(id);if(!order)return json(res,404,{error:'Pedido não localizado.'});if(url.searchParams.has('payment_id')){try{order=await reconcile(url.searchParams.get('payment_id'),id)||order}catch{}}return json(res,200,{id:order.id,status:order.status,items:order.items,totalCents:order.totalCents,environment:mode})}
if(path.startsWith('/api/'))return json(res,404,{error:'Rota não localizada'});
if(!['GET','HEAD'].includes(req.method))return json(res,405,{error:'Método não permitido'});
let filename=resolve(dist,'.'+decodeURIComponent(path));if(filename!==dist&&!filename.startsWith(dist+'/'))return json(res,403,{error:'Acesso negado'});
if(existsSync(filename)&&statSync(filename).isDirectory()){if(!path.endsWith('/')){res.writeHead(308,{Location:path+'/'+url.search});return res.end()}filename=resolve(filename,'index.html')}
if(!existsSync(filename)||!statSync(filename).isFile()){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});return res.end('Página não encontrada. Volte a /loja/.')}
res.writeHead(200,{'Content-Type':mime[extname(filename)]||'application/octet-stream','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','Cache-Control':extname(filename)==='.html'?'no-cache':'public, max-age=3600'});if(req.method==='HEAD')return res.end();createReadStream(filename).pipe(res)
}catch(error){if(!res.headersSent)json(res,500,{error:'Não foi possível processar a solicitação.'});else res.end()}});
server.listen(Number(process.env.PORT||8080),'0.0.0.0',()=>console.log('Goldara shop server started'));
