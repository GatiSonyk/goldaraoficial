// Dedicated local catalog homologation. Does not open legacy SQLite files,
// read production integration credentials, or initiate payments.
import pg from 'pg';
import {existsSync,statSync,createReadStream,readFileSync,mkdirSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createAdminPanel} from '../admin-panel.mjs';
import {resolveAdminCredentials} from '../admin-auth.mjs';
import {createHttpServer} from '../http-server.mjs';
import {safeImage,validProduct} from '../checkout.mjs';
import {variantInfo,maxInstallments} from '../product-commerce.mjs';
import {normalizeInstagramPost} from '../product-links.mjs';
import {localMediaName} from '../catalog-validation.mjs';
import {feedSummary} from '../meta-feed.mjs';
import {migrateCommerce} from './connection.mjs';
import {catalogRepository} from './catalog-repository.mjs';
import {createPostgresAdminAuth} from './admin-auth.mjs';
import {auditRepository} from './admin-audit.mjs';
import {integrationVault} from './integration-vault.mjs';
import {orderAdminRepository} from './order-admin-repository.mjs';
import {commerceRepository} from './commerce-repository.mjs';
import {shippingPipeline} from './shipping-pipeline.mjs';
import {logisticsRepository} from './logistics-repository.mjs';
import {notificationRepository} from './notifications.mjs';
import {paymentPipeline} from './payment-pipeline.mjs';
import {simulatedCheckout} from './simulated-checkout.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2','.ico':'image/x-icon'};
export function validateTestTarget(connectionString,schema,origin){
 const u=new URL(connectionString),o=new URL(origin);
 if(!['postgres:','postgresql:'].includes(u.protocol)||!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/goldara_shop_test'||u.username!=='goldara_test'||u.search||u.hash||!/^goldara_test_[a-f0-9]{16}$/.test(schema))throw Error('Use exclusivamente PostgreSQL local descartável goldara_shop_test, usuário goldara_test e schema goldara_test_*.'); 
 if(o.protocol!=='https:'||!['127.0.0.1','localhost'].includes(o.hostname)||o.username||o.password||o.origin!==origin)throw Error('Origem HTTPS local exclusiva obrigatória.');
}
function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store, private','X-Robots-Tag':'noindex,nofollow','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(JSON.stringify(data));}
function publicProduct(p,buyable=false){
 return {...variantInfo(p),id:p.id,name:p.name,brand:p.brand,category:p.category,description:p.description,compatibility:p.compatibility,condition:p.condition,warranty:p.warranty,featured:p.featured===true,installmentsMax:maxInstallments(p.installmentsMax),image:p.image,images:p.images.filter(safeImage),video:localMediaName(p.video)&&/\.(mp4|webm)$/i.test(p.video)?p.video:null,instagramUrl:normalizeInstagramPost(p.instagramUrl),priceCents:p.priceCents,compareAtCents:p.compareAtCents,stock:p.stockAvailable,available:buyable&&p.stockAvailable>0};
}
export async function createCatalogHomologation({connectionString,schema,origin,mediaDir,adminCredentials,vaultKeyHex,simulateSales=false,orderAccessKey,fixtureGateway,fixtureWebhookSecret,fixtureShippingGateway,fixtureShippingSecret,logLevel='silent'}){
 validateTestTarget(connectionString,schema,origin);
 if(!mediaDir||!adminCredentials?.username||!/^scrypt:[0-9a-f]{32}:[0-9a-f]{64}$/.test(adminCredentials?.passwordHash||''))throw Error('Configure diretório de mídia e credenciais administrativas exclusivos de teste.');
 const pool=new pg.Pool({connectionString,max:5,connectionTimeoutMillis:5000});
 try{
   await migrateCommerce(pool,schema);
   const catalog=catalogRepository(pool,schema,'test',{mediaDir});
   const {merchant,fulfillment}=JSON.parse(readFileSync(resolve(root,'server/catalog.example.json'),'utf8'));
   await catalog.initialize({merchant,fulfillment});
   const config=async()=>(await catalog.read()).data;
   const disabled=()=>false;
   const auth=createPostgresAdminAuth(pool,schema,'test',{...adminCredentials,origin});
   if(!auth.configured)throw Error('Conta administrativa inválida.');
   const integrations=integrationVault(pool,schema,'test',{keyHex:vaultKeyHex,allowWrite:true,checkoutEnabled:false,fixturesOnly:true});
   const orderAdapter=orderAdminRepository(pool,schema,'test');
   const commerce=commerceRepository(pool,schema,'test');
   const notifications=notificationRepository(pool,schema,'test');
   const logistics=logisticsRepository(pool,schema,'test',{simulate:simulateSales===true});
   // Only explicit injected test fixtures. CLI cannot activate provider access.
   if(fixtureGateway&&fixtureGateway.environment!=='test')throw Error('Somente gateway de teste.');
   const pipeline=fixtureGateway?paymentPipeline({pool,schema,environment:'test',gateway:fixtureGateway,webhookSecret:fixtureWebhookSecret,commerce}):null;
   const simulation=simulateSales===true?simulatedCheckout({schema,origin,accessKey:orderAccessKey,commerce,orders:orderAdapter,config}):null;
   if(fixtureShippingGateway&&!simulation)throw Error('Integração logística somente com simulação habilitada.');
   const shippingWorker=fixtureShippingGateway?shippingPipeline({pool,schema,gateway:fixtureShippingGateway,secret:fixtureShippingSecret,logistics}):null;
   const checkoutReady=simulation?.ready||disabled,pickupReady=simulation?.pickupReady||disabled,shippingReady=simulation?.shippingReady||disabled;
   const admin=createAdminPanel({logisticsAdapter:logistics,notificationAdapter:notifications,orderAdapter,simulationAdapter:simulation?.payment,origin,mode:'test',mediaDir,checkoutReady,shippingReady,pickupReady,getStoreConfig:config,integrations,catalogAdapter:catalog,authAdapter:auth,auditAdapter:auditRepository(pool,schema,'test'),transactionalAudit:true,integrationWrites:typeof vaultKeyHex==='string'&&/^[a-fA-F0-9]{64}$/.test(vaultKeyHex),catalogOnly:false,getMetaSummary:async()=>({...feedSummary((await config()).products,p=>p.stockAvailable,origin,false),environment:'test',checkoutEnabled:false,feedEnabled:false})});
   const dist=resolve(root,'dist');
   const handle=async(req,res)=>{
     res.setHeader('X-Robots-Tag','noindex,nofollow');
     const url=new URL(req.url,'http://localhost'),path=url.pathname;
     if(path.startsWith('/loja/admin/api/'))return admin.handle(req,res,url);
     if(path.startsWith('/loja/media/'))return admin.serveMedia(req,res,path);
     if(path==='/loja/api/catalog'&&req.method==='GET') {
       const c=await config(),ready=checkoutReady(c);return json(res,200,{store:{mode:'test',checkoutEnabled:ready,simulatedCheckout:!!simulation,trackingEnabled:false,merchant:c.merchant,fulfillment:{pickup:pickupReady(c)?{label:c.fulfillment.pickup.label,days:c.fulfillment.pickup.preparationDays}:null,shipping:shippingReady(c)}},products:c.products.filter(validProduct).map(p=>publicProduct(p,ready))});
     }
     if(simulation&&req.method==='POST'&&['/loja/api/frete','/loja/api/checkout'].includes(path)){
       if(req.headers.origin!==origin)return json(res,403,{error:'Origem não autorizada.'});
       try{
         if(path.endsWith('/frete'))return json(res,200,await simulation.freight(req.shopJson));
         const result=await simulation.checkout(req.shopJson);
         res.setHeader('Set-Cookie',simulation.cookie(result.orderId));
         return json(res,200,result);
       }catch(e){return json(res,409,{error:typeof e?.code==='string'?'Não foi possível concluir a simulação.':e.message});}
     }
     if(simulation&&req.method==='GET'&&/^\/loja\/api\/order\/[0-9a-f-]{36}$/.test(path)){
       const result=await simulation.publicStatus(req,path.split('/').pop());
       return result?json(res,200,{...result,simulation:true}):json(res,404,{error:'Pedido não localizado neste navegador.'});
     }
     if(pipeline&&path==='/loja/api/webhook'&&req.method==='POST'){
       // Server only trusts signed URL parameters and independently fetched payment data.
       let size=0;for await(const chunk of req.shopPayload??req){size+=chunk.length;if(size>32000)return json(res,413,{error:'Notificação acima do limite.'});}
       const result=await pipeline.acceptWebhook({url:req.url,headers:req.headers});
       return json(res,result.status,{ok:result.status===200});
     }
     if(shippingWorker&&path==='/loja/api/logistics-webhook'&&req.method==='POST'){
       let size=0;const bits=[];for await(const chunk of req.shopPayload??req){size+=chunk.length;if(size>32000)return json(res,413,{error:'Notificação acima do limite.'});bits.push(chunk);}
       const result=await shippingWorker.acceptWebhook(Buffer.concat(bits),req.headers['x-me-signature']);
       return json(res,result.status,{ok:result.status===200});
     }
     if(path.startsWith('/loja/api/')||path==='/loja/feed-meta.csv')return json(res,409,{error:'Operação externa desativada na homologação local.'});
     if(!['GET','HEAD'].includes(req.method))return json(res,405,{error:'Método não permitido.'});
     if(path==='/loja'||path==='/loja/admin'){res.writeHead(308,{Location:path+'/'});return res.end();}
     if(!path.startsWith('/loja/')&&!path.startsWith('/assets/')&&path!=='/favicon.svg')return json(res,404,{error:'Somente módulo da loja em homologação.'});
     const match=path.match(/^\/loja\/produto\/([a-z0-9-]{1,80})\/?$/);
     if(match&&!(await config()).products.some(p=>p.id===match[1]&&validProduct(p)))return json(res,404,{error:'Produto não encontrado.'});
     let filename=resolve(dist,'.'+decodeURIComponent(match?'/loja/produto/index.html':path));
     if(!filename.startsWith(resolve(dist,'loja')+'/')&&!filename.startsWith(resolve(dist,'assets')+'/')&&filename!==resolve(dist,'favicon.svg'))return json(res,403,{error:'Acesso negado.'});
     if(existsSync(filename)&&statSync(filename).isDirectory())filename=resolve(filename,'index.html');
     if(!existsSync(filename)||!statSync(filename).isFile())return json(res,404,{error:'Arquivo não encontrado. Execute npm run build no repositório completo.'});
     res.writeHead(200,{'Content-Type':mime[extname(filename)]||'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});
     if(req.method==='HEAD')return res.end();
     const stream=createReadStream(filename);stream.on('error',()=>res.destroy());stream.pipe(res);
   };
   const app=createHttpServer({handle,logLevel});
   if(pipeline)app.decorate('paymentPipeline',pipeline);
   if(shippingWorker)app.decorate('shippingPipeline',shippingWorker);
   let inFlight=null;
   const timer=pipeline||shippingWorker?setInterval(()=>{if(!inFlight)inFlight=(async()=>{if(pipeline){await pipeline.schedulePending();await pipeline.runBatch();}if(shippingWorker){await shippingWorker.schedule();await shippingWorker.runBatch();}})().catch(()=>{}).finally(()=>{inFlight=null});},5000):null;
   timer?.unref();
   app.addHook('onClose',async()=>{if(timer)clearInterval(timer);await inFlight;await pool.end()});
   return app;
 }catch(e){await pool.end();throw e;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
   const {GOLDARA_TEST_DATABASE_URL:connectionString,GOLDARA_CATALOG_TEST_SCHEMA:schema,SHOP_HOMOLOGATION_ORIGIN:origin,SHOP_HOMOLOGATION_MEDIA_DIR:mediaDir,SHOP_HOMOLOGATION_VAULT_KEY:vaultKeyHex}=process.env;
   validateTestTarget(connectionString,schema,origin);
   if(!mediaDir||!resolve(mediaDir).includes('/goldara-catalog-test-'))throw Error('Diretório de mídia dedicado de teste obrigatório.');
   mkdirSync(mediaDir,{recursive:true,mode:0o700});
   const app=await createCatalogHomologation({connectionString,schema,origin,mediaDir,adminCredentials:resolveAdminCredentials(process.env,'SHOP_HOMOLOGATION'),vaultKeyHex,simulateSales:process.env.SHOP_HOMOLOGATION_SIMULATE_SALES==='true',orderAccessKey:process.env.SHOP_HOMOLOGATION_ORDER_ACCESS_KEY,logLevel:'info'});
   await app.listen({host:'127.0.0.1',port:Number(process.env.PORT||8081)});
   console.log('Homologação catálogo PostgreSQL local iniciada:'+app.server.address().port);
   for(const sig of ['SIGTERM','SIGINT'])process.once(sig,()=>app.close().finally(()=>process.exit(0)));
 }catch{console.error('Não foi possível iniciar a homologação local. Revise as configurações exclusivas de teste.');process.exitCode=1;}
}
