// @ts-check
import {randomUUID} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
/** @typedef {import('pg').Pool} Pool */
/** @typedef {import('../commerce-types.js').Environment} Environment */
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_ATTEMPTS=8;
/** @param {Pool} pool @param {string} schema @param {Environment} environment */
export function outboxRepository(pool,schema,environment){
 const name=validatedSchema(schema);if(!['test','live'].includes(environment))throw Error('Ambiente inválido.');
 /** @param {number} limit @param {number} leaseSeconds @param {string[]} eventTypes */
 async function claim(limit=10,leaseSeconds=60,eventTypes=[]){
   if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(leaseSeconds)||leaseSeconds<1||leaseSeconds>900)throw Error('Limites da fila inválidos.');
   return transaction(pool,name,async c=>{
     await c.query("UPDATE outbox SET state='dead',lease_token=NULL,leased_until=NULL,last_error_code='attempt_limit' WHERE environment=$1 AND attempts >= $2 AND (cardinality($3::text[])=0 OR event_type=ANY($3)) AND (state='pending' OR (state='leased' AND leased_until<=now()))",[environment,MAX_ATTEMPTS,eventTypes]);
     const result=await c.query(`WITH candidates AS (
       SELECT id FROM outbox WHERE environment=$1 AND attempts<$4 AND available_at<=now()
       AND (state='pending' OR (state='leased' AND leased_until<=now())) AND (cardinality($6::text[])=0 OR event_type=ANY($6))
       ORDER BY available_at,id LIMIT $2 FOR UPDATE SKIP LOCKED
       ) UPDATE outbox o SET state='leased',lease_token=$3,leased_until=now()+$5::integer*interval '1 second',attempts=attempts+1
       FROM candidates WHERE o.environment=$1 AND o.id=candidates.id
       RETURNING o.id,o.event_key,o.event_type,o.payload,o.attempts,o.lease_token`,[environment,limit,randomUUID(),MAX_ATTEMPTS,leaseSeconds,eventTypes]);
     return /** @type {import('./commerce-pg-types.js').OutboxEvent[]} */(result.rows);
   });
 }
 /** @param {string} id @param {string} token */
 async function acknowledge(id,token){
   if(!uuid.test(id)||!uuid.test(token))throw Error('Evento inválido.');
   return transaction(pool,name,async c=>{
     const r=await c.query("UPDATE outbox SET state='sent',sent_at=now(),lease_token=NULL,leased_until=NULL WHERE environment=$1 AND id=$2 AND lease_token=$3 AND state='leased' AND leased_until>now()",[environment,id,token]);return r.rowCount===1;
   });
 }
 /** @param {string} id @param {string} token @param {string} code @param {number} delaySeconds */
 async function retry(id,token,code,delaySeconds){
   if(!uuid.test(id)||!uuid.test(token)||!(/^[a-z0-9_]{1,40}$/.test(code))||!Number.isSafeInteger(delaySeconds)||delaySeconds<1||delaySeconds>86400)throw Error('Retentativa inválida.');
   return transaction(pool,name,async c=>{
     const r=await c.query("UPDATE outbox SET state=CASE WHEN attempts >= $5 THEN 'dead' ELSE 'pending' END,available_at=now()+$6::integer*interval '1 second',lease_token=NULL,leased_until=NULL,last_error_code=$4 WHERE environment=$1 AND id=$2 AND lease_token=$3 AND state='leased' AND leased_until>now()",[environment,id,token,code,MAX_ATTEMPTS,delaySeconds]);return r.rowCount===1;
   });
 }
 return {claim,acknowledge,retry};
}
