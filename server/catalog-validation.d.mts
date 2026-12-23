export type Product = Record<string, unknown> & {
 id:string;name:string;model:string;color:string;stock:number;priceCents:number|null;installmentsMax:number|null;active:boolean;
 images:string[];image:string;category:string;brand:string;updatedAt:string;
};
export type Fulfillment = Record<string, unknown>;
export function normalizeProduct(input:unknown,current:Product|null|undefined,options:{mediaDir:string;reserved?:number}):Product;
export function validateVariants(p:Product,list:Product[]):void;
export function normalizeFulfillment(input:unknown,current:Fulfillment):Fulfillment;
export function localMediaName(path:unknown):string|undefined;
export function productMedia(p:unknown):Set<string>;
