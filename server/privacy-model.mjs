// @ts-check
// Privacy choices are independent from contract acceptance. No identifier or PII
// is necessary to store a preference. Expiry is a project policy, not a statutory period.
export const PRIVACY_VERSION='2026-12-23.v2';
export const TERMS_VERSION='2026-12-23';
export const CONSENT_TTL=180*24*60*60*1000;
/** @typedef {{version:string,analytics:boolean,marketing:boolean,chosenAt:number}} Consent */
/** @param {unknown} value @param {number} [now] @returns {Consent|null} */
export function validConsent(value,now=Date.now()){
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const v=/** @type {Record<string,unknown>} */(value);
 if(v.version!==PRIVACY_VERSION||typeof v.analytics!=='boolean'||typeof v.marketing!=='boolean'||typeof v.chosenAt!=='number'||!Number.isSafeInteger(v.chosenAt)||v.chosenAt>now+300000||now-v.chosenAt>=CONSENT_TTL)return null;
 return {version:PRIVACY_VERSION,analytics:v.analytics,marketing:v.marketing,chosenAt:v.chosenAt};
}
/** @param {boolean} analytics @param {boolean} marketing @param {number} [now] @returns {Consent} */
export const newConsent=(analytics,marketing,now=Date.now())=>({version:PRIVACY_VERSION,analytics:analytics===true,marketing:marketing===true,chosenAt:now});
const allowed={
 utm_source:new Set(['igshopping','instagram','facebook','meta','google','bing','whatsapp','email']),
 utm_medium:new Set(['social','direct','paid_social','cpc','organic','email','referral']),
 utm_content:new Set(['product_tag','link_in_bio','eu_quero','product_ad'])
};
/** Retain recognized channel categories; arbitrary strings, URLs, click IDs, email and campaign names
 * are not included. The generated Goldara product campaign may be retained only for a SKU actually
 * in this order. @param {unknown} value @param {string[]} [skus] @returns {Record<string,string>} */
export function minimizeAttribution(value,skus=[]){
 if(!value||typeof value!=='object'||Array.isArray(value))return {};
 const v=/** @type {Record<string,unknown>} */(value),out=/** @type {Record<string,string>} */({});
 for(const [field,choices] of Object.entries(allowed)){const val=v[field];if(typeof val==='string'&&choices.has(val.toLowerCase()))out[field]=val.toLowerCase();}
 if(!out.utm_source)return {};
 if(typeof v.utm_campaign==='string'&&skus.some(id=>/^[a-z0-9-]{1,80}$/.test(id)&&v.utm_campaign==='goldara_'+id.slice(0,64)))out.utm_campaign=v.utm_campaign;
 return out;
}
/** @param {{acceptedTerms?:boolean,privacyConsent?:unknown,trackingApproved?:boolean,attribution?:unknown,skus?:string[]}} input @param {number} [now] */
export function orderPrivacy(input,now=Date.now()){
 const consent=validConsent(input.privacyConsent,now);
 const context={
   privacyVersion:PRIVACY_VERSION,
   contract:input.acceptedTerms===true?{termsVersion:TERMS_VERSION,acceptedAt:new Date(now).toISOString()}:null,
   optionalConsent:consent,
   trackingApproved:input.trackingApproved===true
 };
 const attribution=input.trackingApproved===true&&consent?.analytics?minimizeAttribution(input.attribution,input.skus):{};
 return {context,attribution};
}
