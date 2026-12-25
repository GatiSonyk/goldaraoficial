import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync,mkdirSync,writeFileSync,renameSync,statSync,unlinkSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {normalizeProduct,validateVariants,normalizeFulfillment} from './catalog-validation.mjs';
export {localMediaName,productMedia} from './catalog-validation.mjs';
const hash=raw=>createHash('sha256').update(raw).digest('hex');
export function catalogStore({cfgPath,seedPath,mediaDir,privatePath,committedUnits}){const writable=privatePath===true&&resolve(cfgPath)!==resolve(seedPath);
function read(){const path=existsSync(cfgPath)?cfgPath:seedPath;const raw=readFileSync(path,'utf8'),data=JSON.parse(raw);if(!Array.isArray(data.products))throw Error('Catálogo inválido. Verifique a configuração no servidor.');return {data,raw,revision:hash(raw)}}
function write(snapshot,data){if(!writable)throw Error('Configure o arquivo privado STORE_CONFIG antes de salvar.');const current=read();if(current.revision!==snapshot.revision)throw Error('O catálogo mudou. Atualize antes de salvar.');mkdirSync(dirname(cfgPath),{recursive:true});const history=resolve(dirname(cfgPath),'catalog.history');mkdirSync(history,{recursive:true,mode:0o700});const backup=resolve(history,current.revision+'.json');if(!existsSync(backup))writeFileSync(backup,current.raw,{mode:0o600,flag:'wx'});const temp=cfgPath+'.'+randomUUID()+'.tmp';const raw=JSON.stringify(data,null,2)+'\n';try{writeFileSync(temp,raw,{mode:0o600,flag:'wx'});renameSync(temp,cfgPath)}catch(e){try{unlinkSync(temp)}catch{}throw e}return {data,revision:hash(raw)}}
function snapshot(expected){const snap=read();if(typeof expected!=='string'||expected!==snap.revision)throw Error('O catálogo mudou. Atualize antes de salvar.');return snap}
function list(){const s=read();return {revision:s.revision,writable,products:s.data.products.map(p=>({...p,images:Array.isArray(p.images)?p.images:p.image?[p.image]:[],stockAvailable:Math.max(0,(Number(p.stock)||0)-committedUnits(p.id)),stockCommitted:committedUnits(p.id)}))}}
function save(input,id){const s=snapshot(input?.revision);const list=s.data.products;const current=id?list.find(p=>p.id===id):null;if(id&&!current)throw Error('Produto não encontrado.');if(!id&&list.some(p=>p.id===input?.product?.id))throw Error('Já existe um produto com este SKU.');const p=normalizeProduct(input.product,current,{mediaDir,reserved:committedUnits(input.product?.id)});validateVariants(p,list);
const next={...s.data,products:id?list.map(x=>x.id===id?p:x):[...list,p]};const changed=write(s,next);return {revision:changed.revision,id:p.id}}
function settings(){const s=read();return {revision:s.revision,writable,merchant:s.data.merchant||{},fulfillment:s.data.fulfillment||{}}}
function saveSettings(input){const s=snapshot(input?.revision);const f=normalizeFulfillment(input,s.data.fulfillment||{});return {revision:write(s,{...s.data,fulfillment:f}).revision}}
return {read,list,save,settings,saveSettings,writable}}
