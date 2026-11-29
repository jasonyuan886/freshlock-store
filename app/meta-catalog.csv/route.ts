export const revalidate = 3600;

import { products } from '@/lib/data';

// 2026-11-30 Meta catalog feed（IG Shopping 数据源）：
// 与 app/google-shopping-feed.xml/route.ts 同源纪律——PRICE / IMAGE / NAME 实时读 lib/data.ts，永不漂移。
// FEED_META 为 GMC feed 的副本（双主，改动需同步两处）；description 精简自 GMC 文案以适配 Meta 习惯。

const BASE = 'https://www.freshlocksealer.com';

const FEED_META: Record<string, {
  desc: string;
  category: string;
  mpn: string;
  extraImages: string[];
}> = {
  'freshlock-pro': {
    desc: 'Cordless handheld vacuum sealer with -60 kPa suction, USB-C charging, and BPA-free starter bags. Keeps food fresh up to 5x longer. 80-100 seals per charge, library-quiet, 210g.',
    category: 'Home & Garden > Kitchen & Dining > Kitchen Appliances > Vacuum Sealers',
    mpn: 'FL-PRO-001',
    extraImages: [
      '/images/products/sealer-angled.jpg',
      '/images/products/sealer-kit.jpg',
      '/images/products/sealer-box-angle.jpg',
    ],
  },
  'freshlock-starter-kit': {
    desc: 'FreshLock Pro handheld vacuum sealer plus 30 BPA-free embossed valve bags in 3 sizes (10 small, 10 medium, 10 large). Cordless, USB-C rechargeable, -60 kPa suction. Ships free.',
    category: 'Home & Garden > Kitchen & Dining > Kitchen Appliances > Vacuum Sealers',
    mpn: 'FL-KIT-001',
    extraImages: [
      '/images/products/sealer-main.jpg',
      '/images/products/sealer-box-angle.jpg',
    ],
  },
  'vacuum-seal-bags-30-pack': {
    desc: '30 medium embossed valve bags (24.7x23.8 cm usable), 90 um, BPA-free. Pink double-track zip slider, built-in Date/Note write-on label area. Reusable, freezer-safe, microwave-safe, sous-vide safe.',
    category: 'Home & Garden > Kitchen & Dining > Kitchen Storage > Food Storage Bags',
    mpn: 'FL-BAG-M30',
    extraImages: ['/images/products/bags-3sizes.jpg'],
  },
  'vacuum-seal-bags-50-pack': {
    desc: '50 large embossed valve bags (30.5x28 cm usable), 90 um, BPA-free. Pink double-track zip slider, built-in Date/Note write-on label area. Reusable, freezer-safe, microwave-safe.',
    category: 'Home & Garden > Kitchen & Dining > Kitchen Storage > Food Storage Bags',
    mpn: 'FL-BAG-L50',
    extraImages: ['/images/products/bags-5sizes.jpg'],
  },
  'vacuum-seal-bags-small-50-pack': {
    desc: '50 small embossed valve bags (19.8x17.8 cm usable), 90 um, BPA-free. Pink double-track zip slider, built-in Date/Note write-on label area. Reusable, freezer-safe, microwave-safe.',
    category: 'Home & Garden > Kitchen & Dining > Kitchen Storage > Food Storage Bags',
    mpn: 'FL-BAG-S50',
    extraImages: ['/images/products/bags-fruits-marble.jpg'],
  },
  'lids-50-pack': {
    desc: '50 food-grade stainless mason jar lids with one-way air valve: 25 wide-mouth (86 mm) + 25 regular-mouth (70 mm). Turn any mason jar into a vacuum container. Reusable, BPA-free silicone sealing ring. For refrigerated or frozen storage only.',
    category: 'Home & Garden > Kitchen & Dining > Kitchen Storage & Organization > Food Storage',
    mpn: 'FL-LID-50',
    extraImages: [
      '/images/products/lids-freshness.jpg',
      '/images/products/lids-valve-tech.jpg',
      '/images/products/lids-compatibility.jpg',
    ],
  },
  'freshlock-pro-lids-bundle': {
    desc: 'Complete jar-sealing kit: FreshLock Pro handheld vacuum sealer (USB-C rechargeable) plus 50 one-way air valve mason jar lids (25 wide-mouth + 25 regular-mouth). Save $10 vs buying separately.',
    category: 'Home & Garden > Kitchen & Dining > Kitchen Appliances > Vacuum Sealers',
    mpn: 'FL-KIT-01',
    extraImages: [
      '/images/products/sealer-angled.jpg',
      '/images/products/lids-main.jpg',
      '/images/products/lids-compatibility.jpg',
    ],
  },
};

function csv(s: string) {
  return '"' + s.replace(/"/g, '""') + '"';
}

export function GET() {
  const header = [
    'id', 'title', 'description', 'availability', 'condition', 'price',
    'link', 'image_link', 'brand', 'additional_image_link',
    'google_product_category', 'mpn',
  ];
  const rows = products
    .map((p) => {
      const m = FEED_META[p.slug];
      if (!m) return '';
      const extras = m.extraImages.map((u) => BASE + u).join(',');
      return [
        csv(p.slug),
        csv(p.name),
        csv(m.desc),
        csv('in stock'),
        csv('new'),
        csv(`${p.price} USD`),
        csv(`${BASE}/products/${p.slug}`),
        csv(BASE + p.image),
        csv('FreshLock'),
        csv(extras),
        csv(m.category),
        csv(m.mpn),
      ].join(',');
    })
    .filter(Boolean);
  const body = [header.join(','), ...rows].join('\r\n');
  return new Response(body, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
  });
}
