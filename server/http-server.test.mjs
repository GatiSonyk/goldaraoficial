import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHttpServer} from './http-server.mjs';
import {checkoutRequestKey,checkoutFingerprint} from './checkout-idempotency.mjs';

test('Fastify valida os contratos sem aceitar coerção, JSON inválido ou excesso de tamanho',async t=>{
 let calls=0;const app=createHttpServer({logLevel:'silent',handle:(req,res)=>{
  calls++;res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,parsed:req.shopJson?.items?.length||0}));
 }});
 t.after(()=>app.close());await app.listen({port:0,host:'127.0.0.1'});
 const base='http://127.0.0.1:'+app.server.address().port+'/loja/api/';
 const post=(url,body,type='application/json')=>fetch(base+url,{method:'POST',headers:{'Content-Type':type},body});
 const good={items:[{id:'capa-teste',quantity:1}],cep:'01001-000'};
 const ok=await post('frete',JSON.stringify(good));assert.equal(ok.status,200);assert.deepEqual(await ok.json(),{ok:true,parsed:1});
 assert.equal((await post('frete',JSON.stringify({...good,items:[{id:'capa-teste',quantity:'1'}]}))).status,400);
 assert.equal((await post('frete','{malformado')).status,400);
 assert.equal((await post('frete',JSON.stringify(good),'text/plain')).status,415);
 assert.equal((await post('frete',JSON.stringify({...good,extra:'x'.repeat(33000)}))).status,413);
 assert.equal((await post('checkout',JSON.stringify({items:good.items,acceptedTerms:true}))).status,400);
 assert.equal(calls,1);
});

test('a chave de checkout identifica a intenção sem usar preço fornecido pelo cliente',()=>{
 const key='74cb45e2-660f-4f62-9ab1-be3e3b4ca7f9';
 const data={items:[{id:'a',quantity:1,priceCents:1},{id:'b',quantity:2}],customer:{name:'Cliente teste',email:'test@example.com',phone:'11999999999'},fulfillment:{type:'pickup'},acceptedTerms:true};
 assert.equal(checkoutRequestKey(key),key);assert.equal(checkoutRequestKey('a'), '');
 assert.equal(checkoutFingerprint(data,key),checkoutFingerprint({...data,items:[data.items[1],{...data.items[0],priceCents:999}]},key));
 assert.notEqual(checkoutFingerprint(data,key),checkoutFingerprint({...data,items:[{id:'a',quantity:2},data.items[1]]},key));
});
