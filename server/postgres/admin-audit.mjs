// @ts-check
import {randomUUID} from 'node:crypto';
import {transaction,validatedSchema} from './connection.mjs';
/** @typedef {import('pg').Pool} Pool */
/** @typedef {import('pg').PoolClient} Client */
/** @typedef {import('../commerce-types.js').Environment} Environment */
/** @typedef {'login'|'logout'|'product_create'|'product_update'|'settings_update'|'integration_update'|'upload'|'order_view'|'fulfillment_update'|'simulation_payment'|'simulation_logistics'} AuditAction */
const actions=new Set(['login','logout','product_create','product_update','settings_update','integration_update','upload','order_view','fulfillment_update','simulation_payment','simulation_logistics']);
/** @param {Client} c @param {Environment} environment @param {string} actor @param {AuditAction} action @param {string} [objectId] */
export async function auditEvent(c,environment,actor,action,objectId=''){
 if(!['test','live'].includes(environment)||typeof actor!=='string'||!actor.trim()||actor.length>120||!actions.has(action)||typeof objectId!=='string'||!/^[a-zA-Z0-9._-]{0,120}$/.test(objectId))throw Error('Evento administrativo inválido.');
 // Only IDs/action/known actor. No tokens, IPs, request payloads or credentials.
 await c.query('INSERT INTO shop_admin_audit(environment,id,actor,action,object_id) VALUES($1,$2,$3,$4,$5)',[environment,randomUUID(),actor,action,objectId]);
}
/** @param {Pool} pool @param {string} schema @param {Environment} environment */
export function auditRepository(pool,schema,environment){
 const name=validatedSchema(schema);
 /** @param {{username:string}} session @param {AuditAction} action @param {string} [objectId] */
 return (session,action,objectId='')=>transaction(pool,name,c=>auditEvent(c,environment,session.username,action,objectId));
}
