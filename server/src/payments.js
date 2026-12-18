import crypto from 'node:crypto';

// Paystack helper. Amounts are in pesewas (GHS x 100). Nothing here trusts the browser:
// a payment only counts after Paystack itself confirms it through the verify endpoint.
const base = () => (process.env.PAYSTACK_BASE_URL || 'https://api.paystack.co').replace(/\/$/, '');
const key = () => process.env.PAYSTACK_SECRET_KEY;
export const paymentsEnabled = () => Boolean(key());
export const CURRENCY = 'GHS';
export const PROVIDERS = ['mtn', 'vod', 'atl']; // MTN MoMo, Telecel Cash (vod), AirtelTigo Money
export const pesewas = total => Math.round(Number(total) * 100);
export const newReference = orderNumber => `${orderNumber}-${crypto.randomBytes(4).toString('hex')}`;

async function call(method, path, body) {
  let response;
  try {
    response = await fetch(`${base()}${path}`, { method, headers: { Authorization: `Bearer ${key()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  } catch { const e = new Error('Could not reach Paystack. Try again in a moment.'); e.status = 502; throw e; }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status === false) { const e = new Error(data.message || 'Paystack rejected the request.'); e.status = response.status === 404 ? 404 : 400; throw e; }
  return data.data;
}

export const initializeCheckout = ({ email, total, reference, callbackUrl, orderNumber }) =>
  call('POST', '/transaction/initialize', { email, amount: pesewas(total), currency: CURRENCY, reference, callback_url: callbackUrl, metadata: { orderNumber } });
export const chargeMobileMoney = ({ email, total, reference, phone, provider, orderNumber }) =>
  call('POST', '/charge', { email, amount: pesewas(total), currency: CURRENCY, reference, mobile_money: { phone, provider }, metadata: { orderNumber } });
export const submitOtp = ({ otp, reference }) => call('POST', '/charge/submit_otp', { otp, reference });
export const verifyTransaction = reference => call('GET', `/transaction/verify/${encodeURIComponent(reference)}`);

// Small per-IP limiter for the public payment endpoints (each call can cost a Paystack request).
const buckets = new Map();
export const limit = (name, max, windowMs) => (req, res, next) => {
  const k = `${name}|${req.ip}`, now = Date.now(); let b = buckets.get(k);
  if (!b || now - b.start > windowMs) { b = { start: now, n: 0 }; buckets.set(k, b); }
  if (++b.n > max) return res.status(429).json({ message: 'Too many requests. Please wait a bit.' });
  next();
};
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.start > 3600000) buckets.delete(k); }, 600000).unref();
