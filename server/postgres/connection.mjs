// @ts-check
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

/** @typedef {import('pg').Pool} Pool */
/** @typedef {import('pg').PoolClient} Client */
/** @param {string} schema */
export function validatedSchema(schema){
 if(!/^(goldara_shop|goldara_test_[a-f0-9]{16})$/.test(schema)) throw Error('Schema exclusivo da loja obrigatório.');
 return schema;
}
/** @template T @param {Pool} pool @param {string} schema @param {(client:Client)=>Promise<T>} work */
export async function transaction(pool,schema,work){
 const name=validatedSchema(schema);
 const client=await pool.connect();
 let broken=false;
 try{
   await client.query('BEGIN');
   await client.query("SET LOCAL lock_timeout = '5s'");
   await client.query("SET LOCAL statement_timeout = '15s'");
   await client.query('SET LOCAL search_path TO "'+name+'", pg_catalog');
   const result=await work(client);
   await client.query('COMMIT');
   return result;
 }catch(error){
   try{await client.query('ROLLBACK')}catch{broken=true}
   throw error;
 }finally{client.release(broken)}
}
/** @param {Pool} pool @param {string} schema */
export async function migrateCommerce(pool,schema){
 const name=validatedSchema(schema);
 const sql=await readFile(new URL('./001-commerce.sql',import.meta.url),'utf8');
 const checksum=createHash('sha256').update(sql).digest('hex');
 return transaction(pool,name,async client=>{
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[name]);
   await client.query('CREATE SCHEMA IF NOT EXISTS "'+name+'"');
   await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
   const found=await client.query('SELECT checksum FROM schema_migrations WHERE version=1');
   if(found.rowCount){
     if(found.rows[0].checksum!==checksum)throw Error('Migração existente diverge. Não modificar o histórico.');
     return {schema:name,version:1,applied:false};
   }
   await client.query(sql);
   await client.query('INSERT INTO schema_migrations(version,checksum) VALUES (1,$1)',[checksum]);
   return {schema:name,version:1,applied:true};
 });
}
