// @ts-check
import {createHash} from 'node:crypto';
/** @typedef {import('./commerce-types.js').CheckoutInput} CheckoutInput */
/** @param {unknown} value */
export function checkoutRequestKey(value){
  if(typeof value!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)))return '';
  return value.toLowerCase();
}
/**
 * A private fingerprint of the submitted purchase intent, not of client prices.
 * It never gets exposed by the API; the server still recalculates prices.
 * @param {CheckoutInput} input
 * @param {string} key
 */
export function checkoutFingerprint(input,key){
  const f=input.fulfillment;
  const delivery=f.type==='shipping'?{
    type:f.type,serviceId:f.serviceId,expectedPriceCents:f.expectedPriceCents,expectedDays:f.expectedDays,
    address:[f.address.cep,f.address.state,f.address.city,f.address.district,f.address.street,f.address.number,f.address.complement||'']
  }:{type:f.type};
  const normalized={
    key,items:input.items.map(x=>({id:x.id,quantity:x.quantity})).sort((a,b)=>a.id.localeCompare(b.id)),
    customer:[input.customer.name,input.customer.email,input.customer.phone],
    delivery
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}
