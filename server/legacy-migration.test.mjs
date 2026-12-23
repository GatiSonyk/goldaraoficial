import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {legacyPreflight} from './postgres/legacy-preflight.mjs';
test('pré-verificação do legado é somente leitura, sinaliza pedidos e não divulga dados',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'goldara-preflight-'));t.after(()=>rm(dir,{recursive:true,force:true}));const cat=join(dir,'catalog.json'),dbpath=join(dir,'orders.sqlite');
 await writeFile(cat,JSON.stringify({products:[{id:'capa',active:true,priceCents:1000,stock:3}]}));
 const empty=legacyPreflight(cat,dbpath);assert.equal(empty.safeToSeedEmptyInventory,false);assert.equal(empty.orders.present,false);
 let db=new DatabaseSync(dbpath);db.exec('CREATE TABLE orders (id TEXT,status TEXT,items TEXT,environment TEXT,customer TEXT)');db.close();
 assert.equal(legacyPreflight(cat,dbpath).safeToSeedEmptyInventory,true);
 db=new DatabaseSync(dbpath);db.prepare('INSERT INTO orders VALUES (?,?,?,?,?)').run('demo','pending',JSON.stringify([{id:'capa',quantity:1}]),'test','PII-ficticia-nao-divulgar');db.close();
 const before=await readFile(dbpath);const result=legacyPreflight(cat,dbpath);assert.equal(result.safeToSeedEmptyInventory,false);assert.equal(result.orders.total,1);assert.ok(result.blockers.includes('EXISTING_ORDERS_REQUIRE_RECONCILIATION'));assert.ok(!JSON.stringify(result).includes('PII-ficticia'));assert.deepEqual(await readFile(dbpath),before);
});
