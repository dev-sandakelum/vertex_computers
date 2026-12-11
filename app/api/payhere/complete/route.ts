/**
 * POST /api/payhere/complete
 *
 * In-app gateway equivalent of PayHere's IPN. Called by the in-app payment
 * popup after the shopper submits card details. Marks the PENDING
 * order PAID through exactly the same store/log path the real notify_url
 * handler uses, so the receipt, dashboard and admin views behave identically.
 *
 * Guards:
 *   - Only active when the gateway mode is "inapp" (NEXT_PUBLIC_PAYMENT_MODE).
 *   - The order must exist and still be PENDING.
 *   - The caller must own the order (same session email / userId).
 *   - Only a masked card snapshot is accepted: holder name, brand, last 4.
 *
 * Body: { orderId, outcome: 'success' | 'declined', cardHolder?, cardLast4?, cardBrand? }
 */

import { NextRequest, NextResponse } from 'next/server';
import { getOrder, updateOrderStatus } from '@/lib/orderStore';
import { getSession } from '@/lib/session';
import { buildCardInfo } from '@/lib/payhere/card';
import { isInAppGateway } from '@/lib/payment/mode';
import { log } from '@/lib/logger';

export async function POST(req: NextRequest) {
  if (!isInAppGateway) {
    return NextResponse.json({ error: 'In-app gateway is disabled.' }, { status: 404 });
  }

  let body: { orderId?: string; outcome?: string; cardHolder?: string; cardLast4?: string; cardBrand?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: 'Invalid request.' }, { status: 400 }); }

  const orderId = String(body.orderId ?? '').trim();
  if (!orderId) return NextResponse.json({ error: 'orderId is required.' }, { status: 400 });

  try {
    const order = await getOrder(orderId);
    if (!order) return NextResponse.json({ error: 'Order not found.' }, { status: 404 });

    // Ownership: the order was created for this session (or this email).
    const session = await getSession();
    const who = (session.email ?? '').toLowerCase();
    const owns = who && (order.userId.toLowerCase() === who || order.email.toLowerCase() === who);
    if (!owns) return NextResponse.json({ error: 'This order does not belong to you.' }, { status: 403 });

    if (order.status === 'PAID') {
      return NextResponse.json({ ok: true, status: 'PAID', paymentId: order.payherePaymentId });
    }
    if (order.status !== 'PENDING') {
      return NextResponse.json({ error: `Order is ${order.status}.` }, { status: 409 });
    }

    const outcome = body.outcome === 'declined' ? 'declined' : 'success';
    const brand   = String(body.cardBrand ?? 'VISA').toUpperCase().slice(0, 24);
    const last4   = String(body.cardLast4 ?? '').replace(/\D/g, '').slice(-4);
    const holder  = String(body.cardHolder ?? '').trim().slice(0, 80);

    if (outcome === 'declined') {
      await updateOrderStatus(orderId, 'FAILED', undefined, brand);
      await log({ level: 'error', category: 'payment', message: `Order ${orderId} → FAILED (in-app gateway: declined)`, meta: { orderId, source: 'inapp' } });
      return NextResponse.json({ ok: true, status: 'FAILED' });
    }

    // Payment id in PayHere's numeric style so receipts/admin look the same.
    const paymentId = String(320000000000 + Math.floor(Math.random() * 1e9));
    const cardInfo  = buildCardInfo(brand, holder, last4);

    await updateOrderStatus(orderId, 'PAID', paymentId, brand, cardInfo);
    await log({
      level: 'success',
      category: 'payment',
      message: `Order ${orderId} → PAID (in-app gateway)`,
      meta: { orderId, paymentId, method: brand, status: 'PAID', source: 'inapp' },
    });

    return NextResponse.json({ ok: true, status: 'PAID', paymentId });
  } catch (err) {
    console.error('[payhere/complete]', err);
    return NextResponse.json({ error: 'Could not complete the payment.' }, { status: 500 });
  }
}
