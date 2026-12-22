import {validProduct,safeImage} from './checkout.mjs';
import {conditionValues,gtinValid,trackedProductUrl,variantInfo} from './product-commerce.mjs';
const columns=['id','title','description','availability','condition','price','sale_price','link','image_link','brand','item_group_id','color','custom_label_0','gtin','google_product_category'];
const clean=value=>String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim();
const csv=value=>'"'+clean(value).replace(/"/g,'""')+'"';
export function feedProblem(p){
 if(!validProduct(p))return 'Rascunho ou cadastro incompleto';
 if(!conditionValues.has(p.metaCondition))return 'Selecione a condição para a Meta';
 if(!safeImage(p.image))return 'Foto inválida';
 return ''
}
export function metaRows(products,available,origin){return products.filter(p=>!feedProblem(p)).map(p=>{const v=variantInfo(p),promo=Number.isSafeInteger(p.compareAtCents)&&p.compareAtCents>p.priceCents;
 const image=p.image.startsWith('/')?new URL(p.image,origin).href:p.image;
 return {id:p.id,title:clean([p.name,v.model&&!p.name.includes(v.model)?v.model:'',v.color&&!p.name.includes(v.color)?v.color:''].filter(Boolean).join(' ')).slice(0,150),description:clean(p.description).slice(0,5000),availability:available(p)>0?'in stock':'out of stock',condition:p.metaCondition,price:((promo?p.compareAtCents:p.priceCents)/100).toFixed(2)+' BRL',sale_price:promo?(p.priceCents/100).toFixed(2)+' BRL':'',link:trackedProductUrl(p.id,'shopping',origin),image_link:image,brand:p.brand,item_group_id:v.groupId,color:v.color,custom_label_0:v.model,gtin:gtinValid(p.gtin)?p.gtin:'',google_product_category:p.googleProductCategory||''}
})}
export function renderMetaFeed(products,available,origin){return [columns.join(','),...metaRows(products,available,origin).map(row=>columns.map(c=>csv(row[c])).join(','))].join('\r\n')+'\r\n'}
export function feedSummary(products,available,origin,ready){return {ready,feedUrl:new URL('/loja/feed-meta.csv',origin).href,eligible:products.filter(p=>!feedProblem(p)).length,active:products.filter(validProduct).length,items:products.map(p=>({id:p.id,name:p.name,eligible:!feedProblem(p),reason:feedProblem(p),stock:available(p),groupId:variantInfo(p).groupId}))}}
