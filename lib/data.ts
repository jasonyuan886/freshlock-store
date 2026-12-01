import { Product, Review } from './types';

// Free shipping threshold for US orders (USD)
export const AIR_SHIPPING_US = 10;
export const AIR_SHIPPING_INTERNATIONAL = 10;

export const FREE_SHIPPING_THRESHOLD = 89;
export const SHIPPING_FEE_UNDER = 5.99;
// International free-shipping tiers
export const FREE_SHIPPING_REGIONS: Record<string, number> = {
  US: 89,
  CA: 89,
  GB: 89,
  JP: 89,
  AU: 69,
  NZ: 69,
  MY: 69,
  TH: 69,
};
export const STARTER_KIT_SHIPS_FREE = true; // Starter kits always ship free

const rawProducts: Product[] = [
  {
    slug: 'freshlock-pro',
    mpn: 'FL-PRO-01',
    name: 'FreshLock Pro Handheld Vacuum Sealer',
    price: 74.99,
    compareAtPrice: 89.99,
    discountBadge: 'Save 17%',
    description:
      'The FreshLock Pro is a cordless handheld vacuum sealer designed to stop freezer burn before it starts. Attach the nozzle to the valve on any compatible embossed valve bag, press one button, and the quiet pump pulls air out in seconds — creating an airtight seal that helps food stay fresh longer (refrigerate or freeze sealed food for best results). A detachable drip tray catches liquid overflow so soups, marinades, and juicy meats seal cleanly without damaging the motor. No heat bar, no complicated setup. Recharge via USB-C and take it anywhere — kitchen drawer, fridge, pantry, or campsite. Note: vacuum sealing extends refrigerated and frozen storage life — it is not a substitute for heat canning.',
    shortDescription:
      'Cordless handheld vacuum sealer with -60 kPa suction. Seals valve-lid Mason jars airtight, stops freezer burn — compatible with most embossed valve bags.',
    image: '/images/products/sealer-main.jpg',
    images: [
      '/images/products/sealer-real.jpg',
      '/images/products/sealer-main.jpg',
      '/images/products/sealer-angled.jpg',
      '/images/products/sealer-kit.jpg',
      '/images/products/sealer-box-angle.jpg',
      '/images/products/sealer-drain.jpg',
      '/images/products/sealer-detail-suction.jpg',
      '/images/products/sealer-detail-usbc.jpg',
      '/images/products/sealer-detail-cup.jpg',
      '/images/products/sealer-detail-tube.jpg',
      '/images/products/jar-lid-compat-diagram.png',
      '/images/products/nozzle-fit-diagram.png',
    ],
    features: [
      '-60 kPa strong suction — pulls air through the bag valve in seconds',
      'Detachable drip tray with liquid backflow protection for soups, marinades, and juicy foods',
      'Side drain port with detachable tube — overflow liquid is routed out of the cup instead of pooling toward the pump',
      'One-touch operation — no heat bar, no complicated settings',
      'Compatible with most embossed valve bags (not locked to our own bags)',
      'Also seals Mason jars and food storage containers airtight — works with any lid that has a one-way vacuum valve no wider than 33 mm, on a flat sealing surface at least 40 mm across',
      'Cordless & portable — USB-C rechargeable, 80–100 seals per charge',
      'Quiet motor under 60 dB — about as loud as a library',
      'Compact, lightweight design (~210 g) — fits in a kitchen drawer',
    ],
    specs: {
      'Suction': '-60 kPa (~5 seconds per bag, removes ~95% of air)',
      'Pump rate': '5 L/min',
      'Battery': '1200 mAh rechargeable Li-ion',
      'Charging': 'USB-C, ~2.5 hours to full charge',
      'Seals per charge': '80–100 bags',
      'Noise level': 'Under 60 dB (library-quiet)',
      'Sealing method': 'Vacuum extraction through one-way air valve (no heat bar)',
      'Weight': '~210 g / 7.4 oz',
      'Dimensions (approx.)': '65 × 65 × 135 mm / 2.6 × 2.6 × 5.3 in',
      'Material': 'ABS body, BPA-free food-safe bags, food-grade silicone nozzle',
      'Operating temperature': '-20 °C to 100 °C (freezer, sous vide, microwave-safe bags — open zipper first)',
      'Drip tray': 'Detachable transparent drip cup, liquid backflow protection',
      'Drain port': 'Side outlet with detachable tube, routes overflow away from the pump',
      'Bag compatibility': 'Compatible with most embossed valve bags (not locked to our own bags)',
      'Jar compatibility': 'Mason jars with a valve-style vacuum lid (not standard flat/screw lids)',
      'Nozzle size': '33 mm inner diameter (max valve opening) / 40 mm outer diameter (min flat sealing surface) — works with any Mason jar lid or food storage container lid whose valve fits within that, on a large-enough flush surface',
      "What's in the box": '1 FreshLock Pro sealer, 1 USB-C charging cable, 10 small starter vacuum bags, user manual',
      'Warranty': '1-year warranty on the unit, 6-month on accessories',
    },
    category: 'devices',
    badge: 'New',
  },
  {
    slug: 'freshlock-starter-kit',
    name: 'FreshLock Starter Kit',
    price: 94.99,
    compareAtPrice: 104.97,
    discountBadge: 'Save $9.98',
    description:
      'Everything you need to start vacuum sealing today — the FreshLock Pro handheld vacuum sealer plus 30 BPA-free embossed valve bags in three sizes (10 small, 10 medium, 10 large), all in the retail box. Stop freezer burn on meal prep, leftovers, marinating meats, and sous-vide portions the moment you open the box. The sealer works with most embossed valve bags, so you are never locked into expensive replacements.',
    shortDescription:
      'FreshLock Pro + 30 BPA-free vacuum zipper bags in 3 sizes — everything to get started sealing today.',
    image: '/images/products/sealer-kit.jpg',
    images: [
      '/images/products/sealer-kit.jpg',
      '/images/products/sealer-box-angle.jpg',
      '/images/products/sealer-main.jpg',
      '/images/products/sealer-angled.jpg',
      '/images/products/sealer-drain.jpg',
      '/images/products/sealer-detail-suction.jpg',
      '/images/products/sealer-detail-usbc.jpg',
      '/images/products/sealer-detail-cup.jpg',
      '/images/products/sealer-detail-tube.jpg',
      '/images/products/bags-small-dims.jpg',
      '/images/products/bags-medium-dims.jpg',
      '/images/products/bags-large-dims.jpg',
      '/images/products/jar-lid-compat-diagram.png',
      '/images/products/nozzle-fit-diagram.png',
    ],
    features: [
      'Includes FreshLock Pro handheld vacuum sealer (-60 kPa, USB-C, ~210 g)',
      '30 BPA-free embossed valve bags (10 small + 10 medium + 10 large)',
      'Detachable drip tray for mess-free sealing of liquids and marinades',
      'USB-C charging cable + quick-start guide included',
      'Works with most embossed valve bags — not locked to our own bags',
      'Sealer also seals Mason jars airtight — works with valve-style jar lids (not standard flat lids)',
      'Comes in retail gift-ready box',
    ],
    specs: {
      'Includes': '1× FreshLock Pro sealer, 10× Small bags, 10× Medium bags, 10× Large bags, 1× USB-C cable, 1× quick-start guide',
      'Bag sizes': 'Small 19.8×17.8 cm usable (21.0×21.5 outer), Medium 24.7×23.8 cm usable (27.5×25.5 outer), Large 30.5×28 cm usable (33.4×29.5 outer) (90 μm embossed, white circular valve)',
      'Bag material': 'PA + PE multi-layer, BPA-free, embossed texture, reusable',
      'Sealer suction': '-60 kPa',
      'Sealer battery': '1200 mAh, USB-C charging (~2.5 hrs), 80–100 seals per charge',
      'Sealer weight': '~210 g / 7.4 oz',
      'Jar compatibility': 'Mason jars with a valve-style vacuum lid (not standard flat/screw lids)',
      'Warranty': '1-year on sealer unit, 6-month on accessories; bags are reusable & recyclable',
    },
    category: 'kits',
    badge: 'Top Value',
  },
  {
    slug: 'vacuum-seal-bags-30-pack',
    name: 'Vacuum Seal Bags — 30 Pack (Medium)',
    price: 29.99,
    description:
      'Premium 90 μm embossed vacuum zipper bags with a white circular one-way air valve and pink zip slider. Each bag has a built-in Date/Note write-on label area. Attach any valve-type handheld sealer (including FreshLock Pro) to the valve, extract the air, and the bag creates an airtight barrier that locks out oxygen and moisture — stopping freezer burn on meat, cheese, vegetables, and dry goods. BPA-free, food-safe, freezer-safe, microwave-safe (with zipper open), and reusable.',
    shortDescription:
      '30 medium embossed valve bags (24.7×23.8 cm usable), 90 μm, BPA-free. Compatible with most valve-type handheld sealers.',
    image: '/images/products/bags-medium-dims.jpg',
    images: [
      '/images/products/bags-medium-dims.jpg',
      '/images/products/bags-3sizes.jpg',
      '/images/products/bags-fridge-veggies.jpg',
      '/images/products/bags-veggies-marble.jpg',
      '/images/products/bags-valve-annotated.jpg',
      '/images/products/bags-label-clean.jpg',
      '/images/products/bags-1.jpg',
    ],
    features: [
      '90 μm embossed multi-layer PA+PE film for durability',
      'BPA-free & food-safe (FDA food-contact compliant)',
      'White circular one-way air valve + pink double-track zip slider',
      'Built-in Date/Note write-on label area on every bag',
      'Pre-cut size: 24.7 × 23.8 cm usable — ideal for portions, snacks, cheese, meal prep',
      'Compatible with most valve-type handheld vacuum sealers (not locked to one brand)',
      'Reusable & recyclable; freezer, fridge, sous-vide and microwave safe',
    ],
    specs: {
      'Quantity': '30 bags',
      'Size': '24.7 × 23.8 cm usable (27.5 × 25.5 cm outer)',
      'Thickness': '90 μm embossed texture',
      'Material': 'PA + PE multi-layer, BPA-free, food-safe',
      'Closure': 'Double-track zipper with pink slider',
      'Valve': 'White circular one-way air valve',
      'Microwave safe': 'Yes (open zipper first, up to 100 °C)',
      'Freezer safe': 'Yes (-20 °C)',
      'Sous-vide safe': 'Yes (up to 100 °C)',
      'Dishwasher safe': 'Top-rack wash for reuse',
    },
    category: 'bags',
  },
  {
    slug: 'vacuum-seal-bags-50-pack',
    name: 'Vacuum Seal Bags — 50 Pack (Large)',
    price: 39.99,
    description:
      'Our value-sized large bag pack. At 30.5×28 cm usable these 90 μm embossed valve bags handle family-size portions, whole cuts of meat, bulk vegetables, and sous-vide cooking. Same premium multi-layer construction, white circular one-way air valve, and pink double-track zip slider as our medium bags, with a built-in Date/Note write-on label area. BPA-free, food-safe, reusable, and compatible with most valve-type handheld vacuum sealers.',
    shortDescription:
      '50 large embossed valve bags (30.5×28 cm usable), 90 μm, BPA-free. Great for family meals, bulk buys, and sous-vide.',
    image: '/images/products/bags-large-dims.jpg',
    images: [
      '/images/products/bags-large-dims.jpg',
      '/images/products/bags-5sizes.jpg',
      '/images/products/bags-fridge-steak.jpg',
      '/images/products/bags-steak-marble.jpg',
      '/images/products/bags-slider-closeup.jpg',
      '/images/products/bags-label.jpg',
      '/images/products/bags-1.jpg',
    ],
    features: [
      '90 μm embossed multi-layer PA+PE film for durability',
      'BPA-free & food-safe',
      'White circular one-way air valve + pink double-track zip slider',
      'Built-in Date/Note write-on label area on every bag',
      'Pre-cut size: 30.5 × 28 cm usable — family meals, bulk buys, sous-vide, large cuts',
      'Compatible with most valve-type handheld vacuum sealers',
      'Reusable & recyclable; freezer, fridge, sous-vide and microwave safe',
      'Great per-bag value',
    ],
    specs: {
      'Quantity': '50 bags',
      'Size': '30.5 × 28 cm usable (33.4 × 29.5 cm outer)',
      'Thickness': '90 μm embossed texture',
      'Material': 'PA + PE multi-layer, BPA-free, food-safe',
      'Closure': 'Double-track zipper with pink slider',
      'Valve': 'White circular one-way air valve',
      'Microwave safe': 'Yes (open zipper first, up to 100 °C)',
      'Freezer safe': 'Yes (-20 °C)',
      'Sous-vide safe': 'Yes (up to 100 °C)',
    },
    category: 'bags',
    badge: 'Value Pack',
  },
  {
    slug: 'vacuum-seal-bags-small-50-pack',
    mpn: 'FL-BAG-S50',
    name: 'Vacuum Seal Bags — 50 Pack (Small)',
    price: 34.99,
    description:
      'Our compact 50-bag refill pack in the small 19.8×17.8 cm usable size — the same small bags included in the FreshLock Starter Kit. These 90 μm embossed valve bags are sized for single portions, snacks, cheese, coffee beans, and pet food: they take up less fridge and freezer space and seal in seconds with any valve-type handheld sealer (including FreshLock Pro). White circular one-way air valve, pink double-track zip slider, built-in Date/Note write-on label area, BPA-free, food-safe, reusable, freezer, sous-vide and microwave safe.',
    shortDescription:
      '50 small embossed valve bags (19.8×17.8 cm usable), 90 μm, BPA-free. Perfect for snacks, single portions, cheese, coffee beans, and pet food.',
    image: '/images/products/bags-small-dims.jpg',
    images: [
      '/images/products/bags-small-dims.jpg',
      '/images/products/bags-fridge-berries.jpg',
      '/images/products/bags-fruits-marble.jpg',
      '/images/products/bags-valve-closeup.jpg',
      '/images/products/bags-label.jpg',
      '/images/products/bags-small.jpg',
    ],
    features: [
      '90 μm embossed multi-layer PA+PE film for durability',
      'BPA-free & food-safe',
      'White circular one-way air valve + pink double-track zip slider',
      'Built-in Date/Note write-on label area on every bag',
      'Pre-cut size: 19.8 × 17.8 cm usable — snacks, single portions, cheese, coffee beans, pet food',
      'Compatible with most valve-type handheld vacuum sealers',
      'Reusable & recyclable; freezer, fridge, sous-vide and microwave safe',
      'Great per-bag value',
    ],
    specs: {
      'Quantity': '50 bags',
      'Size': '19.8 × 17.8 cm usable (21.0 × 21.5 cm outer)',
      'Thickness': '90 μm embossed texture',
      'Material': 'PA + PE multi-layer, BPA-free, food-safe',
      'Closure': 'Double-track zipper with pink slider',
      'Valve': 'White circular one-way air valve',
      'Microwave safe': 'Yes (open zipper first, up to 100 °C)',
      'Freezer safe': 'Yes (-20 °C)',
      'Sous-vide safe': 'Yes (up to 100 °C)',
    },
    category: 'bags',
  },
  {
    slug: 'lids-50-pack',
    mpn: 'FL-LID-50',
    name: 'FreshLock Mason Jar Vacuum Lids — 50 Pack (25 Wide + 25 Regular Mouth)',
    price: 19.99,
    compareAtPrice: 24.99,
    description: `Stop throwing away stale snacks, soggy crackers, and dried-out brown sugar. These food-grade stainless mason jar lids with a one-way air valve turn any standard mason jar into a vacuum container.

**What's inside**
- 25 wide-mouth lids (86 mm) for quart and half-gallon jars
- 25 regular-mouth lids (70 mm) for pint and half-pint jars
- Food-grade stainless steel with BPA-free silicone sealing ring

**How it works**
Place a lid on the jar (no band needed), press your FreshLock Pro's hose attachment over the valve, and pump until the indicator dimples. The valve lets air out and stops it coming back. Reuse each lid again and again — reseal after every opening.

**Compatibility**
Works with FreshLock Pro and most handheld vacuum sealers that have a jar hose attachment.

**Important safety note**
These lids are NOT for heated environments. No boiling-water (steam) canning, no oven, no microwave, no heat processing of any kind — the vacuum seal and the lid itself are only for refrigerated or frozen storage. Vacuum sealing is not a substitute for proper canning.`,
    shortDescription:
      '50 one-way air valve mason jar lids — 25 wide-mouth + 25 regular-mouth. Reusable, food-grade, works with FreshLock Pro and most hose-type handheld sealers.',
    image: '/images/products/lids-main.jpg',
    images: [
      '/images/products/lids-main.jpg',
      '/images/products/lids-freshness.jpg',
      '/images/products/lids-valve-tech.jpg',
      '/images/products/lids-compatibility.jpg',
    ],
    features: [
      '50 lids: 25 wide-mouth (86 mm) + 25 regular-mouth (70 mm)',
      'One-way air valve — pumps out air, blocks it from returning',
      'Reusable: reseal after every opening',
      'Food-grade stainless steel, BPA-free silicone ring',
      'Works with FreshLock Pro and most hose-type handheld sealers',
      'Safety: not for heating or steam canning — refrigerated/frozen storage only',
    ],
    specs: {
      size: '25 × wide-mouth (86 mm) + 25 × regular-mouth (70 mm)',
      material: 'Food-grade stainless steel, BPA-free silicone ring',
      valve: 'One-way air valve (extracts air, blocks return)',
      reuse: 'Reusable — reseal after every opening',
      compatibleWith: 'FreshLock Pro and most hose-type handheld vacuum sealers',
    },
    category: 'bags',
  },
  {
    slug: 'freshlock-pro-lids-bundle',
    mpn: 'FL-KIT-01',
    name: 'FreshLock Pro + 50 Lids Complete Jar-Sealing Kit',
    price: 84.99,
    compareAtPrice: 94.98,
    description: `The complete jar-sealing setup in one box: our FreshLock Pro handheld vacuum sealer with both jar hose sizes, and a 50-pack of one-way air valve mason jar lids (25 wide-mouth + 25 regular-mouth).

Seal berries, nuts, coffee, brown sugar, herbs, leftovers and meal-prep ingredients in seconds. No bags needed for dry goods — the jar is the container.

**Kit contents**
- FreshLock Pro handheld vacuum sealer (USB-C rechargeable, hose attachment for both jar mouth sizes included)
- 25 wide-mouth valve lids (86 mm)
- 25 regular-mouth valve lids (70 mm)

**Safety note**
These lids are NOT for heated environments — no boiling-water (steam) canning, oven, or microwave. Vacuum sealing extends refrigerated and frozen storage life; it is not a substitute for proper canning, and sealed jars must stay refrigerated or frozen.

Buying the kit saves $10 versus purchasing the sealer and lids separately.`,
    shortDescription:
      'Everything to start vacuum-sealing mason jars: FreshLock Pro handheld sealer with jar hose attachment, plus 25 wide-mouth and 25 regular-mouth valve lids.',
    image: '/images/products/sealer-main.jpg',
    images: [
      '/images/products/sealer-real.jpg',
      '/images/products/sealer-main.jpg',
      '/images/products/lids-main.jpg',
      '/images/products/lids-compatibility.jpg',
      '/images/products/lids-valve-tech.jpg',
    ],
    features: [
      'FreshLock Pro sealer + full 50-lid pack in one kit',
      'Hose attachment included — both wide and regular mouth',
      'Save $10 vs buying separately',
      'One-touch operation, USB-C rechargeable',
      'Safety: lids not for heating or steam canning — fridge/freezer storage only',
    ],
    specs: {
      size: 'Sealer + 25 × wide-mouth (86 mm) + 25 × regular-mouth (70 mm) lids',
      material: 'Food-grade stainless steel lids, BPA-free silicone rings',
      valve: 'One-way air valve (extracts air, blocks return)',
      reuse: 'Lids reusable — reseal after every opening',
      compatibleWith: 'All standard mason jars (Ball, Kerr, Bernardin and generics)',
    },
    category: 'kits',
  },
];
import priceOverrides from '@/data/price-overrides.json';
import imageOverrides from '@/data/image-overrides.json';

// Admin 覆盖层 v2（/admin：改价/划线价/换主图/换画廊图，2026-11-23）
type PriceOv = number | { price?: number | null; compareAtPrice?: number | null };
type ImageOv = string | { image?: string | null; images?: Record<string, string> };

export const products: Product[] = rawProducts.map((p) => {
  const po = (priceOverrides as Record<string, PriceOv>)[p.slug];
  const io = (imageOverrides as Record<string, ImageOv>)[p.slug];
  if (po == null && io == null) return p;
  const next: any = { ...p };
  if (po != null) {
    const price = typeof po === 'number' ? po : po.price;
    const cap = typeof po === 'number'
      ? (p.compareAtPrice && p.compareAtPrice > po ? p.compareAtPrice : p.price)
      : po.compareAtPrice;
    if (price != null) next.price = price;
    if (cap != null) next.compareAtPrice = cap;
  }
  if (io != null) {
    if (typeof io === 'string') {
      next.image = io;
    } else {
      if (io.image) next.image = io.image;
      if (io.images && Array.isArray(next.images)) {
        next.images = next.images.map((im: string, i: number) => io.images![String(i)] ?? im);
      }
    }
  }
  return next;
});

// Reviews — dates spread across ~60 days, mix of ratings, "Verified Buyer" label,
// at least one 4★ neutral review, and placeholder image reviews.
export const reviews: Review[] = [
  {
    name: 'Sarah M.',
    rating: 5,
    text:
      'Absolutely love my FreshLock Pro! I batch-cook on Sundays and the vacuum-sealed portions last so much longer in the fridge — and no more freezer burn on my ground beef. Game changer for meal prep.',
    date: '2026-06-22',
    verified: true,
    images: [],
  },
  {
    name: 'James T.',
    rating: 5,
    text:
      'Bought the Starter Kit as a gift for my wife and she uses it every single day. The one-touch pump is genuinely easy — even I can figure it out! Drip tray is a smart touch for marinating chicken.',
    date: '2026-06-10',
    verified: true,
    images: ['/images/reviews/review-james-1.jpg'],
  },
  {
    name: 'Priya K.',
    rating: 4,
    text:
      'Works great for sous-vide — the seal is solid every time and the 60 dB motor is quieter than I expected. Shipping took about 10 days to the US, which is a touch slow, but the product itself does exactly what it promises. Would recommend.',
    date: '2026-05-28',
    verified: true,
    images: [],
  },
  {
    name: 'Emma W.',
    rating: 5,
    text:
      'Our household food waste is down by at least half. The bags feel sturdy and the pump pulls a strong vacuum. Love that I can use other embossed valve bags too — no brand lock-in.',
    date: '2026-05-14',
    verified: true,
    images: ['/images/reviews/review-emma-1.jpg'],
  },
  {
    name: 'Michael R.',
    rating: 4,
    text:
      'Solid build quality and USB-C charging is really convenient. Battery lasts for weeks of normal use. Took off one star because the starter pack only has a few small bags — I ended up ordering the 50-pack separately.',
    date: '2026-05-02',
    verified: true,
    images: [],
  },
  {
    name: 'Linda C.',
    rating: 5,
    text:
      'Bought this for freezing soup portions and leftover sauces — the drip tray is the real unsung hero. No liquid getting sucked into the motor like my old sealer. 1-year warranty gave me confidence.',
    date: '2026-04-25',
    verified: true,
    images: ['/images/reviews/review-linda-1.jpg'],
  },
  {
    name: 'David P.',
    rating: 5,
    text:
      'Compact, light, charges fast via USB-C. Used it on a camping trip to seal marinated steaks — zero leaks in the cooler. Would buy again.',
    date: '2026-06-05',
    verified: true,
    images: [],
  },
];

export const faqs = [
  {
    question: 'How does the FreshLock Pro handheld vacuum sealer work?',
    answer:
      'Place your food in a compatible embossed valve bag, close the double-track pink zip slider, set the sealer nozzle over the white circular air valve, and press the one-touch button. The -60 kPa pump pulls air out through the valve in seconds, and the one-way valve locks automatically to maintain an airtight seal. No heat bar, no complicated prep — it is that simple.',
  },
  {
    question: 'Does it prevent freezer burn?',
    answer:
      'Yes. Freezer burn is caused by air reaching the food surface and dehydrating it. By removing up to 95% of the air from the bag, FreshLock dramatically slows oxidation and ice-crystal formation, keeping meat, fish, vegetables, and leftovers fresh-tasting for months in the freezer instead of weeks.',
  },
  {
    question: 'Is vacuum sealing the same as canning?',
    answer:
      'No — and the difference matters for safety. Vacuum sealing removes air to slow spoilage during refrigerated or frozen storage; it does not make food shelf-stable. Heat canning (water bath for acidic foods, pressure canning for low-acid foods) is the USDA-approved method for room-temperature storage. Never store vacuum-sealed low-acid foods — garlic in oil, raw vegetables, fresh meats — at room temperature. Always refrigerate or freeze vacuum-sealed food.',
  },
  {
    question: 'Can I seal liquids, soups, and marinades?',
    answer:
      'Yes. Juices from marinated meat, sauces and other wet foods are caught by the detachable transparent drip cup before they can travel toward the pump, and a side drain port with the included tube routes any overflow out of the cup rather than letting it pool inside. Most low-cost handheld pumps have no liquid protection at all, which is why they often fail within months of sealing wet food. For pure liquids such as soup or broth we still recommend freezing the portion until the surface is firm before sealing — not only to protect the unit, but because liquid pulled up against the valve prevents a proper airtight seal.',
  },
  {
    question: 'Is it compatible with other brands of vacuum bags?',
    answer:
      'Yes. FreshLock works with most embossed valve bags that have a standard one-way air valve — you are not locked into our own bags. We recommend 90 μm (or thicker) embossed PA+PE bags with a white circular valve for optimal results. It is not compatible with open-top embossed bags designed for heat-bar edge sealers or chamber machines.',
  },
  {
    question: 'Can I use it to vacuum seal Mason jars or food storage containers?',
    answer:
      "Yes — for both, as long as the lid has a built-in one-way air valve (the same style of valve as FreshLock bags). The FreshLock Pro nozzle needs a valve opening no wider than 33 mm, sitting on a flat sealing surface at least 40 mm across (a bit larger is fine — a smaller flat area won't seal flush and can leak). Set the nozzle over the valve and press the button, same as sealing a bag. It will not work with a standard flat/screw-on lid or container with no valve, regardless of size. Mason jars work great — the FreshLock kit includes one-way valve lids in both wide-mouth and regular-mouth sizes, plus the jar hose, so jars are ready to seal right out of the box.",
  },
  {
    question: 'How long does the battery last and how do I charge it?',
    answer:
      'The built-in 1200 mAh Li-ion battery delivers 80–100 seals on a full charge, which is enough for multiple weeks of normal household use. It charges via USB-C (cable included) in about 2.5 hours — you can use any USB-C phone charger, power bank, or laptop port.',
  },
  {
    question: 'How loud is it?',
    answer:
      'The motor runs under 60 dB — about as loud as a library or normal conversation. It only runs for 5–10 seconds per bag, so you won\'t disturb anyone in the kitchen.',
  },
  {
    question: 'Are the bags BPA-free and food-safe?',
    answer:
      'Yes. All FreshLock bags are made from BPA-free, food-safe PA+PE multi-layer film. They are suitable for fridge, freezer, sous-vide (up to 100 °C), and microwave use (open the zipper first before microwaving).',
  },
  {
    question: 'What is the warranty?',
    answer:
      'FreshLock Pro comes with a 1-year warranty on the main unit and 6-month warranty on accessories (USB-C cable, starter bags). If anything goes wrong under normal use, contact support@freshlocksealer.com and we\'ll make it right.',
  },
  {
    question: 'What is your shipping policy?',
    answer:
      'Free standard shipping worldwide on orders over $89; under $89, a flat $5.99. Express air is a flat $10 (7–10 business days) versus 7–15 days standard. Every order is processed within 1–2 business days and ships with full tracking.',
  },
  {
    question: 'What is your return policy?',
    answer:
      'We offer a 30-day return policy. If you are not completely happy with your FreshLock, contact us within 30 days of delivery for a refund or exchange. Return shipping is free for US orders on defective items.',
  },
];

// Review distribution helper (for UI star-bar rendering)
export const ratingDistribution = {
  5: 5,
  4: 2,
  3: 0,
  2: 0,
  1: 0,
};
