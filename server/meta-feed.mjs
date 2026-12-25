import {validProduct,safeImage} from './checkout.mjs';
import {conditionValues,gtinValid,trackedProductUrl,variantInfo} from './product-commerce.mjs';
import {createHash} from 'node:crypto';
import {statSync} from 'node:fs';
import {resolve} from 'node:path';
const columns=['id','title','description','availability','condition','price','sale_price','link','image_link','additional_image_link','brand','item_group_id','color','custom_label_0','gtin','google_product_category'];
const clean=value=>String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim();
const csv=value=>'"'+clean(value).replace(/"/g,'""')+'"';
const unsafeCell=value=>/^[=+\-@]/.test(clean(value));
function imageUsable(value,mediaDir){
 if(!safeImage(value))return false;
 if(value.startsWith('/')&&mediaDir){
   try{const stat=statSync(resolve(mediaDir,value.split('/').pop()));return stat.isFile()&&stat.size>0&&stat.size<=8*1024**2}catch{return false}
 }
 // External HTTPS URLs are validated syntactically; no server-side network fetch.
 return true;
}
function absoluteImage(value,origin){return new URL(value,origin).href;}
export function feedProblem(p,stock,options={}){
 if(!p?.active)return 'Rascunho / inativo';
 if(!validProduct(p))return 'Cadastro obrigatório incompleto ou inválido';
 if(!conditionValues.has(p.metaCondition))return 'Selecione a condição para a Meta';
 if(!imageUsable(p.image,options.mediaDir))return 'Foto principal inválida, ausente ou acima de 8 MB';
 if(!clean(p.name)||!clean(p.brand)||!clean(p.description))return 'Título, descrição ou marca vazios';
 if([p.name,p.brand,p.description,p.color,p.model,p.googleProductCategory].some(unsafeCell))return 'Texto começa com caractere interpretável como fórmula';
 if(stock!==undefined&&(!Number.isSafeInteger(stock)||stock<0||stock>p.stock))return 'Estoque disponível inconsistente';
 return '';
}
function rowFor(p,stock,origin,options){
 const v=variantInfo(p),promo=Number.isSafeInteger(p.compareAtCents)&&p.compareAtCents>p.priceCents;
 const image=absoluteImage(p.image,origin);
 const extra=[];
 for(const src of Array.isArray(p.images)?p.images:[]){
   if(!imageUsable(src,options.mediaDir))continue;
   const url=absoluteImage(src,origin);
   if(url===image||extra.includes(url)||url.includes('|'))continue;
   if([...extra,url].join('|').length<=2000)extra.push(url);
 }
 return {id:p.id,title:clean([p.name,v.model&&!p.name.includes(v.model)?v.model:'',v.color&&!p.name.includes(v.color)?v.color:''].filter(Boolean).join(' ')).slice(0,150),description:clean(p.description).slice(0,5000),availability:stock>0?'in stock':'out of stock',condition:p.metaCondition,price:((promo?p.compareAtCents:p.priceCents)/100).toFixed(2)+' BRL',sale_price:promo?(p.priceCents/100).toFixed(2)+' BRL':'',link:trackedProductUrl(p.id,'shopping',origin),image_link:image,additional_image_link:extra.join('|'),brand:p.brand,item_group_id:v.groupId,color:v.color,custom_label_0:v.model,gtin:gtinValid(p.gtin)?p.gtin:'',google_product_category:p.googleProductCategory||''};
}
export function buildMetaSnapshot(products,available,origin,ready=false,options={}){
 const site=new URL(origin);
 if(site.protocol!=='https:'||site.username||site.password||site.origin!==origin.replace(/\/$/,''))throw Error('Origem HTTPS do feed inválida.');
 const counts=new Map();for(const p of products)counts.set(p.id,(counts.get(p.id)||0)+1);
 const rows=[],items=[];
 for(const p of products){
   const stock=p.active?available(p):null;
   const reason=feedProblem(p,stock,options)||(p.active&&!Number.isSafeInteger(stock)?'Estoque disponível inconsistente':'')||(counts.get(p.id)>1?'SKU duplicado':'');
   const eligible=!reason;
   const row=eligible?rowFor(p,stock,origin,options):null;
   if(row)rows.push(row);
   items.push({id:p.id,name:p.name,active:p.active===true,eligible,reason,stock,groupId:variantInfo(p).groupId,price:row?.price??null,salePrice:row?.sale_price??null,availability:row?.availability??null,link:row?.link??null});
 }
 const active=items.filter(p=>p.active).length,pending=items.filter(p=>p.active&&!p.eligible).length;
 const content=[columns.join(','),...rows.map(row=>columns.map(c=>csv(row[c])).join(','))].join('\r\n')+'\r\n';
 const summary={ready:!!ready&&rows.length>0&&pending===0,feedUrl:new URL('/loja/feed-meta.csv',origin).href,eligible:rows.length,active,pending,drafts:items.length-active,inStock:rows.filter(r=>r.availability==='in stock').length,outOfStock:rows.filter(r=>r.availability==='out of stock').length,generatedAt:new Date().toISOString(),sha256:createHash('sha256').update(content).digest('hex'),items};
 return {rows,content,summary};
}
export function metaRows(products,available,origin){return buildMetaSnapshot(products,available,origin).rows;}
export function renderMetaFeed(products,available,origin){return buildMetaSnapshot(products,available,origin).content;}
export function feedSummary(products,available,origin,ready,options){return buildMetaSnapshot(products,available,origin,ready,options).summary;}
