import {test} from 'node:test';import assert from 'node:assert/strict';
import {newConsent} from './privacy-model.mjs';
const storage=initial=>{const data=new Map(Object.entries(initial||{}));return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)}};
function dom(path,search='',choice){
 const scripts=[],listeners={},all=[];let reloads=0;
 class Node {
   constructor(tag){this.tag=tag;this.children=[];this.events={};all.push(this)}
   append(...nodes){this.children.push(...nodes);for(const n of nodes)n.parent=this;if(this===doc.head)scripts.push(...nodes.filter(n=>n.tag==='script'))}
   setAttribute(k,v){this[k]=v}addEventListener(k,fn){this.events[k]=fn}
   remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);this.removed=true}
 }
 const doc={createElement:t=>new Node(t),querySelector:sel=>all.find(n=>n.id===sel.slice(1)&&!n.removed)||null,getElementById:id=>all.find(n=>n.id===id&&!n.removed)||null,querySelectorAll:()=>[],cookie:'',addEventListener(){}};
 doc.head=new Node('head');doc.body=new Node('body');
 const location={pathname:path,search,hostname:'goldaraoficial.com.br',origin:'https://goldaraoficial.com.br',reload:()=>reloads++};
 const localStorage=storage(choice?{'goldara_shop_privacy_v2':JSON.stringify(choice)}:{goldara_shop_tracking_consent_v1:'accepted'});
 const sessionStorage=storage();
 const window={addEventListener:(name,fn)=>listeners[name]=fn};
 Object.assign(globalThis,{document:doc,location,localStorage,sessionStorage,window,history:{replaceState(_a,_b,url){const split=url.split('?');location.pathname=split[0];location.search=split[1]?'?'+split[1]:'';}}});
 return {doc,scripts,all,window,location,localStorage,sessionStorage,listeners,reloads:()=>reloads};
}
let run=0;
async function load(){await import('../assets/shop-tracking.js?test='+ ++run)}
test('navegador: antes da escolha nenhum script; analytics sem Meta; retirar recarrega e bloqueia',async()=>{
 const d=dom('/loja/','?utm_source=instagram&utm_medium=direct&email=private%40example.com');await load();
 d.window.GoldaraShopTracking.activate(true);assert.equal(d.scripts.length,0);
 const checks=d.all.filter(n=>n.tag==='input');assert.equal(checks.length,2);assert.equal(checks[0].checked,false);assert.equal(checks[1].checked,false);
 checks[0].checked=true;
 d.all.find(n=>n.tag==='button'&&n.textContent==='Salvar minhas escolhas').events.click();
 assert.equal(d.scripts.length,1);assert.match(d.scripts[0].src,/googletagmanager/);assert.equal(d.location.search,'');
 assert.deepEqual(d.window.GoldaraShopTracking.attribution(),{utm_source:'instagram',utm_medium:'direct'});
 assert.equal(d.window.GoldaraShopTracking.allowed('marketing'),false);
 d.localStorage.setItem('goldara_shop_privacy_v2',JSON.stringify(newConsent(false,false)));d.listeners.storage({key:'goldara_shop_privacy_v2'});
 assert.equal(d.reloads(),1);assert.deepEqual(d.window.GoldaraShopTracking.attribution(),{});assert.equal(d.window['ga-disable-G-TGK0SBQ67Y'],true);
});
test('navegador: Meta isolado do GA; backend desabilitado e checkout/pedido nunca carregam tags',async()=>{
 const d=dom('/loja/produto/capa/','',newConsent(false,true));await load();d.window.GoldaraShopTracking.activate(true);
 assert.equal(d.scripts.length,1);assert.match(d.scripts[0].src,/facebook/);assert.equal(d.window.GoldaraShopTracking.allowed('analytics'),false);
 for(const path of ['/loja/checkout/','/loja/pedido/']){
   const x=dom(path,path.includes('pedido')?'?order=12345678-1234-4234-8234-123456789abc&payment_id=123&email=private%40example.com':'',newConsent(true,true));await load();x.window.GoldaraShopTracking.activate(true);assert.equal(x.scripts.length,0);
   if(path.includes('pedido')){assert.equal(x.location.search,'');assert.ok(!x.window.GoldaraOrderParams.includes('email'));assert.ok(!JSON.stringify(x.sessionStorage.getItem('goldara_shop_order_context_v2')).includes('private'));}
 }
 const y=dom('/loja/','',newConsent(true,true));await load();y.window.GoldaraShopTracking.activate(false);assert.equal(y.scripts.length,0);
});
