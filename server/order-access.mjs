// @ts-check
import {createHmac,timingSafeEqual} from 'node:crypto';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TTL=48*60*60;
/** @param {unknown} value */
export const orderAccessKeyValid=value=>typeof value==='string'&&/^[0-9a-fA-F]{64}$/.test(value);
/** @param {string} orderId @param {string} origin @param {string} key @param {number} expires */
const signature=(orderId,origin,key,expires)=>createHmac('sha256',Buffer.from(key,'hex')).update('goldara-order-access:v1:'+origin+':'+orderId+':'+expires).digest('hex');
/** @param {string} id */
const name=id=>'goldara_order_'+id;
/** Only create after a successful checkout preference or authenticated idempotent retry.
 * @param {string} orderId @param {string} origin @param {string} key @param {number} [now] */
export function orderAccessCookie(orderId,origin,key,now=Date.now()){
 if(!UUID.test(orderId)||!orderAccessKeyValid(key))throw Error('Acesso ao pedido não configurado.');
 const expires=Math.floor(now/1000)+TTL;
 return name(orderId)+'='+expires+'.'+signature(orderId,origin,key,expires)+'; Path=/loja/api/order/'+orderId+'; HttpOnly; Secure; SameSite=Lax; Max-Age='+TTL;
}
/** @param {string} cookieHeader @param {string} orderId @param {string} origin @param {string} key @param {number} [now] */
export function verifyOrderAccess(cookieHeader,orderId,origin,key,now=Date.now()){
 if(!UUID.test(orderId)||!orderAccessKeyValid(key))return false;
 const prefix=name(orderId)+'=',matches=String(cookieHeader||'').split(';').map(c=>c.trim()).filter(c=>c.startsWith(prefix));
 if(matches.length!==1)return false;
 const match=matches[0].slice(prefix.length).match(/^(\d{1,12})\.([a-f0-9]{64})$/);
 if(!match)return false;
 const expiry=Number(match[1]),seconds=Math.floor(now/1000);
 if(expiry<=seconds||expiry>seconds+TTL)return false;
 return timingSafeEqual(Buffer.from(match[2],'hex'),Buffer.from(signature(orderId,origin,key,expiry),'hex'));
}
