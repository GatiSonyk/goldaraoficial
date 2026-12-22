// Shared, deterministic commerce metadata. Each variant is a distinct SKU.
export const maxInstallments=v=>Number.isSafeInteger(v)&&v>=1&&v<=12?v:null;
export function variantInfo(p){
 const group=typeof p.groupId==='string'&&/^[a-z0-9-]{1,80}$/.test(p.groupId)?p.groupId:'';
 return {groupId:group,model:typeof p.model==='string'?p.model:'',color:typeof p.color==='string'?p.color:''}
}
export function variantLabel(p){return [p.model,p.color].filter(Boolean).join(' · ')||p.name}
export function groupCatalog(products){
 const groups=new Map();for(const p of products){const group=variantInfo(p).groupId,key=group?'group:'+group:'sku:'+p.id;const current=groups.get(key);if(!current||(!current.stock&&p.stock>0))groups.set(key,p)}
 return [...groups.values()]
}
export const conditionValues=new Set(['new','refurbished','used']);
export const gtinValid=v=>typeof v==='string'&&/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(v);
export function trackedProductUrl(id,channel='direct',origin='https://goldaraoficial.com.br'){
 if(!/^[a-z0-9-]{1,80}$/.test(String(id||'')))return '';
 const url=new URL('/loja/produto/'+id+'/',origin);
 const links={shopping:['IGShopping','Social','product_tag'],bio:['instagram','social','link_in_bio'],direct:['instagram','direct','eu_quero'],ads:['meta','paid_social','product_ad']};
 if(links[channel]){const [source,medium,content]=links[channel];for(const [key,val] of Object.entries({utm_source:source,utm_medium:medium,utm_content:content,utm_campaign:'goldara_'+id.slice(0,64)}))url.searchParams.set(key,val)}
 return url.href
}
export function cleanAttribution(value){
 if(!value||typeof value!=='object'||Array.isArray(value))return {};
 const source=String(value.utm_source||'').toLowerCase();
 if(!['igshopping','instagram','facebook','meta','google','bing','whatsapp','email'].includes(source))return {};
 const out={utm_source:source};
 for(const k of ['utm_medium','utm_content','utm_campaign']){const v=value[k];if(typeof v==='string'&&/^[a-zA-Z0-9_.-]{1,100}$/.test(v))out[k]=v.toLowerCase()}
 return out
}
export function attributionChannel(value){const a=cleanAttribution(value);if(a.utm_source==='igshopping')return 'Sacolinha Instagram';if(a.utm_source==='instagram'&&a.utm_content==='eu_quero'&&a.utm_medium==='direct')return 'Instagram Direct';if(a.utm_source==='instagram'&&a.utm_content==='link_in_bio')return 'Instagram Bio';if(['meta','facebook','instagram'].includes(a.utm_source)&&a.utm_medium==='paid_social')return 'Meta Ads';if(a.utm_source==='google')return 'Google';if(a.utm_source==='instagram')return 'Instagram (outros)';return a.utm_source||'Sem atribuição'}
