import {newConsent,validConsent,minimizeAttribution} from '../server/privacy-model.mjs';
const KEY='goldara_shop_privacy_v2',SOURCE_KEY='goldara_shop_attribution_v2';
const GA4='G-TGK0SBQ67Y',PIXEL='1607294577443562';
const isOrder=location.pathname.startsWith('/loja/pedido');
const isTrackable=location.pathname==='/loja/'||/^\/loja\/produto\/(?:[a-z0-9-]+\/?)?$/.test(location.pathname);
let approved=false,gaStarted=false,metaStarted=false,blocked=false;
// Store only the order UUID and numeric payment reference temporarily for refresh.
// Never retain the entire redirect query (which may contain unrelated personal data).
function sanitizeOrderQuery(){
 if(!isOrder)return;
 const key='goldara_shop_order_context_v2',params=new URLSearchParams(location.search);
 try{
   sessionStorage.removeItem('goldara_last_order_query');
   if(params.has('order')){
     const order=params.get('order'),payment=params.get('payment_id');
     if(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(order||'')){
       sessionStorage.setItem(key,JSON.stringify({order,payment:/^\d{1,30}$/.test(payment||'')?payment:null,expiresAt:Date.now()+30*60000}));
     }else sessionStorage.removeItem(key);
   }
   const data=JSON.parse(sessionStorage.getItem(key)||'null'),safe=new URLSearchParams();
   if(data&&Number.isFinite(data.expiresAt)&&data.expiresAt>Date.now()&&/^[0-9a-f-]{36}$/i.test(data.order)){safe.set('order',data.order);if(/^\d{1,30}$/.test(data.payment||''))safe.set('payment_id',data.payment);}
   else sessionStorage.removeItem(key);
   window.GoldaraOrderParams=safe.toString();
 }catch{
   // Do not keep raw redirect parameters if storage is unavailable.
   const safe=new URLSearchParams(),id=params.get('order'),payment=params.get('payment_id');
   if(/^[0-9a-f-]{36}$/i.test(id||''))safe.set('order',id);
   if(/^\d{1,30}$/.test(payment||''))safe.set('payment_id',payment);
   window.GoldaraOrderParams=safe.toString();
 }
 history.replaceState(null,'',location.pathname);
}
sanitizeOrderQuery();
try{localStorage.removeItem('goldara_shop_tracking_consent_v1');sessionStorage.removeItem('goldara_shop_attribution_v1');}catch{}
function state(){if(blocked)return null;try{return validConsent(JSON.parse(localStorage.getItem(KEY)||'null'))}catch{return null}}
function allowed(category='analytics'){const s=state();return approved&&!!s&&s[category]===true;}
function addScript(url,id){if(document.getElementById(id))return;const s=document.createElement('script');s.src=url;s.async=true;s.id=id;s.referrerPolicy='no-referrer';document.head.append(s)}
function captureAttribution(){
 if(!allowed('analytics')||!isTrackable)return;
 const value=minimizeAttribution(Object.fromEntries(new URLSearchParams(location.search)));
 if(value.utm_source)try{sessionStorage.setItem(SOURCE_KEY,JSON.stringify(value))}catch{}
}
function attribution(){if(!allowed('analytics'))return {};captureAttribution();try{return minimizeAttribution(JSON.parse(sessionStorage.getItem(SOURCE_KEY)||'{}'))}catch{return {}}}
function scrubQuery(){
 // Product fallback needs only a validated SKU. No arbitrary query is given to third-party scripts.
 const sku=new URLSearchParams(location.search).get('sku');
 const safe=location.pathname==='/loja/produto/'&&/^[a-z0-9-]{1,80}$/.test(sku||'')?'?sku='+encodeURIComponent(sku):'';
 if(location.search!==safe)history.replaceState(null,'',location.pathname+safe);
}
function start(){
 if(!approved||!isTrackable)return; // Never load analytics/marketing scripts on checkout or order pages.
 captureAttribution();
 if(!allowed('analytics')&&!allowed('marketing'))return;
 scrubQuery();
 if(allowed('analytics')&&!gaStarted){
   gaStarted=true;window.dataLayer=window.dataLayer||[];window.gtag=window.gtag||function(){window.dataLayer.push(arguments)};
   window.gtag('consent','default',{analytics_storage:'granted',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'});
   window.gtag('js',new Date());window.gtag('config',GA4,{send_page_view:false,allow_google_signals:false,allow_ad_personalization_signals:false,page_location:location.origin+location.pathname,page_referrer:''});
   window.gtag('event','page_view',{page_location:location.origin+location.pathname,page_referrer:''});
   addScript('https://www.googletagmanager.com/gtag/js?id='+GA4,'goldara-shop-ga4');
 }
 if(allowed('marketing')&&!metaStarted){
   metaStarted=true;
   if(!window.fbq){const n=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};window.fbq=n;window._fbq=n;n.push=n;n.loaded=true;n.version='2.0';n.queue=[]}
   window.fbq('consent','grant');window.fbq('set','autoConfig',false,PIXEL);window.fbq('init',PIXEL);window.fbq('track','PageView');addScript('https://connect.facebook.net/en_US/fbevents.js','goldara-shop-meta');
 }
}
function track(name,params){
 if(!isTrackable||!['view_item','add_to_cart'].includes(name))return;
 const items=(Array.isArray(params?.items)?params.items:[]).filter(i=>/^[a-z0-9-]{1,80}$/.test(i.item_id||'')&&Number.isSafeInteger(i.quantity)&&i.quantity>0&&i.quantity<=10&&Number.isFinite(i.price)&&i.price>=0).slice(0,20).map(i=>({item_id:i.item_id,quantity:i.quantity,price:i.price}));
 const value=items.reduce((n,i)=>n+i.price*i.quantity,0);
 if(allowed('analytics')&&gaStarted)window.gtag?.('event',name,{currency:'BRL',value,items});
 if(allowed('marketing')&&metaStarted)window.fbq?.('track',name==='view_item'?'ViewContent':'AddToCart',{currency:'BRL',value,content_ids:items.map(i=>i.item_id),contents:items.map(i=>({id:i.item_id,quantity:i.quantity,item_price:i.price})),content_type:'product'});
}
function clearCategory(category){
 if(category==='analytics'){try{sessionStorage.removeItem(SOURCE_KEY)}catch{}}
 const pattern=category==='analytics'?/^(_ga(?:_|$)|_gid$|_gat(?:_|$))/:/^(_fbp|_fbc)$/;
 try{for(const cookie of document.cookie.split(';')){const k=cookie.split('=')[0].trim();if(pattern.test(k)){for(const path of ['/','/loja/']){document.cookie=k+'=; Max-Age=0; path='+path;if(location.hostname==='goldaraoficial.com.br')document.cookie=k+'=; Max-Age=0; path='+path+'; domain=.goldaraoficial.com.br';}}}}catch{}
}
function applyWithdrawal(reload=true){
 const stopGa=!allowed('analytics'),stopMeta=!allowed('marketing');
 if(stopGa)clearCategory('analytics');if(stopMeta)clearCategory('marketing');
 if(stopGa&&gaStarted){window['ga-disable-'+GA4]=true;window.gtag?.('consent','update',{analytics_storage:'denied',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'});}
 if(stopMeta&&metaStarted)window.fbq?.('consent','revoke');
 // A loaded third-party script cannot be reliably unloaded; reload catalog/product
 // on withdrawal to get a clean page. Checkout/order never have vendor scripts.
 if((stopGa&&gaStarted)||(stopMeta&&metaStarted)){if(reload)location.reload();return true;}
 return false;
}
function panel(){
 if(document.querySelector('#shop-consent'))return;
 const node=document.createElement('section');node.id='shop-consent';node.setAttribute('aria-label','Preferências de cookies');node.className='shop-consent';
 const title=document.createElement('strong');title.textContent='Sua privacidade';
 const p=document.createElement('p');p.textContent=approved?'Usamos armazenamento necessário ao carrinho. Você decide separadamente se permite análise de uso ou publicidade. Recusar não impede a compra.':'O armazenamento necessário ao carrinho funciona normalmente. As ferramentas externas de mensuração e publicidade estão desativadas.';
 const link=document.createElement('a');link.href='/loja/privacidade/';link.textContent='Política de Privacidade';
 const current=state();
 function option(label,checked){const wrap=document.createElement('label');wrap.className='check';const input=document.createElement('input');input.type='checkbox';input.checked=approved&&checked===true;input.disabled=!approved;const text=document.createElement('span');text.textContent=label;wrap.append(input,text);return {wrap,input};}
 const analytics=option('Análise de uso e origem das visitas (Google Analytics)',current?.analytics);
 const marketing=option('Publicidade e mensuração de anúncios (Meta Pixel)',current?.marketing);
 const buttons=document.createElement('div');buttons.className='shop-consent-actions';
 function save(a,m){
   const decision=newConsent(approved&&a,approved&&m);
   try{localStorage.setItem(KEY,JSON.stringify(decision));blocked=false}catch{blocked=true;try{localStorage.removeItem(KEY)}catch{}applyWithdrawal(false);p.textContent='Não foi possível salvar a preferência. A mensuração foi bloqueada nesta página. Revise as permissões de armazenamento do navegador.';return;}
   node.remove();if(!applyWithdrawal())start();
 }
 function button(label,action,disabled=false){const b=document.createElement('button');b.textContent=label;b.type='button';b.className='btn outline';b.disabled=disabled;b.addEventListener('click',action);buttons.append(b)}
 button('Recusar opcionais',()=>save(false,false));button('Aceitar opcionais',()=>save(true,true),!approved);button('Salvar minhas escolhas',()=>save(analytics.input.checked,marketing.input.checked));
 node.append(title,p,link,analytics.wrap,marketing.wrap,buttons);document.body.append(node);
}
window.GoldaraShopTracking={track,allowed,attribution,consent:()=>state(),activate(value){approved=value===true&&location.hostname==='goldaraoficial.com.br';if(approved&&!state())panel();if(!applyWithdrawal())start()}};
window.addEventListener('storage',e=>{if(e.key===KEY||e.key===null){if(!applyWithdrawal())start()}});
window.setInterval?.(()=>{if(gaStarted||metaStarted)applyWithdrawal()},60000);
document.addEventListener('visibilitychange',()=>{if(gaStarted||metaStarted)applyWithdrawal()});
document.addEventListener('DOMContentLoaded',()=>{document.querySelectorAll('.cookie-settings').forEach(b=>b.addEventListener('click',panel));});
