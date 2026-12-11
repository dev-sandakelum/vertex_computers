/**
 * Payment gateway mode — safe to import on both client and server.
 *
 *   inapp    (default) — the built-in in-app gateway: a PayHere-style popup
 *              rendered by this app. No external connection; card data
 *              marks the order PAID through /api/payhere/complete.
 *   payhere  — the real PayHere JS SDK + IPN flow.
 *
 * Switch with NEXT_PUBLIC_PAYMENT_MODE=payhere in .env.local.
 */

export type PaymentMode = 'inapp' | 'payhere';

export const PAYMENT_MODE: PaymentMode =
  process.env.NEXT_PUBLIC_PAYMENT_MODE === 'payhere' ? 'payhere' : 'inapp';

export const isInAppGateway = PAYMENT_MODE === 'inapp';
