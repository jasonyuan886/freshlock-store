// 2026-12-04: Latest coupon in a clean, centered top banner.
'use client';

import Link from 'next/link';
import { useState } from 'react';

export default function BlackFridayBanner() {
  const CODE = '2027GOODDAY';
  const [copied, setCopied] = useState(false);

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

  return (
    <div id="bf-banner" className="w-full bg-black px-3 py-2">
      <div className="mx-auto flex max-w-5xl flex-col items-center justify-center gap-1.5 sm:flex-row sm:gap-3">
        <Link href="/checkout" className="no-underline text-center leading-5">
          <span className="text-yellow-400 font-bold text-sm sm:text-base tracking-wide">
            ⚡ Dec 2–Jan 2 · $10 OFF $99+
          </span>
        </Link>
        <button
          type="button"
          onClick={copyCode}
          aria-label="Copy coupon code 2027GOODDAY"
          className="shrink-0 whitespace-nowrap bg-yellow-400 text-black text-xs sm:text-sm font-bold px-2.5 py-1 rounded"
        >
          {copied ? 'COPIED!' : 'COPY CODE 2027GOODDAY'}
        </button>
      </div>
    </div>
  );
}
