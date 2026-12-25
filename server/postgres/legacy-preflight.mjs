// Read-only, explicit local paths. Prints aggregate findings only; never copies
// order/customer/credential data or modifies the source database.
import {DatabaseSync} from 'node:sqlite';
import {existsSync,readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

function inspectCatalog(path){
 if(!path||!existsSync(path))return {present:false,valid:false,products:0,active:0,invalid:0,ids:new Set()};
 const c=JSON.parse(readFileSync(path,'utf8'));
 if(!Array.isArray(c.products))throw Error('Catálogo inválido.');
 let invalid=0,active=0;const ids=new Set();
 for(const p of c.products){
   const valid=p&&typeof p.id==='string'&&/^[a-z0-9-]{1,80}$/.test(p.id)&&!ids.has(p.id)&&Number.isSafeInteger(p.stock)&&p.stock>=0&&p.stock<=2147483647&&(!p.active||(Number.isSafeInteger(p.priceCents)&&p.priceCents>0));
   if(!valid)invalid++;
   if(p?.active===true)active++;
   if(typeof p?.id==='string')ids.add(p.id);
 }
 return {present:true,valid:invalid===0,products:c.products.length,active,invalid,ids};
}
export function legacyPreflight(catalogPath,ordersPath){
 const cat=inspectCatalog(catalogPath);
 let orders={present:false,total:null,byStatus:{},unknownEnvironment:0,invalidItemRows:0,orphanItemLines:0};
 if(ordersPath&&existsSync(ordersPath)){
   const db=new DatabaseSync(ordersPath,{readOnly:true});
   try{
     db.exec('PRAGMA query_only=ON; BEGIN');
     const columns=db.prepare('PRAGMA table_info(orders)').all().map(x=>x.name);
     if(!['id','status','items'].every(x=>columns.includes(x)))throw Error('Banco de pedidos incompatível.');
     const rows=db.prepare('SELECT status,items,'+(columns.includes('environment')?'environment':'NULL AS environment')+' FROM orders').iterate();
     orders={present:true,total:0,byStatus:{},unknownEnvironment:0,invalidItemRows:0,orphanItemLines:0};
     const statuses=new Set(['creating','pending','approved','refunded','review','cancelled']);
     for(const row of rows){
       orders.total++;
       const status=statuses.has(row.status)?row.status:'unknown';
       orders.byStatus[status]=(orders.byStatus[status]||0)+1;
       if(!['test','live'].includes(row.environment))orders.unknownEnvironment++;
       try{
         const items=JSON.parse(row.items);
         if(!Array.isArray(items)||!items.length||items.some(x=>!x||typeof x.id!=='string'||!Number.isSafeInteger(x.quantity)||x.quantity<1))throw Error('Invalid items');
         orders.orphanItemLines+=items.filter(i=>!cat.ids.has(i.id)).length;
       }catch{orders.invalidItemRows++}
     }
     db.exec('COMMIT');
   }finally{db.close()}
 }
 const {ids,...catalog}=cat;
 const blockers=[];
 if(!catalog.present||!catalog.valid)blockers.push('CATALOG_NOT_VERIFIED');
 if(!orders.present)blockers.push('ORDER_STORE_NOT_VERIFIED');
 if(orders.present&&orders.total!==0)blockers.push('EXISTING_ORDERS_REQUIRE_RECONCILIATION');
 if(orders.unknownEnvironment)blockers.push('UNCLASSIFIED_ORDER_ENVIRONMENT');
 if(orders.invalidItemRows||orders.orphanItemLines)blockers.push('ORDER_ITEM_INCONSISTENCY');
 return {catalog,orders,blockers,safeToSeedEmptyInventory:blockers.length===0,readOnly:true,warning:'Executar com as gravações pausadas e backup verificado. Não é uma migração nem uma autorização de go-live.'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
   if(process.argv.length!==4)throw Error('Use npm run shop:postgres:preflight -- /caminho/catalog.json /caminho/orders.sqlite');
   const result=legacyPreflight(process.argv[2],process.argv[3]);console.log(JSON.stringify(result,null,2));
   if(!result.safeToSeedEmptyInventory)process.exitCode=2;
 }catch{console.error('Pré-verificação não concluída. Confirme os dois caminhos e formatos privados; nenhum dado foi alterado.');process.exitCode=1}
}
