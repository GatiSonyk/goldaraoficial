import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {buildMetaSnapshot} from './meta-feed.mjs';
const origin='https://goldaraoficial.com.br';
const p={id:'capa-a',category:'capas',name:'Capa',brand:'Marca',description:'Descrição, "aspas"',compatibility:'iPhone',condition:'Novo',warranty:'Garantia',metaCondition:'new',priceCents:9900,compareAtCents:12900,stock:3,stockAvailable:0,active:true,model:'iPhone',color:'Azul',groupId:'familia',image:'/loja/media/a.png',images:['/loja/media/a.png','/loja/media/b.jpg','https://images.example.com/a.png']};
test('snapshot exporta dados comerciais da variante, estoque disponível e promoções sem dados privados',()=>{
 const r=buildMetaSnapshot([{...p,secret:'segredo',customer:{name:'Pessoa privada'}},{...p,id:'capa-b',stockAvailable:2,color:'Preto'},{...p,id:'draft',active:false}],x=>x.stockAvailable,origin,true);
 assert.equal(r.summary.ready,true);assert.equal(r.summary.eligible,2);assert.equal(r.summary.drafts,1);assert.equal(r.summary.inStock,1);assert.equal(r.summary.outOfStock,1);
 assert.equal(r.rows[0].availability,'out of stock');assert.equal(r.rows[1].availability,'in stock');assert.equal(r.rows[0].price,'129.00 BRL');assert.equal(r.rows[0].sale_price,'99.00 BRL');
 assert.equal(r.rows[0].item_group_id,r.rows[1].item_group_id);assert.notEqual(r.rows[0].link,r.rows[1].link);
 assert.equal(r.rows[0].additional_image_link,origin+'/loja/media/b.jpg|https://images.example.com/a.png');
 assert.match(r.content,/"Descrição, ""aspas"""/);assert.doesNotMatch(r.content,/segredo|Pessoa privada|draft/);
 assert.equal(r.summary.sha256,createHash('sha256').update(r.content).digest('hex'));
});
test('publicação falha fechada em catálogo vazio, duplicado ou cadastro ativo pendente',()=>{
 const empty=buildMetaSnapshot([],()=>0,origin,true);assert.equal(empty.summary.ready,false);
 const missing=buildMetaSnapshot([p,{...p,id:'missing',metaCondition:''},{...p,id:'bad-stock',stockAvailable:4},{...p,id:'unknown-stock',stockAvailable:undefined},{...p,id:'formula',description:'=1+1'}],x=>x.stockAvailable,origin,true);
 assert.equal(missing.summary.pending,4);assert.equal(missing.summary.eligible,1);assert.equal(missing.summary.ready,false);
 const dup=buildMetaSnapshot([p,p],x=>x.stockAvailable,origin,true);assert.equal(dup.summary.eligible,0);assert.equal(dup.summary.pending,2);
 assert.throws(()=>buildMetaSnapshot([p],()=>0,'http://goldaraoficial.com.br',true),/HTTPS/);
});
test('fotos locais ausentes bloqueiam imagem principal, extras ausentes não são exportadas',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'goldara-meta-'));
 try{
  assert.equal(buildMetaSnapshot([p],()=>0,origin,true,{mediaDir:dir}).summary.pending,1);
  await writeFile(join(dir,'a.png'),'test');
  const result=buildMetaSnapshot([p],()=>0,origin,true,{mediaDir:dir});
  assert.equal(result.summary.ready,true);assert.equal(result.rows[0].additional_image_link,'https://images.example.com/a.png');
 }finally{await rm(dir,{recursive:true,force:true})}
});
