// @ts-check
/** @typedef {import('fastify').FastifySchema} FastifySchema */
const sku = {type:'string',pattern:'^[a-z0-9-]{1,80}$'};
const text = (/** @type {number} */ maxLength) => ({type:'string',minLength:1,maxLength});
const items = {type:'array',minItems:1,maxItems:20,items:{
  type:'object', required:['id','quantity'], properties:{
    id:sku, quantity:{type:'integer',minimum:1,maximum:10}
  }
  // Other fields from old clients are tolerated, but never used to price a cart.
}};
const cep = {type:'string',pattern:'^\\d{5}-?\\d{3}$'};

/** @type {FastifySchema} */
export const quoteSchema = {body:{
  type:'object',required:['items','cep'],properties:{items,cep}
}};
/** @type {FastifySchema} */
export const checkoutSchema = {body:{
  type:'object',required:['items','acceptedTerms','customer','fulfillment'],properties:{
    items,acceptedTerms:{type:'boolean'},termsVersion:text(40),marketingConsent:{type:'boolean'},
    privacyConsent:{type:'object',required:['version','analytics','marketing','chosenAt'],additionalProperties:false,properties:{version:text(40),analytics:{type:'boolean'},marketing:{type:'boolean'},chosenAt:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER}}},
    checkoutRequestId:{type:'string',pattern:'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'},
    attribution:{type:'object',maxProperties:16},
    customer:{type:'object',required:['name','email','phone'],properties:{
      name:text(120),email:text(160),phone:text(40)
    }},
    fulfillment:{oneOf:[
      {type:'object',required:['type'],properties:{type:{const:'pickup'}}},
      {type:'object',required:['type','serviceId','expectedPriceCents','expectedDays','address'],properties:{
        type:{const:'shipping'},serviceId:{type:'string',pattern:'^\\d{1,20}$'},
        expectedPriceCents:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},
        expectedDays:{type:'integer',minimum:0,maximum:365},
        address:{type:'object',required:['cep','state','city','district','street','number'],properties:{
          cep,state:{type:'string',pattern:'^[A-Za-z]{2}$'},city:text(100),district:text(100),
          street:text(160),number:text(20),complement:{type:'string',maxLength:100}
        }}
      }}
    ]}
  }
}};
