import { NextResponse } from 'next/server';
import { sendEmail } from '@/lib/smtp';
import { ImapFlow } from 'imapflow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const IMAP_HOST = process.env.IMAP_HOST || 'imap.zoho.com';
const IMAP_USER = process.env.IMAP_USER || process.env.SMTP_USER || 'support@freshlocksealer.com';
const IMAP_PASS = process.env.IMAP_PASS || process.env.SMTP_PASS;
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.zoho.com';
const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
const SMTP_USER = process.env.SMTP_USER || 'support@freshlocksealer.com';
const SMTP_PASS = process.env.SMTP_PASS;
const FROM_HEADER = process.env.WINBACK_FROM || 'FreshLock Support <support@freshlocksealer.com>';
const LOCK_DAYS = 4;
const HOUR = 3600e3;

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function GET(request: Request) {
  const enabled = process.env.WINBACK_ENABLED === '1';
  const secret = process.env.WINBACK_CRON_SECRET || '';
  const bearer = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const header = request.headers.get('x-cron-secret') || '';
  if (!enabled || !secret || (bearer !== secret && header !== secret)) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }
  if (!IMAP_PASS || !SMTP_PASS) return NextResponse.json({ error: 'mail creds missing' }, { status: 500 });

  const now = Date.now();
  const sinceCapture = new Date(now - 26 * HOUR);
  const sinceLock = new Date(now - LOCK_DAYS * 24 * HOUR);
  const bfEnd = new Date('2026-12-01T23:59:59-08:00').getTime();
  const promoBlock = now < bfEnd
    ? `<p style="margin:0 0 6px; font-size:14px;">🎁 <strong>Code BLACKFRIDAY10</strong> takes <strong>$10 off orders of $39+</strong>. (Ends Dec 1.)</p>`
    : '';

  const client = new ImapFlow({
    host: IMAP_HOST, port: 993, secure: true,
    auth: { user: IMAP_USER, pass: IMAP_PASS },
    logger: false, socketTimeout: 60e3,
  });

  const stats = { scanned: 0, sent: 0, skipped_ordered: 0, skipped_recent: 0, skipped_parsing: 0, errors: [] as string[] };

  try {
    await client.connect();
    let lock = await client.getMailboxLock('INBOX');
    try {
      const uids = await client.search({ since: sinceCapture, subject: 'Checkout Started' }, { uid: true }) as number[];
      stats.scanned = uids.length;
      for (const uid of uids) {
        try {
          const { content } = await client.download(uid);
          const chunks: Buffer[] = [];
          for await (const c of content as any) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
          const body = Buffer.concat(chunks).toString('utf-8');
          const em = /Customer Email:\s*([^\s<]+@[^\s>]+)/i.exec(body);
          if (!em) { stats.skipped_parsing++; continue; }
          const email = em[1].trim();
          const totalM = /Cart Total:\s*\$?([\d.]+)/i.exec(body);
          const total = totalM ? totalM[1] : '';
          const itemRows = [...body.matchAll(/padding:4px 0;\">([^<]+?)<\/td><td[^>]*>\$([\d.]+)/g)].map((m) => ({ name: m[1], line: m[2] }));

          const paidUids = (await client.search({ since: sinceLock, body: email }, { uid: true }) as number[]) || [];
          let ordered = false;
          for (const p of paidUids) {
            const msg = await client.fetchOne(p, { envelope: true });
            const subj = (msg?.envelope?.subject || '').toLowerCase();
            if (subj.includes('已付款') || subj.includes('order confirmed') || subj.includes('paid')) { ordered = true; break; }
          }
          if (ordered) { stats.skipped_ordered++; continue; }

          let sentRecently = false;
          try {
            let lock2 = await client.getMailboxLock('WinbackSent');
            try {
              const sUids = (await client.search({ since: sinceLock, to: email }, { uid: true }) as number[]) || [];
              sentRecently = sUids.length > 0;
            } finally { lock2.release(); }
          } catch {
            try { await client.mailboxCreate('WinbackSent'); } catch {}
          }
          if (sentRecently) { stats.skipped_recent++; continue; }

          const itemsLine = itemRows.length
            ? itemRows.map((r) => `• ${esc(r.name)} — $${r.line}`).join('<br>')
            : (total ? `Your cart total: $${total}` : 'Your saved cart');
          const html = `
      <div style="font-family: Arial, Helvetica, sans-serif; max-width: 640px; margin: 0 auto; color: #222;">
        <h2 style="color:#0f4c3a; border-bottom:2px solid #0f4c3a; padding-bottom:8px;">You left something fresh behind</h2>
        <p>Looks like your FreshLock checkout didn't finish — no worries, your cart is saved and ready when you are.</p>
        <p style="background:#f6fbf8; border:1px solid #d9e8e0; border-radius:8px; padding:12px;">${itemsLine}</p>
        ${promoBlock}
        <p style="font-size:14px;">One quick tip: if your bank asks you to verify the purchase with a code or app approval, that's normal — just complete the prompt and you're done.</p>
        <p style="font-size:14px;">If your card keeps declining, just reply "yes" and we'll email you a secure PayPal invoice instead.</p>
        <p style="color:#666; font-size:14px;">Questions? Reply here or WhatsApp us: <a href="https://wa.me/8618316990301" style="color:#0f4c3a; font-weight:bold;">+86 183 1699 0301</a></p>
        <p style="color:#888; font-size:12px; margin-top:32px;">FreshLock · support@freshlocksealer.com<br>You received this because you started checkout at freshlocksealer.com</p>
      </div>`;

          await sendEmail({
            host: SMTP_HOST, port: SMTP_PORT, user: SMTP_USER, pass: SMTP_PASS,
            from: FROM_HEADER, to: [email],
            subject: 'You left something fresh behind — your cart is still waiting',
            html,
          });

          const rawLog = `To: ${email}\r\nSubject: winback-sent\r\n\r\nSent ${new Date().toISOString()} cartTotal=${total}\r\n`;
          try {
            let lock3 = await client.getMailboxLock('WinbackSent');
            try { await client.append('WinbackSent', ['\\Seen'], new Date(), rawLog); } finally { lock3.release(); }
          } catch {}
          stats.sent++;
        } catch (e: any) { stats.errors.push(String(email || uid) + ': ' + String(e?.message || e)); }
      }
    } finally { lock.release(); }
    await client.logout();
    return NextResponse.json(stats);
  } catch (e: any) {
    try { await client.logout(); } catch {}
    return NextResponse.json({ error: String(e?.message || e), stats }, { status: 500 });
  }
}