// 2026-12-04: Replace the expired Black Friday promotion with the latest coupon banner.
// Keep the existing top-bar layout, countdown, and one-click copy behavior unchanged.
'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

const DEAL_END = new Date('2027-01-02T23:59:59-08:00').getTime();
const pad = (n: number) => (n < 10 ? '0' + n : '' + n);

export default function BlackFridayBanner() {
  const [now, setNow] = useState(0);
  const CODE = '2027GOODDAY';
  const OFF = '$10';
  const MIN = ' $99+';
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, []);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(CODE);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = CODE;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const left = Math.max(0, DEAL_END - now);
  const d_ = Math.floor(left / 86400000);
  const h = Math.floor((left % 86400000) / 3600000);
  const m = Math.floor((left % 3600000) / 60000);
  const s = Math.floor((left % 60000) / 1000);

  return (
    <div id="bf-banner" className="w-full bg-black py-2.5 px-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5">
      <Link href="/checkout" className="no-underline inline-flex flex-wrap items-center justify-center gap-x-1.5">
        <span className="text-yellow-400 font-bold text-sm sm:text-base tracking-wide">
          ⚡ Dec 2–Jan 2: {OFF} OFF{MIN} · Code {CODE}
        </span>
        {now > 0 && (
          <span className="text-yellow-300 font-bold text-sm sm:text-base">
            ENDS IN {d_}D {pad(h)}:{pad(m)}:{pad(s)}
          </span>
        )}
      </Link>
      <button
        type="button"
        onClick={copyCode}
        aria-label="Copy coupon code"
        className="align-middle bg-yellow-400 text-black text-xs sm:text-sm font-bold px-2.5 py-1 rounded"
      >
        {copied ? 'COPIED!' : (<span>COPY CODE <span className="hidden sm:inline">{CODE}</span></span>)}
      </button>
    </div>
  );
}
