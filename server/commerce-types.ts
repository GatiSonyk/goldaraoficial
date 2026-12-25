// Shared types for new commerce code. No runtime or payment-provider dependencies.
export type SKU = string;
export type Environment = 'test' | 'live';
export type OrderStatus = 'creating' | 'pending' | 'approved' | 'refunded' | 'review' | 'cancelled';
export interface CartLineRequest { id: SKU; quantity: number }
export interface CartLinePriced extends CartLineRequest {
  name: string;
  priceCents: number;
  installmentsMax?: number;
}
export interface CustomerInput { name: string; email: string; phone: string }
export interface ShippingAddressInput {
  cep: string; state: string; city: string; district: string;
  street: string; number: string; complement?: string;
}
export type FulfillmentInput = {type: 'pickup'} | {
  type: 'shipping'; serviceId: string; expectedPriceCents: number;
  expectedDays: number; address: ShippingAddressInput;
};
export interface CheckoutInput {
  items: CartLineRequest[];
  customer: CustomerInput;
  fulfillment: FulfillmentInput;
  acceptedTerms: boolean;
  termsVersion?:string;
  /** Legacy field, never sufficient for optional tracking. */
  marketingConsent?: boolean;
  privacyConsent?: {version:string;analytics:boolean;marketing:boolean;chosenAt:number};
  attribution?: Record<string, unknown>;
}
export interface QuoteInput { items: CartLineRequest[]; cep: string }
