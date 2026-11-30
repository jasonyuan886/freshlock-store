// Shared finalize logic: server-verifies an Airwallex payment intent and,
// if captured, marks the order PAID and sends the confirmation email.
// Used by BOTH the webhook (authoritative) and the client-side success path
// (fallback until the webhook is configured). Customer email delivery is
// guarded by a durably persisted, compare-and-swap claim.

import { getAirwallexPaymentIntent } from '@/lib/airwallex';
import {
  claimAirwallexCustomerConfirmation,
  completeAirwallexCustomerConfirmation,
  loadAirwallexOrderForFinalize,
  type AirwallexFinalizeOrderRecord,
} from '@/lib/airwallex-order-store';

const TO_EMAIL = process.env.CONTACT_TO_EMAIL || 'support@freshlocksealer.com';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.zoho.com';
const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
const SMTP_USER = process.env.SMTP_USER || 'support@freshlocksealer.com';
const SMTP_PASS = process.env.SMTP_PASS;

// Exact SKU mappings only: the standalone 30-pack refill is not the 30-bag
// Starter Kit. These weights affect Airwallex customer email copy, not totals.
const AIRWALLEX_ITEM_PACKING_WEIGHT_KG: Readonly<Record<string, number>> = {
  'freshlock-starter-kit': 1.25,
  'freshlock-pro': 0.75,
};

function getPackingWeightKg(sku: unknown): number | null {
  if (typeof sku !== 'string') return null;
  return AIRWALLEX_ITEM_PACKING_WEIGHT_KG[sku.trim()] ?? null;
}

function formatPackingWeight(sku: unknown, quantity: unknown): string | null {
  const unitWeight = getPackingWeightKg(sku);
  if (unitWeight === null) return null;
  const parsedQuantity = typeof quantity === 'number' ? quantity : Number.parseInt(String(quantity || '1'), 10);
  const safeQuantity = Number.isFinite(parsedQuantity) && parsedQuantity > 0
    ? Math.trunc(parsedQuantity)
    : 1;
  if (safeQuantity === 1) return `${unitWeight.toFixed(2)}kg`;
  return `${(unitWeight * safeQuantity).toFixed(2)}kg (${safeQuantity} × ${unitWeight.toFixed(2)}kg)`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function money(n: number): string {
  return `$${Number(n || 0).toFixed(2)}`;
}

function buildConfirmationEmail(record: AirwallexFinalizeOrderRecord): { html: string; text: string } {
  const rows = record.items
    .map((it) => {
      const packingWeight = formatPackingWeight(it.slug, it.quantity);
      const packingWeightHtml = packingWeight
        ? `<br><span style="font-size:12px;color:#666;">${escapeHtml(packingWeight)}</span>`
        : '';
      return `<tr><td style="padding:6px 8px;border-bottom:1px solid #eee;">${escapeHtml(it.name)} × ${it.quantity}` +
        `${packingWeightHtml}</td>` +
        `<td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right;">${money(it.price * it.quantity)}</td></tr>`;
    })
    .join('');
  const sa = record.shipping_address;
  const shipLines = [sa.address, sa.city, sa.state, sa.postal_code, sa.country].filter(Boolean).join(', ');
  const packingReminder = 'Packing reminder: Tell the customer the white round foam in the valve must stay in place.';

  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#222;">
      <h2 style="color:#0f4c3a;border-bottom:2px solid #0f4c3a;padding-bottom:8px;">Thank you for your order!</h2>
      <p>Hi ${escapeHtml(record.customer.first_name || 'there')}, your payment was received. Your order is being prepared.</p>
      <p><strong>Order:</strong> ${escapeHtml(record.order_number)}<br/>
         <strong>Date:</strong> ${escapeHtml(new Date(record.created_at).toLocaleString('en-US'))}</p>
      <table style="width:100%;border-collapse:collapse;margin:12px 0;">
        ${rows}
        <tr><td style="padding:6px 8px;">Subtotal</td><td style="padding:6px 8px;text-align:right;">${money(record.subtotal)}</td></tr>
        <tr><td style="padding:6px 8px;">Shipping</td><td style="padding:6px 8px;text-align:right;">${record.shipping === 0 ? 'FREE' : money(record.shipping)}</td></tr>
        ${record.discount ? `<tr><td style="padding:6px 8px;">Discount${record.coupon_code ? ` (${escapeHtml(record.coupon_code)})` : ''}</td><td style="padding:6px 8px;text-align:right;">-${money(record.discount)}</td></tr>` : ''}
        <tr><td style="padding:8px;font-weight:bold;border-top:2px solid #0f4c3a;">Total</td><td style="padding:8px;font-weight:bold;text-align:right;border-top:2px solid #0f4c3a;">${money(record.total)}</td></tr>
      </table>
      <p style="font-size:13px;color:#666;">${packingReminder}<br><span lang="zh-CN">阀门白海绵垫勿丢</span></p>
      ${shipLines ? `<p><strong>Shipping to:</strong><br/>${escapeHtml(shipLines)}</p>` : ''}
      <p style="color:#888;font-size:12px;">Questions? Just reply to this email — we read every message.<br/>FreshLock · support@freshlocksealer.com</p>
    </div>`;

  const text = [
    'Thank you for your FreshLock order!',
    '',
    `Order: ${record.order_number}`,
    `Date: ${record.created_at}`,
    '',
    ...record.items.map((it) => {
      const packingWeight = formatPackingWeight(it.slug, it.quantity);
      const packingWeightText = packingWeight ? `: ${packingWeight}` : '';
      return `${it.name} × ${it.quantity}${packingWeightText} - ${money(it.price * it.quantity)}`;
    }),
    `Subtotal: ${money(record.subtotal)}`,
    `Shipping: ${record.shipping === 0 ? 'FREE' : money(record.shipping)}`,
    ...(record.discount ? [`Discount: -${money(record.discount)}`] : []),
    `Total: ${money(record.total)}`,
    '',
    packingReminder,
    '阀门白海绵垫勿丢',
    shipLines ? `Shipping to: ${shipLines}` : '',
    '',
    'Questions? Reply to this email.',
  ].join('\n');

  return { html, text };
}

export type FinalizeResult = {
  paid: boolean;
  orderNumber?: string;
  orderId?: string;
  customerEmail?: string;
  confirmationEmailStatus?: 'sent' | 'failed' | 'skipped';
  totalCents?: number;
};

function finalizeResult(
  intentId: string,
  orderNumber: string,
  record: AirwallexFinalizeOrderRecord,
  confirmationEmailStatus: 'sent' | 'failed' | 'skipped',
): FinalizeResult {
  return {
    paid: true,
    orderNumber,
    orderId: intentId,
    customerEmail: record.customer.email,
    confirmationEmailStatus,
    totalCents: Math.round(record.total * 100),
  };
}

export async function finalizeAirwallexOrder(intentId: string): Promise<FinalizeResult> {
  // 1. Authoritative check with Airwallex (never trust client/webhook alone)
  const intent = await getAirwallexPaymentIntent(intentId);
  if (intent.status !== 'SUCCEEDED') {
    return { paid: false, orderId: intent.id };
  }

  const orderNumber = intent.merchantOrderId || '';
  if (!orderNumber) {
    console.error('finalizeAirwallexOrder: intent missing merchant_order_id', intent.id);
    return { paid: true, orderId: intent.id };
  }

  // 2. Load order record; if missing, alert ops (funds captured but no record)
  let record: AirwallexFinalizeOrderRecord | null = null;
  try {
    record = await loadAirwallexOrderForFinalize(orderNumber);
  } catch (err) {
    console.error('finalizeAirwallexOrder: load record failed', err);
  }
  if (!record) {
    console.error('finalizeAirwallexOrder: order record not found for', orderNumber);
    try {
      const { sendEmail } = await import('@/lib/smtp');
      if (SMTP_PASS) {
        await sendEmail({
          host: SMTP_HOST,
          port: SMTP_PORT,
          user: SMTP_USER,
          pass: SMTP_PASS,
          from: `FreshLock Website <${SMTP_USER}>`,
          to: TO_EMAIL,
          subject: `[ALERT] Airwallex payment captured but order record missing: ${orderNumber}`,
          html: `<p>Intent ${escapeHtml(intent.id)} succeeded for ${escapeHtml(orderNumber)} but no order file exists. Investigate in Airwallex dashboard.</p>`,
          text: `Intent ${intent.id} succeeded for ${orderNumber} but no order file exists.`,
        });
      }
    } catch (e) {
      console.error('finalizeAirwallexOrder: alert email failed', e);
    }
    return { paid: true, orderNumber, orderId: intent.id };
  }

  const initialRecord = record;

  // 3. Terminal and in-progress states return without any new side effects.
  if (initialRecord.status === 'PAID' && initialRecord.confirmation_email_status === 'sent') {
    return finalizeResult(intent.id, orderNumber, initialRecord, 'sent');
  }
  if (initialRecord.status === 'PAID' && initialRecord.confirmation_email_status === 'sending') {
    return finalizeResult(intent.id, orderNumber, initialRecord, 'skipped');
  }

  // 4. Persist PAID + sending before SMTP. The conditional SHA write gives
  // webhook/success-page entrants one winner across serverless instances.
  // Only an explicit failed state is eligible for automatic retry. Pending,
  // skipped and legacy missing states are ambiguous for historical orders and
  // require mailbox reconciliation. A failed claim never reaches the email call.
  let claim: Awaited<ReturnType<typeof claimAirwallexCustomerConfirmation>>;
  try {
    claim = await claimAirwallexCustomerConfirmation(orderNumber);
  } catch (err) {
    console.error('finalizeAirwallexOrder: confirmation claim save failed', err);
    return finalizeResult(intent.id, orderNumber, initialRecord, 'failed');
  }

  if (claim.kind === 'already_sent') {
    return finalizeResult(intent.id, orderNumber, claim.record, 'sent');
  }
  if (claim.kind === 'in_progress') {
    return finalizeResult(intent.id, orderNumber, claim.record, 'skipped');
  }
  if (claim.kind === 'not_eligible') {
    return finalizeResult(intent.id, orderNumber, claim.record, 'skipped');
  }
  if (claim.kind === 'conflict') {
    return finalizeResult(intent.id, orderNumber, initialRecord, 'skipped');
  }
  if (claim.kind === 'not_found') {
    return { paid: true, orderNumber, orderId: intent.id };
  }

  const paidRecord = claim.record;

  // 5. Customer confirmation. Completion is persisted even when SMTP fails;
  // an explicitly failed state can be retried by a later finalize request.
  let confirmationEmailStatus: 'sent' | 'failed';
  try {
    const { sendEmail } = await import('@/lib/smtp');
    if (!SMTP_PASS) throw new Error('SMTP_PASS missing');
    const { html, text } = buildConfirmationEmail(paidRecord);
    await sendEmail({
      host: SMTP_HOST,
      port: SMTP_PORT,
      user: SMTP_USER,
      pass: SMTP_PASS,
      from: `FreshLock <${SMTP_USER}>`,
      to: paidRecord.customer.email,
      subject: `Your FreshLock order confirmation (#${paidRecord.order_number})`,
      html,
      text,
      replyTo: SMTP_USER,
    });
    confirmationEmailStatus = 'sent';
  } catch (err) {
    console.error('finalizeAirwallexOrder: confirmation email failed', err);
    confirmationEmailStatus = 'failed';
  }

  // 管理员收款通知（2026-11-24 Michael 案例后补：每笔付款即时通知袁总）
  // Retries for an already-PAID customer email do not duplicate this notice.
  if (claim.freshlyPaid) {
    try {
      const { sendEmail: notifyAdmin } = await import('@/lib/smtp');
      await notifyAdmin({
        host: SMTP_HOST, port: SMTP_PORT, user: SMTP_USER, pass: SMTP_PASS!,
        from: `FreshLock Website <${SMTP_USER}>`,
        to: TO_EMAIL,
        subject: `💰 订单已付款: ${paidRecord.order_number} | ${money(paidRecord.total)} ${paidRecord.currency}`,
        html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#222;">
          <h2 style="color:#0f4c3a;border-bottom:2px solid #0f4c3a;padding-bottom:6px;">💰 收款通知</h2>
          <p><strong>单号:</strong> ${escapeHtml(paidRecord.order_number)}<br/>
          <strong>金额:</strong> ${money(paidRecord.total)} ${paidRecord.currency}<br/>
          <strong>渠道:</strong> Airwallex（卡 / Google Pay）<br/>
          <strong>客户:</strong> ${escapeHtml(paidRecord.customer.email)}</p>
          <p><a href="https://www.freshlocksealer.com/admin/orders/airwallex-${escapeHtml(paidRecord.order_number)}">后台查看订单详情 →</a></p>
        </div>`,
      });
    } catch (e) {
      console.error('finalizeAirwallexOrder: admin notify failed', e);
    }
  }

  try {
    await completeAirwallexCustomerConfirmation(claim, confirmationEmailStatus);
  } catch (err) {
    // The durable claim remains `sending`, so webhook/status polling cannot
    // resend after an SMTP success followed by a completion-save failure.
    // Reconcile the mailbox before manually changing that claim to sent/failed.
    console.error('finalizeAirwallexOrder: confirmation completion save failed', err);
  }

  // 6. GA4 server-side purchase (best effort), only for the fresh PENDING->PAID
  // claimant. Email retries, conflicts, sent records and success-page reentry
  // do not emit another purchase. Payload matches the existing GA4 helper.
  if (claim.freshlyPaid) {
    try {
      const { sendServerPurchaseEvent } = await import('@/lib/ga4-server');
      await sendServerPurchaseEvent({
        orderId: paidRecord.order_number,
        value: paidRecord.total,
        currency: paidRecord.currency,
        items: paidRecord.items.map((it) => ({
          item_id: it.slug || '',
          item_name: it.name || 'Product',
          price: it.price,
          quantity: it.quantity,
          item_category: 'sealer',
        })),
        cookieHeader: null,
      });
    } catch {
      // GA4 is non-critical
    }
  }

  return finalizeResult(intent.id, orderNumber, paidRecord, confirmationEmailStatus);
}
