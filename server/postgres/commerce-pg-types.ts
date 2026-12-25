import type {Environment,CustomerInput,CartLinePriced} from '../commerce-types.js';

export interface NewSku {
  sku:string;
  name:string;
  active:boolean;
  priceCents:number;
  installmentsMax?:number;
  stockOnHand:number;
}
export interface ReserveOrder {
  requestKey:string;
  fingerprint:string;
  items:CartLinePriced[];
  shippingCents:number;
  customer:CustomerInput;
  fulfillment:Record<string,unknown>;
  attribution?:Record<string,string>;
  acceptedTerms?:boolean;
  privacyConsent?:unknown;
  /** Trusted server-side setting; never read from an untrusted request. */
  trackingApproved?:boolean;
}
export interface Preference {
  id:string;
  url:string;
  expiresAt:string;
}
export type ProviderPaymentStatus='pending'|'approved'|'rejected'|'cancelled'|'in_process'|'authorized'|'refunded'|'charged_back';
// This is accepted only from an authenticated provider adapter, not HTTP clients.
export interface VerifiedPayment {
  environment:Environment;
  orderId:string;
  externalReference:string;
  paymentId:string;
  status:ProviderPaymentStatus;
  amountCents:number;
  currency:string;
  refundedCents?:number;
  providerUpdatedAt:string;
}
// Closure must be verified by the gateway adapter, never inferred from time alone.
export interface VerifiedClosure {
  environment:Environment;
  orderId:string;
  preferenceId:string;
  providerClosed:true;
  noSuccessfulOrPendingPayments:true;
  evidenceReference:string;
  verifiedAt:string;
}
export interface OutboxEvent {
  id:string;
  event_key:string;
  event_type:string;
  payload:Record<string,unknown>;
  attempts:number;
  lease_token:string;
}
