import {randomUUID} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
import {buildMetaSnapshot} from '../meta-feed.mjs';

// Reads only the canonical catalog of the chosen environment. No Meta API calls.
export function metaPreviewRepository(pool,schema,environment,{catalog,origin,mediaDir}){
 const name=validatedSchema(schema);
 if(!['test','live'].includes(environment))throw Error('Ambiente inválido.');
 async function snapshot(){
   const {data,revision}=await catalog.read();
   return {...buildMetaSnapshot(data.products,p=>p.stockAvailable,origin,false,{mediaDir}),revision};
 }
 async function listHistory(){
   return transaction(pool,name,async c=>(await c.query('SELECT revision,sha256,eligible,pending,created_at AS "createdAt" FROM meta_export_history WHERE environment=$1 ORDER BY created_at DESC,id DESC LIMIT 20',[environment])).rows);
 }
 async function summary(){
   const result=await snapshot();
   return {...result.summary,revision:result.revision,catalogName:'LVMKT',history:await listHistory(),environment,checkoutEnabled:false,feedEnabled:false};
 }
 async function exportPreview(){
   const result=await snapshot(),s=result.summary;
   if(!s.eligible)return result;
   await transaction(pool,name,async c=>{
     await c.query('INSERT INTO meta_export_history(environment,id,revision,sha256,eligible,pending) VALUES($1,$2,$3,$4,$5,$6)',[environment,randomUUID(),result.revision,s.sha256,s.eligible,s.pending]);
     // Keep bounded operational history of generated previews.
     await c.query('DELETE FROM meta_export_history WHERE environment=$1 AND id NOT IN (SELECT id FROM meta_export_history WHERE environment=$1 ORDER BY created_at DESC,id DESC LIMIT 100)',[environment]);
   });
   return result;
 }
 return {summary,exportPreview};
}
