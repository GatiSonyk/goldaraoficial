import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateCart,total,approveStatus} from './checkout.mjs';
const p={id:'iphone',name:'iPhone (teste)',priceCents:777,stock:2,active:true,condition:'Novo',color:'Prata',warranty:'Teste'};
test('preço derivado do servidor',()=>{const items=validateCart([{id:'iphone',quantity:2,priceCents:1}],[p],()=>2);assert.equal(total(items),1554)});
test('rejeita quantidade inválida, SKU desconhecido, repetido e estoque insuficiente',()=>{for(const input of [[{id:'iphone',quantity:0}],[{id:'iphone',quantity:1.5}],[{id:'outro',quantity:1}],[{id:'iphone',quantity:1},{id:'iphone',quantity:1}],[{id:'iphone',quantity:3}]])assert.throws(()=>validateCart(input,[p],()=>2))});
test('rejeita catálogo não ativado',()=>assert.throws(()=>validateCart([{id:'iphone',quantity:1}],[{...p,active:false}],()=>2)));
test('aprovação exige referência, valor e moeda',()=>{const order={id:'a',totalCents:777};const pay={external_reference:'a',currency_id:'BRL',transaction_amount:7.77,status:'approved'};assert.equal(approveStatus(pay,order),'approved');assert.equal(approveStatus({...pay,transaction_amount:1},order),null);assert.equal(approveStatus({...pay,external_reference:'b'},order),null);assert.equal(approveStatus({...pay,status:'pending'},order),'pending')});
