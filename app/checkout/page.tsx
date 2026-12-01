'use client';
import { useRef, useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useCart } from '@/lib/cart-context';
import { trackBeginCheckout } from '@/lib/ga4';
import { getAttribution } from '@/lib/attribution';
import dynamic from 'next/dynamic';
import CountrySelect from '@/components/CountrySelect';
import type { PayPalPaymentPhase } from '@/components/PayPalButtons';
import type { CheckoutField } from '@/lib/airwallex-checkout';
const PayPalButtons = dynamic(() => import('@/components/PayPalButtons'), { ssr: false });
const AirwallexPayment = dynamic(() => import('@/components/AirwallexPayment'), { ssr: false });
import Image from 'next/image';
import {FREE_SHIPPING_THRESHOLD, SHIPPING_FEE_UNDER, AIR_SHIPPING_US} from '@/lib/data';
import { couponDiscount } from '@/lib/coupons';
// NOTE: this page uses 'use client', so we rely on <head> via next/head if needed.
// meta robots noindex is applied via vercel.json headers for /checkout.
const EMPTY_CHECKOUT_FORM = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  address: '',
  city: '',
  state: '',
  postcode: '',
  country: 'US',
};
const CHECKOUT_FORM_KEY = 'freshlock-checkout-form';

export default function CheckoutPage() {
  const { items, totalPrice, clearCart } = useCart();
  const checkoutTracked = useRef(false);
  // Free-shipping threshold is evaluated on the pre-discount subtotal (matches
  // the server), so applying a coupon never strips away free shipping.
  const [paymentMethod, setPaymentMethod] = useState('paypal');
  const [shippingMethod, setShippingMethod] = useState<'standard' | 'faster'>('standard');
  const [processing, setProcessing] = useState(false);
  const [airwallexLocked, setAirwallexLocked] = useState(false);
  const [paypalPhase, setPaypalPhase] = useState<PayPalPaymentPhase>('idle');
  const [paypalOrderId, setPaypalOrderId] = useState('');
  const paypalLocked = paypalPhase !== 'idle';
  const paymentChannelLocked = airwallexLocked || paypalLocked;
  const signatureControlsLocked = paymentChannelLocked;
  const [error, setError] = useState('');
  useEffect(() => {
    if (!error) return;
    const el = document.getElementById('checkout-error-near-pay');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [error]);
  const [airwallexFieldError, setAirwallexFieldError] = useState<{ field: CheckoutField; message: string } | null>(null);
  const [airwallexNotice, setAirwallexNotice] = useState('');
  const handleAirwallexValidationError = useCallback((validation: { field: CheckoutField; message: string } | null) => {
    setAirwallexFieldError(validation);
  }, []);
  const airwallexErrorProps = (field: CheckoutField) => {
    const visible = airwallexFieldError?.field === field;
    return {
      'aria-invalid': visible,
      'aria-describedby': visible ? `airwallex-${field}-error` : undefined,
    };
  };
  const renderAirwallexFieldError = (field: CheckoutField) => {
    if (airwallexFieldError?.field !== field) return null;
    return (
      <p id={`airwallex-${field}-error`} className="mt-1 text-sm text-red-600" role="alert">
        {airwallexFieldError.message}
      </p>
    );
  };
  const handleAirwallexLockChange = useCallback((locked: boolean) => {
    setAirwallexLocked(locked);
  }, []);

  const handlePayPalPhaseChange = useCallback((phase: PayPalPaymentPhase, orderId?: string) => {
    setPaypalPhase(phase);
    if (orderId) setPaypalOrderId(orderId);
    if (phase === 'idle') setPaypalOrderId('');
  }, []);
  // Promo code: display-only client state. The server re-validates the code
  // and computes the real charge independently in /api/paypal.
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; active: boolean; percentOff?: number; amountOff?: number; minSubtotal?: number; description: string } | null>(null);
  // 优惠码防丢：刷新/支付重试后从本地恢复（2026-11-24 Michael 案例）
  useEffect(() => {
    try {
      const saved = localStorage.getItem('fl_coupon');
      if (saved) setAppliedCoupon(JSON.parse(saved));
    } catch {}
  }, []);
  useEffect(() => {
    try {
      if (appliedCoupon) localStorage.setItem('fl_coupon', JSON.stringify(appliedCoupon));
      else localStorage.removeItem('fl_coupon');
    } catch {}
  }, [appliedCoupon]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('payment_method') === 'airwallex' && params.get('payment_status') === 'cancelled') {
      setPaymentMethod('airwallex');
      setProcessing(false);
      setAirwallexLocked(false);
      setAirwallexNotice('Airwallex checkout was cancelled before payment confirmation. Your checkout details are saved; you can try again or use PayPal.');
    }
  }, []);
  const [couponChecking, setCouponChecking] = useState(false);
  const [couponError, setCouponError] = useState('');
  // 表单状态
  // Restore the address the buyer already typed. Without this, any reload or
  // PayPal round-trip wiped the form and the next Pay click submitted an empty
  // shipping address, which the server rejects.
  const [form, setForm] = useState<typeof EMPTY_CHECKOUT_FORM>(() => {
    if (typeof window === 'undefined') return EMPTY_CHECKOUT_FORM;
    try {
      const raw = window.localStorage.getItem(CHECKOUT_FORM_KEY);
      if (raw) return { ...EMPTY_CHECKOUT_FORM, ...JSON.parse(raw) };
    } catch (e) {}
    return EMPTY_CHECKOUT_FORM;
  });
  // 2026-11-06 袁总令：欧美国家全覆盖 + 其他可售国家（运费全球两标准，不设国别限制）
  const COUNTRIES = [
    { code: 'US', name: 'United States' },
    { code: 'CA', name: 'Canada' },
    { code: 'MX', name: 'Mexico' },
    { code: 'BR', name: 'Brazil' },
    { code: 'AR', name: 'Argentina' },
    { code: 'CL', name: 'Chile' },
    { code: 'CO', name: 'Colombia' },
    { code: 'PE', name: 'Peru' },
    { code: 'UY', name: 'Uruguay' },
    { code: 'CR', name: 'Costa Rica' },
    { code: 'PA', name: 'Panama' },
    { code: 'DO', name: 'Dominican Republic' },
    { code: 'GT', name: 'Guatemala' },
    { code: 'EC', name: 'Ecuador' },
    { code: 'BO', name: 'Bolivia' },
    { code: 'PY', name: 'Paraguay' },
    { code: 'HN', name: 'Honduras' },
    { code: 'JM', name: 'Jamaica' },
    { code: 'TT', name: 'Trinidad and Tobago' },
    { code: 'BS', name: 'Bahamas' },
    { code: 'GB', name: 'United Kingdom' },
    { code: 'IE', name: 'Ireland' },
    { code: 'FR', name: 'France' },
    { code: 'DE', name: 'Germany' },
    { code: 'ES', name: 'Spain' },
    { code: 'PT', name: 'Portugal' },
    { code: 'IT', name: 'Italy' },
    { code: 'NL', name: 'Netherlands' },
    { code: 'BE', name: 'Belgium' },
    { code: 'LU', name: 'Luxembourg' },
    { code: 'CH', name: 'Switzerland' },
    { code: 'AT', name: 'Austria' },
    { code: 'SE', name: 'Sweden' },
    { code: 'NO', name: 'Norway' },
    { code: 'DK', name: 'Denmark' },
    { code: 'FI', name: 'Finland' },
    { code: 'IS', name: 'Iceland' },
    { code: 'PL', name: 'Poland' },
    { code: 'CZ', name: 'Czechia' },
    { code: 'SK', name: 'Slovakia' },
    { code: 'HU', name: 'Hungary' },
    { code: 'SI', name: 'Slovenia' },
    { code: 'HR', name: 'Croatia' },
    { code: 'RO', name: 'Romania' },
    { code: 'BG', name: 'Bulgaria' },
    { code: 'GR', name: 'Greece' },
    { code: 'EE', name: 'Estonia' },
    { code: 'LV', name: 'Latvia' },
    { code: 'LT', name: 'Lithuania' },
    { code: 'MT', name: 'Malta' },
    { code: 'CY', name: 'Cyprus' },
    { code: 'AL', name: 'Albania' },
    { code: 'RS', name: 'Serbia' },
    { code: 'BA', name: 'Bosnia and Herzegovina' },
    { code: 'ME', name: 'Montenegro' },
    { code: 'MK', name: 'North Macedonia' },
    { code: 'TR', name: 'Turkey' },
    { code: 'JP', name: 'Japan' },
    { code: 'KR', name: 'South Korea' },
    { code: 'SG', name: 'Singapore' },
    { code: 'MY', name: 'Malaysia' },
    { code: 'TH', name: 'Thailand' },
    { code: 'PH', name: 'Philippines' },
    { code: 'VN', name: 'Vietnam' },
    { code: 'ID', name: 'Indonesia' },
    { code: 'HK', name: 'Hong Kong' },
    { code: 'TW', name: 'Taiwan' },
    { code: 'IN', name: 'India' },
    { code: 'AU', name: 'Australia' },
    { code: 'NZ', name: 'New Zealand' },
    { code: 'FJ', name: 'Fiji' },
    { code: 'AE', name: 'United Arab Emirates' },
    { code: 'SA', name: 'Saudi Arabia' },
    { code: 'QA', name: 'Qatar' },
    { code: 'KW', name: 'Kuwait' },
    { code: 'BH', name: 'Bahrain' },
    { code: 'OM', name: 'Oman' },
    { code: 'IL', name: 'Israel' },
    { code: 'JO', name: 'Jordan' },
    { code: 'ZA', name: 'South Africa' },
    { code: 'EG', name: 'Egypt' },
    { code: 'NG', name: 'Nigeria' },
    { code: 'KE', name: 'Kenya' },
    { code: 'GH', name: 'Ghana' },
    { code: 'MA', name: 'Morocco' },
    { code: 'DZ', name: 'Algeria' },
    { code: 'TN', name: 'Tunisia' },
  ];

  // Shipping: Standard (free over threshold, else $5.99) or Faster Air (US $15 / others $10)
  const standardShipping = totalPrice >= FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_FEE_UNDER;
  const airShipping = AIR_SHIPPING_US; // 统一 $10 全球
  const shipping = shippingMethod === 'faster' ? airShipping : standardShipping;

  const discount = appliedCoupon ? couponDiscount(appliedCoupon, totalPrice) : 0;
  const total = +(totalPrice - discount + shipping).toFixed(2);
  const handleApplyCoupon = async () => {
    if (paymentChannelLocked) return;
    const code = couponInput.trim();
    if (!code) return;
    setCouponChecking(true);
    setCouponError('');
    try {
      const res = await fetch('/api/coupon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (data.valid) {
        if (data.minSubtotal && totalPrice < data.minSubtotal) {
          setAppliedCoupon(null);
          setCouponError(`This code requires a subtotal of $${data.minSubtotal}+`);
        } else {
          setAppliedCoupon({ code: data.code, active: true, percentOff: data.percentOff ?? undefined, amountOff: data.amountOff ?? undefined, minSubtotal: data.minSubtotal ?? undefined, description: data.description });
        }
      } else {
        setAppliedCoupon(null);
        setCouponError('Invalid or expired code');
      }
    } catch {
      setCouponError('Could not check code, try again');
    } finally {
      setCouponChecking(false);
    }
  };
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (paymentChannelLocked) return;
    const field = e.target.name as CheckoutField;
    const next = { ...form, [e.target.name]: e.target.value };
    setForm(next);
    setAirwallexFieldError(current => current?.field === field ? null : current);
    setAirwallexNotice('');
    setError('');
    try {
      window.localStorage.setItem(CHECKOUT_FORM_KEY, JSON.stringify(next));
    } catch (err) {}
  };
  const [cartCaptured, setCartCaptured] = useState(false);
  // Fire begin_checkout event once on mount
  useEffect(() => {
    if (items.length === 0 || checkoutTracked.current) return;
    checkoutTracked.current = true;
    trackBeginCheckout(
      items.map((i) => ({
        item_id: i.product.slug,
        item_name: i.product.name,
        price: i.product.price,
        quantity: i.quantity,
        item_category: i.product.category || 'sealer',
      })),
      totalPrice,
    );
  }, [items.length, totalPrice]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleEmailBlur = () => {
    if (cartCaptured || !form.email || items.length === 0) return;
    setCartCaptured(true);
    fetch('/api/abandoned-cart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: form.email,
        cartItems: items,
        cartTotal: totalPrice,
      }),
    }).catch(() => {});
  };
  const handlePaymentSuccess = (orderId: string) => {
    try {
      window.localStorage.removeItem(CHECKOUT_FORM_KEY);
    } catch (e) {}
    window.location.href = `/checkout/success?token=${encodeURIComponent(orderId)}&payment_method=paypal`;
  };
  const handlePaymentError = (msg: string) => {
    setError(msg);
    setProcessing(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcessing(true);
    setError('');
    try {
      if (paymentMethod === 'paypal') {
        // Stash contact info for after redirect
        try {
          localStorage.setItem('freshlock-pending-contact', JSON.stringify({
            name: `${form.firstName} ${form.lastName}`.trim(),
            email: form.email.trim(),
            phone: form.phone.trim(),
            ts: Date.now(),
          }));
          localStorage.setItem('freshlock-pending-attribution', JSON.stringify({
            attribution: getAttribution() || {},
            ts: Date.now(),
          }));
        } catch { /* non-fatal */ }
        // Create PayPal order and redirect
        const res = await fetch('/api/paypal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: items.map(i => ({ slug: i.product.slug, name: i.product.name, price: i.product.price, quantity: i.quantity })),
            shipping: shipping,
            shippingMethod: shippingMethod,
            shippingCountry: form.country,
            couponCode: appliedCoupon?.code || undefined,
            shippingAddress: {
              name: `${form.firstName} ${form.lastName}`.trim(),
              address: form.address, city: form.city, state: form.state,
              postalCode: form.postcode, country: form.country, phone: form.phone,
            }
          })
        });
        const data = await res.json();
        if (data.approvalUrl) {
          window.location.href = data.approvalUrl;
        } else {
          setError(data.error || 'Failed to create PayPal order');
          setProcessing(false);
        }
        return;
      }
    } catch (err: any) {
      setError(err.message || 'Payment failed');
      setProcessing(false);
    }
  };
  if (items.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center">
        <h1 className="text-3xl font-bold text-primary mb-4">Nothing to Checkout</h1>
        <p className="text-gray-500 mb-8">Your cart is empty.</p>
        <Link href="/products" className="btn-primary">Browse Products</Link>
      </div>
    );
  }
  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
      <h1 className="text-3xl font-bold text-primary mb-8">Checkout</h1>
      {error && (
        <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700">
          <p className="font-medium">Error: {error}</p>
        </div>
      )}
      <form onSubmit={handleSubmit}>
        <div className="grid lg:grid-cols-3 gap-8 [&>*]:min-w-0">
          {/* Form */}
          <div className="lg:col-span-2 space-y-8">
            {/* Contact */}
            <div className="bg-white rounded-xl p-6 shadow">
              <h2 className="font-bold text-primary text-lg mb-4">Contact Information</h2>
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">First Name</label>
                  <input
                    type="text"
                    name="firstName" autoComplete="given-name"
                    value={form.firstName}
                    onChange={handleChange}
                    disabled={signatureControlsLocked}
                    required
                    className="w-full border rounded-lg px-4 py-2.5 focus:ring-2 focus:ring-primary focus:border-transparent outline-none"
                  {...airwallexErrorProps('firstName')}
                  />
                  {renderAirwallexFieldError('firstName')}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Last Name</label>
                  <input
                    type="text"
                    name="lastName" autoComplete="family-name"
                    value={form.lastName}
                    onChange={handleChange}
                    disabled={signatureControlsLocked}
                    required
                    className="w-full border rounded-lg px-4 py-2.5 focus:ring-2 focus:ring-primary focus:border-transparent outline-none"
                  {...airwallexErrorProps('lastName')}
                  />
                  {renderAirwallexFieldError('lastName')}
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1">Email</label>
                  <input
                    type="email"
                    name="email" autoComplete="email"
                    value={form.email}
                    onChange={handleChange}
                    disabled={signatureControlsLocked}
                    onBlur={handleEmailBlur}
                    required
                    className="w-full border rounded-lg px-4 py-2.5 focus:ring-2 focus:ring-primary focus:border-transparent outline-none"
                  {...airwallexErrorProps('email')}
                  />
                  {renderAirwallexFieldError('email')}
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1">Phone <span className="text-red-500">*</span></label>
                  <input
                    type="tel"
                    name="phone" autoComplete="tel"
                    value={form.phone}
                    onChange={handleChange}
                    disabled={signatureControlsLocked}
                    required
                    placeholder="Required for delivery notifications"
                    className="w-full border rounded-lg px-4 py-2.5 focus:ring-2 focus:ring-primary focus:border-transparent outline-none"
                  {...airwallexErrorProps('phone')}
                  />
                  {renderAirwallexFieldError('phone')}
                  <p className="text-xs text-gray-500 mt-1">Required for shipping & delivery notifications</p>
                </div>
              </div>
            </div>
            {/* Shipping */}
            <div className="bg-white rounded-xl p-6 shadow">
              <h2 className="font-bold text-primary text-lg mb-4">Shipping Address</h2>
              <div className="grid sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1">Street Address</label>
                  <input
                    type="text"
                    name="address" autoComplete="street-address"
                    value={form.address}
                    onChange={handleChange}
                    disabled={signatureControlsLocked}
                    required
                    placeholder="123 Example Street"
                    className="w-full border rounded-lg px-4 py-2.5 focus:ring-2 focus:ring-primary focus:border-transparent outline-none"
                  {...airwallexErrorProps('address')}
                  />
                  {renderAirwallexFieldError('address')}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">City / Suburb</label>
                  <input
                    type="text"
                    name="city" autoComplete="address-level2"
                    value={form.city}
                    onChange={handleChange}
                    disabled={signatureControlsLocked}
                    required
                    className="w-full border rounded-lg px-4 py-2.5 focus:ring-2 focus:ring-primary focus:border-transparent outline-none"
                  {...airwallexErrorProps('city')}
                  />
                  {renderAirwallexFieldError('city')}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">State</label>
                  <input
                    type="text"
                    name="state" autoComplete="address-level1"
                    value={form.state}
                    onChange={handleChange}
                    disabled={signatureControlsLocked}
                    required
                    placeholder="State / Province"
                    className="w-full border rounded-lg px-4 py-2.5 focus:ring-2 focus:ring-primary focus:border-transparent outline-none"
                  {...airwallexErrorProps('state')}
                  />
                  {renderAirwallexFieldError('state')}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">ZIP Code</label>
                  <input
                    type="text"
                    name="postcode" autoComplete="postal-code"
                    value={form.postcode}
                    onChange={handleChange}
                    disabled={signatureControlsLocked}
                    required
                    placeholder="90210"
                    className="w-full border rounded-lg px-4 py-2.5 focus:ring-2 focus:ring-primary focus:border-transparent outline-none"
                  {...airwallexErrorProps('postcode')}
                  />
                  {renderAirwallexFieldError('postcode')}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Country</label>
                  <CountrySelect
              countries={COUNTRIES}
              value={form.country}
              disabled={signatureControlsLocked}
              onChange={handleChange as any}
            />
                <div>{renderAirwallexFieldError('country')}</div>
                </div>
              </div>
            </div>
            {/* Trust badges */}
            <div className="bg-white rounded-xl p-4 shadow flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-gray-600">
              <span className="flex items-center gap-1.5 font-medium"><span className="text-green-600 text-base">🔒</span> SSL Encrypted</span>
              <span className="flex items-center gap-1.5 font-medium"><span className="text-blue-600 text-base">🛡️</span> PayPal Protected</span>
              <span className="flex items-center gap-1.5 font-medium"><span className="text-orange-500 text-base">↩️</span> 30-Day Returns</span>
              <span className="flex items-center gap-1.5 font-medium"><span className="text-purple-600 text-base">✅</span> 1-Year Warranty</span>
              <span className="flex items-center gap-1.5 font-medium"><span className="text-green-600 text-base">🚚</span> Express Air 7–10 Days</span>
            </div>
          </div>
          {/* Order summary sidebar */}
          <div>
            <div className="bg-white rounded-xl p-6 shadow sticky top-24">
              <h2 className="font-bold text-primary text-lg mb-4">Order Summary</h2>
              <div className="space-y-3 mb-4">
                {items.map((item) => (
                  <div key={item.product.slug} className="flex gap-3">
                    <Image src={item.product.image}
                      alt={item.product.name}
                      className="w-14 h-14 rounded-lg object-cover" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">{item.product.name}</p>
                      <p className="text-xs text-gray-500">Qty: {item.quantity}</p>
                    </div>
                    <p className="text-sm font-semibold">
                      ${(item.product.price * item.quantity).toFixed(2)}
                    </p>
                  </div>
                ))}
              </div>
              {/* Promo code */}
              <div className="border-t pt-4 mt-4">
                {appliedCoupon ? (
                  <div className="flex items-center justify-between bg-green-50 border border-green-300 rounded-lg px-3 py-2">
                    <span className="text-xs text-green-700 font-medium">✅ {appliedCoupon.description}</span>
                    <button
                      type="button"
                      onClick={() => {
                        if (paymentChannelLocked) return;
                        setAppliedCoupon(null);
                        setCouponInput('');
                      }}
                      disabled={signatureControlsLocked}
                      className="text-xs text-gray-500 hover:text-gray-700 underline disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={couponInput}
                        onChange={(e) => {
                          if (!paymentChannelLocked) setCouponInput(e.target.value);
                        }}
                        placeholder="Promo code"
                        disabled={signatureControlsLocked}
                        className="flex-1 min-w-0 border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:border-transparent outline-none disabled:cursor-not-allowed disabled:bg-gray-50 disabled:text-gray-400"
                      />
                      <button
                        type="button"
                        onClick={handleApplyCoupon}
                        disabled={signatureControlsLocked || couponChecking || !couponInput.trim()}
                        className="px-4 py-2 text-sm font-medium border-2 border-primary text-primary rounded-lg hover:bg-primary hover:text-white transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {couponChecking ? '...' : 'Apply'}
                      </button>
                    </div>
                    {couponError && <p className="text-xs text-red-600 mt-1">{couponError}</p>}
                  </div>
                )}
              </div>

              <div className="border-t pt-4 space-y-2 text-sm">
                {/* Free shipping progress bar */}
                {totalPrice < FREE_SHIPPING_THRESHOLD ? (
                  <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 mb-2">
                    <p className="text-xs font-semibold text-amber-800 mb-1.5">
                      🚚 Add ${(FREE_SHIPPING_THRESHOLD - totalPrice).toFixed(2)} more for FREE shipping
                      <span className="text-amber-700 font-normal"> (save ${SHIPPING_FEE_UNDER.toFixed(2)})</span>
                    </p>
                    <div className="w-full bg-amber-200 rounded-full h-2 overflow-hidden">
                      <div
                        className="bg-accent h-2 rounded-full transition-all"
                        style={{ width: `${Math.min(100, (totalPrice / FREE_SHIPPING_THRESHOLD) * 100)}%` }}
                      />
                    </div>
                    <Link href="/cart" className="text-xs text-accent font-semibold hover:underline mt-1.5 inline-block">
                      ← Return to cart to add items
                    </Link>
                  </div>
                ) : (
                  <div className="bg-green-50 border border-green-400 rounded-lg p-3 mb-2">
                    <p className="text-xs font-semibold text-green-700 text-center">
                      🎉 You've unlocked FREE shipping!
                    </p>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-gray-500">Subtotal</span>
                  <span>${totalPrice.toFixed(2)}</span>
                </div>
                {/* Shipping method selector */}
                <div className="mb-3">
                  <label
                    aria-disabled={signatureControlsLocked}
                    className={`flex items-start gap-2 mb-2 ${paymentChannelLocked ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
                    onClick={() => {
                      if (!paymentChannelLocked) setShippingMethod('standard');
                    }}
                  >
                    <input
                      type="radio"
                      name="shipMethod"
                      checked={shippingMethod === 'standard'}
                      onChange={() => {
                        if (!paymentChannelLocked) setShippingMethod('standard');
                      }}
                      disabled={signatureControlsLocked}
                      className="mt-1 disabled:cursor-not-allowed"
                    />
                    <span className="text-sm">
                      <span className="font-medium">Standard</span> <span className="text-gray-500">(7–15 business days)</span><br />
                      <span className="text-gray-600">{standardShipping === 0 ? 'FREE (orders $89+)' : `$${standardShipping.toFixed(2)}`}</span>
                    </span>
                  </label>
                  <label
                    aria-disabled={signatureControlsLocked}
                    className={`flex items-start gap-2 ${paymentChannelLocked ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
                    onClick={() => {
                      if (!paymentChannelLocked) setShippingMethod('faster');
                    }}
                  >
                    <input
                      type="radio"
                      name="shipMethod"
                      checked={shippingMethod === 'faster'}
                      onChange={() => {
                        if (!paymentChannelLocked) setShippingMethod('faster');
                      }}
                      disabled={signatureControlsLocked}
                      className="mt-1 disabled:cursor-not-allowed"
                    />
                    <span className="text-sm">
                      <span className="font-medium">Faster Air</span> <span className="text-gray-500">(7–10 business days)</span><br />
                      <span className="text-gray-600">$10.00 flat worldwide</span>
                    </span>
                  </label>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Shipping</span>
                  <span>{shipping === 0 ? <span className="text-green-600 font-medium">FREE</span> : `$${shipping.toFixed(2)}`}</span>
                </div>
                {appliedCoupon && (
                  <div className="flex justify-between text-green-700 font-medium">
                    <span>Promo ({appliedCoupon.code})</span>
                    <span>-${discount.toFixed(2)}</span>
                  </div>
                )}
              </div>
              <div className="border-t mt-4 pt-4 flex justify-between font-bold text-lg">
                <span>Total</span>
                <span>${total.toFixed(2)} USD</span>
              </div>

            {/* Payment */}
            <div className="bg-white rounded-xl p-6 shadow">
              <h2 className="font-bold text-primary text-lg mb-4">Payment Method</h2>
              <div className="space-y-3">
                <label className={`flex items-start gap-3 p-4 border-2 rounded-lg cursor-pointer transition ${paymentMethod === 'paypal' ? 'border-[#003087] bg-[#003087]/5' : 'hover:bg-gray-50 border-gray-200'}`}>
                  <input
                    type="radio"
                    name="payment"
                    value="paypal"
                    checked={paymentMethod === 'paypal'}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    disabled={paymentChannelLocked}
                    className="accent-[#003087] mt-1"
                  />
                  <div className="flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="inline-flex items-center font-bold text-[#003087] bg-[#ffc439] px-2 py-0.5 rounded text-sm tracking-wide">PayPal</span>
                      <span className="text-xs bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full font-medium">🛡️ Buyer Protection</span>
                    </div>
                    <p className="text-xs text-gray-600 mt-1">Pay securely with your PayPal account, or check out as a guest using Visa, Mastercard, Amex, or Discover. <strong className="text-[#003087]">Eligible purchases are covered by PayPal Buyer Protection.</strong></p>
                  </div>
                </label>

                <label className={`flex items-start gap-3 p-4 border-2 rounded-lg cursor-pointer transition ${paymentMethod === 'airwallex' ? 'border-[#0f4c3a] bg-[#0f4c3a]/5' : 'hover:bg-gray-50 border-gray-200'}`}>
                  <input
                    type="radio"
                    name="payment"
                    value="airwallex"
                    checked={paymentMethod === 'airwallex'}
                    onChange={() => {
                      setPaymentMethod('airwallex');
                      setAirwallexFieldError(null);
                      setAirwallexNotice('');
                      setError('');
                    }}
                    disabled={paymentChannelLocked}
                    className="accent-[#0f4c3a] mt-1"
                  />
                  <div className="flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="inline-flex items-center font-bold text-white bg-[#0f4c3a] px-2 py-0.5 rounded text-sm tracking-wide">Card</span>
                      <span className="inline-flex items-center text-xs font-semibold text-gray-700 border border-gray-300 rounded px-2 py-0.5">G Pay</span>
                      <span className="text-xs bg-green-100 text-green-800 px-2 py-0.5 rounded-full font-medium">No PayPal account needed</span>
                    </div>
                    <p className="text-xs text-gray-600 mt-1">Pay directly with Visa, Mastercard, Amex, Discover or Google Pay — fast, secure, no account required.</p>
                  </div>
                </label>
              </div>
              {/* 安全提示 */}
              <div className="mt-4 p-3 bg-green-50 rounded-lg flex items-start gap-2">
                <span className="text-green-600">🔒</span>
                <p className="text-xs text-green-700">
                  Your payment information is encrypted and secure. We never store your card details.
                </p>
              </div>

              {paymentMethod === 'paypal' && (
                <p className="mt-3 text-sm text-gray-500">
                  You will be redirected to PayPal to complete your payment securely.
                </p>
              )}
            </div>

              {paymentMethod === 'airwallex' && airwallexLocked && (
                <p className="mt-3 text-sm text-amber-700" role="status">
                  Keep this payment selected while we confirm the result. Please do not start another payment.
                </p>
              )}
              {paymentMethod === 'paypal' && paypalLocked && paypalPhase !== 'unverified' && (
                <p className="mt-3 text-sm text-blue-700" role="status">Keep PayPal selected while payment is being created, approved, or captured.</p>
              )}
              {paymentMethod === 'paypal' && paypalPhase === 'unverified' && (
                <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
                  {paypalOrderId ? (
                    <>
                      <p>Your PayPal submission or capture result is unknown. Do not pay again or use another payment method while we prevent a duplicate charge.</p>
                      <a className="mt-2 inline-flex min-h-11 items-center rounded font-semibold underline underline-offset-2" href={`/checkout/success?payment_method=paypal&token=${encodeURIComponent(paypalOrderId)}`}>
                        Check payment status
                      </a>
                    </>
                  ) : (
                    <p>Your card submission result is unknown, and no PayPal order ID is available. Do not pay again or use another payment method. Contact support or check your payment status later.</p>
                  )}
                </div>
              )}

              {error && (
                <div id="checkout-error-near-pay" className="mt-6 rounded-lg border-2 border-red-200 bg-red-50 p-4 text-red-800" role="alert">
                  <p className="font-semibold">Payment not sent — please check the message above and try again.</p>
                  <p className="mt-1 text-sm">{error}</p>
                </div>
              )}
              {paymentMethod === 'paypal' && (
                <div className="mt-6">
                  <PayPalButtons
                    items={items}
                    totalPrice={total}
                    shipping={shipping}
                    shippingMethod={shippingMethod}
                    couponCode={appliedCoupon?.code}
                    shippingInfo={{
                      name: `${form.firstName} ${form.lastName}`.trim(),
                      address: form.address,
                      city: form.city,
                      state: form.state,
                      postalCode: form.postcode,
                      country: form.country,
                      phone: form.phone,
                    }}
                    contactEmail={form.email}
                    onSuccess={handlePaymentSuccess}
                    onError={handlePaymentError}
                    onPaymentPhaseChange={handlePayPalPhaseChange}
                  />
                </div>
              )}
              {paymentMethod === 'airwallex' && airwallexNotice && (
                <div className="mt-6 rounded-lg border border-amber-200 bg-amber-50 p-3" role="status">
                  <p className="text-sm text-amber-800">{airwallexNotice}</p>
                </div>
              )}
              {paymentMethod === 'airwallex' && (
                <div className="mt-6">
                  <AirwallexPayment
                    items={items.map((item) => ({ slug: item.product.slug, quantity: item.quantity }))}
                    shippingMethod={shippingMethod}
                    couponCode={appliedCoupon?.code}
                    customerEmail={form.email}
                    customerFirstName={form.firstName}
                    customerLastName={form.lastName}
                    customerPhone={form.phone}
                    shippingAddress={form.address}
                    shippingCity={form.city}
                    shippingState={form.state}
                    shippingPostalCode={form.postcode}
                    shippingCountry={form.country}
                    onPaymentLockChange={handleAirwallexLockChange}
                    onValidationError={handleAirwallexValidationError}
                    onUsePayPal={() => {
                      setProcessing(false);
                      setAirwallexLocked(false);
                      setPaymentMethod('paypal');
                    }}
                  />
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-2 justify-center text-[10px] text-gray-400">
                <span>🔒 SSL Secure Checkout</span>
                <span>·</span>
                <span>Visa / MC / Amex / Discover / PayPal</span>
              </div>
              <p className="text-xs text-gray-400 text-center mt-2">
                Free shipping over $89 · Starter Kits ship free · 30-day returns · 1-year warranty
              </p>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}

