import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {buildShippingRequest,fixtureShippingQuotes,normalizeShippingQuotes,publicShippingQuote,verifyShippingWebhook,melhorEnvioGateway} from './melhor-envio.mjs';
import {demoLabelHtml} from './logistics-label.mjs';
const product={id:'capa',priceCents:2000,shipping:{enabled:true,weight:0.1,width:10,height:3,length:15}};
const input={items:[{id:'capa',quantity:2,priceCents:2000}],products:[product],shipping:{enabled:true,fromPostalCode:'95670150',dispatchDays:1,serviceIds:[1,2]},destination:'00000000'};
test('Melhor Envio: cotação usa apenas dados canônicos, peso, seguro e serviços configurados',()=>{
 const request=buildShippingRequest(input);
 assert.equal(request.payload.products[0].insurance_value,20);assert.equal(request.payload.products[0].quantity,2);
 const quotes=fixtureShippingQuotes(request);assert.equal(quotes.length,2);assert.equal(quotes[0].priceCents,1534);assert.equal(quotes[0].days,5);assert.equal(quotes[0].packages[0].insuranceCents,4000);
 assert.equal(quotes[1].days,3);assert.equal(publicShippingQuote(quotes[0]).packages,undefined);
 assert.throws(()=>buildShippingRequest({...input,items:[{id:'capa',quantity:2,priceCents:1}]}),/alterado/);
 assert.throws(()=>buildShippingRequest({...input,shipping:{...input.shipping,serviceIds:[]}}),/Configure/);
});
test('cotação normalizada rejeita serviço não permitido, seguro insuficiente, volume parcial e erro',()=>{
 const req=buildShippingRequest(input),row={id:1,name:'PAC',company:{name:'Teste'},custom_price:'12.34',custom_delivery_time:4,packages:[{format:'box',dimensions:{height:6,width:10,length:15},weight:'0.2',insurance_value:'40.00',products:[{id:'capa',quantity:2}]}]};
 assert.equal(normalizeShippingQuotes([row],req).length,1);
 for(const bad of [{...row,id:3},{...row,error:'indisponível'},{...row,packages:[{...row.packages[0],insurance_value:'20.00'}]},{...row,packages:[{...row.packages[0],products:[{id:'capa',quantity:1}]}]},{...row,custom_price:'12.345'}])assert.deepEqual(normalizeShippingQuotes([bad],req),[]);
});
test('webhook HMAC base64 verifica bytes brutos, minimiza payload e deduplica',()=>{
 const id=randomUUID(),secret='secret-fixture-only',raw=Buffer.from(JSON.stringify({event:'order.posted',data:{id,status:'posted',tracking:'TESTE123',recipient:{name:'fixture'}}}));
 const signature=createHmac('sha256',secret).update(raw).digest('base64');
 const event=verifyShippingWebhook(raw,signature,secret);
 assert.equal(event.providerId,id);assert.equal(event.tracking,undefined);assert.equal(verifyShippingWebhook(raw,signature,secret).eventKey,event.eventKey);
 assert.equal(verifyShippingWebhook(Buffer.concat([raw,Buffer.from(' ')]),signature,secret),null);
 assert.equal(verifyShippingWebhook(raw,'invalid',secret),null);
});
test('contratos sandbox: cotação, carrinho, compra, geração, impressão privada e tracking; live não compra',async()=>{
 const paths=[],id=randomUUID();
 const fetchImpl=async(url,options)=>{paths.push({path:new URL(url).pathname,body:JSON.parse(options.body),host:new URL(url).hostname});assert.equal(options.headers.Authorization,'Bearer FAKE-TEST');assert.equal(options.redirect,'error');if(url.endsWith('/tracking'))return Response.json({[id]:{id,status:'posted',tracking:'TESTE123',recipient:'fixture'}});if(url.endsWith('/calculate'))return Response.json([]);return Response.json({id});};
 const cfg={accessToken:'FAKE-TEST',userAgent:'Goldara Sandbox (teste@example.com)',fetchImpl},gate=melhorEnvioGateway({...cfg,environment:'test'});
 await gate.quote(buildShippingRequest(input));await gate.sandboxCreateCart({fixture:true});await gate.sandboxBuy(id);await gate.sandboxGenerate(id);await gate.sandboxPrint(id);const track=await gate.tracking(id);
 assert.equal(track.status,'posted');assert.equal(track.recipient,undefined);
 assert.deepEqual(paths.map(p=>p.path),['/api/v2/me/shipment/calculate','/api/v2/me/cart','/api/v2/me/shipment/checkout','/api/v2/me/shipment/generate','/api/v2/me/shipment/print','/api/v2/me/shipment/tracking']);
 assert.equal(paths[4].body.mode,undefined);assert.ok(paths.every(p=>p.host==='sandbox.melhorenvio.com.br'));
 const live=melhorEnvioGateway({...cfg,environment:'live'});await assert.rejects(live.sandboxBuy(id),/não habilitada/);assert.equal(paths.length,6);
});
test('etiqueta de demonstração é claramente inválida para postagem e escapa conteúdo',()=>{
 const html=demoLabelHtml({orderId:randomUUID(),trackingCode:'DEMO-123',service:'<script>',packages:[{width:10,height:3,length:15,weight:0.1}]});
 assert.match(html,/SEM VALOR POSTAL/);assert.match(html,/&lt;script&gt;/);assert.ok(!html.includes('<script>'));
});
