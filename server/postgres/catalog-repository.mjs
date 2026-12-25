// @ts-check
import {createHash,randomUUID} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
import {auditEvent} from './admin-audit.mjs';
import {normalizeProduct,validateVariants,normalizeFulfillment} from '../catalog-validation.mjs';
/** @typedef {import('pg').Pool} Pool */
/** @typedef {import('pg').PoolClient} Client */
/** @typedef {import('../commerce-types.js').Environment} Environment */
/** @typedef {import('../catalog-validation.mjs').Product} Product */
/** @typedef {Product & {stockAvailable:number,stockCommitted:number}} CatalogProduct */
/** @typedef {{merchant:Record<string,unknown>,fulfillment:Record<string,unknown>}} Seed */
/** @typedef {{revision:string,product:unknown}} SaveInput */
/** @typedef {{sku:string, name:string, active:boolean, price_cents:string|null, installments_max:number|null, stock_on_hand:number,stock_reserved:number,metadata:Record<string,unknown>}} CatalogRow */
/** @param {CatalogRow} row @returns {CatalogProduct} */
function dto(row){
 return /** @type {CatalogProduct} */({...row.metadata,id:row.sku,active:row.active,priceCents:row.price_cents===null?null:Number(row.price_cents),installmentsMax:row.installments_max,stock:row.stock_on_hand,stockAvailable:row.stock_on_hand-row.stock_reserved,stockCommitted:row.stock_reserved});
}
/** Revision includes inventory, not just description changes: a stale absolute quantity must never replenish a sale inadvertently.
 * @param {string} rev @param {CatalogRow[]} rows */
function revision(rev,rows){
 return createHash('sha256').update(JSON.stringify([rev,rows.map(r=>[r.sku,r.stock_on_hand,r.stock_reserved])])).digest('hex');
}
/** @param {unknown} expected @param {string} actual */
function expectRevision(expected,actual){if(typeof expected!=='string'||expected!==actual)throw Error('O catálogo ou estoque mudou. Atualize antes de salvar.');}
/** @param {unknown} actor */
function actorCheck(actor){if(typeof actor!=='string'||!actor.trim()||actor.length>120)throw Error('Administrador não identificado.');}
/** @param {Pool} pool @param {string} schema @param {Environment} environment @param {{mediaDir:string}} options */
export function catalogRepository(pool,schema,environment,{mediaDir}){
 const name=validatedSchema(schema);
 if(environment!=='test'&&environment!=='live')throw Error('Ambiente inválido.');
 /** Idempotent initialization; never overwrite existing settings or stock and never infer legacy inventory.
  * @param {Seed} seed */
 async function initialize(seed){
   return transaction(pool,name,async c=>{
     await c.query('INSERT INTO catalog_state(environment,revision,merchant,fulfillment) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[environment,randomUUID(),JSON.stringify(seed.merchant),JSON.stringify(seed.fulfillment)]);
   });
 }
 /** @param {Client} c @param {boolean} write */
 async function snapshot(c,write){
   // Serialize catalog edits and protect the absolute stock revision. Same SKU lock order as reservations/payments.
   // Bulk inventory locking is restricted to short administrative saves; no HTTP calls inside the transaction.
   const state=(await c.query('SELECT * FROM catalog_state WHERE environment=$1'+(write?' FOR UPDATE':' FOR SHARE'),[environment])).rows[0];
   if(!state)throw Error('Catálogo não inicializado.');
   const rows=/** @type {CatalogRow[]} */((await c.query('SELECT s.*,p.metadata FROM skus s JOIN catalog_products p USING(environment,sku) WHERE s.environment=$1 ORDER BY s.sku'+(write?' FOR UPDATE OF s':''),[environment])).rows);
   return {state,rows,revision:revision(state.revision,rows)};
 }
 /** Public data and revision are from the same snapshot. */
 async function read(){
   return transaction(pool,name,async c=>{
     const s=await snapshot(c,false);
     return {revision:s.revision,data:{merchant:s.state.merchant,fulfillment:s.state.fulfillment,products:s.rows.map(dto)}};
   });
 }
 async function list(){const s=await read();return {revision:s.revision,writable:true,products:s.data.products};}
 async function settings(){const s=await read();return {revision:s.revision,writable:true,merchant:s.data.merchant,fulfillment:s.data.fulfillment};}
 /** @param {Client} c @param {string} type @param {Record<string,unknown>} payload @param {Record<string,unknown>|null} [fulfillment] */
 async function bump(c,type,payload,fulfillment=null){
   const rev=randomUUID();
   await c.query('UPDATE catalog_state SET revision=$2,updated_at=now(),fulfillment=COALESCE($3::jsonb,fulfillment) WHERE environment=$1',[environment,rev,fulfillment===null?null:JSON.stringify(fulfillment)]);
   await c.query('INSERT INTO outbox(environment,id,event_key,event_type,payload) VALUES($1,$2,$3,$4,$5)',[environment,randomUUID(),'catalog:'+rev,type,JSON.stringify(payload)]);
   return rev;
 }
 /** @param {SaveInput} input @param {string|undefined} id @param {string} actor */
 async function save(input,id,actor){
   actorCheck(actor);
   return transaction(pool,name,async c=>{
     const s=await snapshot(c,true);expectRevision(input?.revision,s.revision);
     const list=s.rows.map(dto),old=id?s.rows.find(r=>r.sku===id):undefined;
     if(id&&!old)throw Error('Produto não encontrado.');
     const current=old?dto(old):undefined;
     const p=normalizeProduct(input.product,current,{mediaDir,reserved:old?.stock_reserved??0});
     if(!id&&s.rows.some(r=>r.sku===p.id))throw Error('Já existe um produto com este SKU.');
     validateVariants(p,list);
     const {id:sku,active,priceCents,installmentsMax,stock,stockAvailable:_available,stockCommitted:_committed,...metadata}=p;
     const label=[p.name,p.model,p.color].filter(Boolean).join(' · ').slice(0,250);
     if(old){
       await c.query('UPDATE skus SET name=$3,active=$4,price_cents=$5,installments_max=$6,stock_on_hand=$7,updated_at=now() WHERE environment=$1 AND sku=$2',[environment,sku,label,active,priceCents,installmentsMax,stock]);
       await c.query('UPDATE catalog_products SET metadata=$3 WHERE environment=$1 AND sku=$2',[environment,sku,JSON.stringify(metadata)]);
     }else{
       await c.query('INSERT INTO skus(environment,sku,name,active,price_cents,installments_max,stock_on_hand) VALUES($1,$2,$3,$4,$5,$6,$7)',[environment,sku,label,active,priceCents,installmentsMax,stock]);
       await c.query('INSERT INTO catalog_products(environment,sku,metadata) VALUES($1,$2,$3)',[environment,sku,JSON.stringify(metadata)]);
     }
     if((old?.stock_on_hand??0)!==stock)await c.query('INSERT INTO catalog_stock_adjustments(environment,id,sku,before_on_hand,after_on_hand,reserved,actor) VALUES($1,$2,$3,$4,$5,$6,$7)',[environment,randomUUID(),sku,old?.stock_on_hand??0,stock,old?.stock_reserved??0,actor]);
     await bump(c,'catalog.product_changed',{sku});
     await auditEvent(c,environment,actor,old?'product_update':'product_create',sku);
     const next=await snapshot(c,false);
     return {id:sku,revision:next.revision};
   });
 }
 /** @param {{revision:string}} input @param {string} actor */
 async function saveSettings(input,actor){
   actorCheck(actor);
   return transaction(pool,name,async c=>{
     const s=await snapshot(c,true);expectRevision(input?.revision,s.revision);
     const value=normalizeFulfillment(input,s.state.fulfillment);
     await bump(c,'catalog.fulfillment_changed',{},value);
     await auditEvent(c,environment,actor,'settings_update');
     const next=await snapshot(c,false);return {revision:next.revision};
   });
 }
 return {writable:true,initialize,read,list,save,settings,saveSettings};
}
