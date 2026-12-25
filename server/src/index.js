import 'dotenv/config';
import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import morgan from 'morgan';
import { MenuItem, Customer, Order, User } from './models.js';
import { paymentsEnabled, PROVIDERS, pesewas, newReference, initializeCheckout, chargeMobileMoney, submitOtp, verifyTransaction, limit } from './payments.js';
import { ROLES, MIN_PASSWORD, hashPassword, verifyPassword, signToken, publicUser, optionalAuth, requireRole, loginLimiter, bootstrapOwner } from './auth.js';

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(',') || true }));
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(morgan('dev'));
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const staff = requireRole('owner', 'cashier', 'kitchen');
const frontDesk = requireRole('owner', 'cashier');   // takes orders, payments and customers
const ownerOnly = requireRole('owner');
// Paystack Ghana expects local format (0551234987). Accept +233 / 233 numbers too.
const momoPhone = value => { const d = String(value || '').replace(/\D/g, ''); return d.startsWith('233') && d.length === 12 ? `0${d.slice(3)}` : d; };
const cleanPhone = value => String(value || '').trim().replace(/[()\s-]/g, '');
// Paystack needs an email on every payment. Customers may skip it, so fall back to a placeholder address.
const fallbackEmail = phone => `${String(phone).replace(/\D/g, '') || 'customer'}@${process.env.PAYSTACK_FALLBACK_EMAIL_DOMAIN || 'example.com'}`;
const clientOrigin = () => (process.env.CLIENT_ORIGIN?.split(',')[0] || 'http://localhost:5173').replace(/\/$/, '');
const PAID_METHOD = { mobile_money: 'momo', card: 'card', bank: 'card', ussd: 'momo' };

// ---------- Payments ledger ----------
// An order can be paid in several parts (for example part Mobile Money, the rest in cash). Every amount
// received is one entry in order.payments; the order's payment fields are always worked out from that list.
// Orders paid before this existed have no entries, so a "paid" order with an empty list counts as fully paid.
const paidCents = o => o.payments?.length ? o.payments.reduce((sum, p) => sum + pesewas(p.amount), 0) : (o.paymentStatus === 'paid' ? pesewas(o.total) : 0);
const balanceCents = o => Math.max(0, pesewas(o.total) - paidCents(o));
// Receiving money for an order confirms it, even when only a part has been paid (a deposit). Set to false
// to keep orders pending until they are paid in full.
const CONFIRM_ON_PART_PAYMENT = true;

// Works out paymentStatus, paymentMethod, paidAt and status from the ledger.
async function syncPaymentState(orderId) {
  const order = await Order.findById(orderId);
  if (!order) return null;
  const paid = paidCents(order), methods = [...new Set(order.payments.map(p => p.method))];
  const full = order.payments.length > 0 && paid >= pesewas(order.total);
  const update = { paymentStatus: full ? 'paid' : paid > 0 ? 'partial' : 'unpaid', paymentMethod: methods.length > 1 ? 'split' : (methods[0] || 'unpaid'), paidAt: full ? (order.paidAt || new Date()) : null };
  if (order.status === 'pending' && order.payments.length > 0 && (full || CONFIRM_ON_PART_PAYMENT)) update.status = 'confirmed';
  return Order.findByIdAndUpdate(orderId, update, { returnDocument: 'after' }).populate('customer');
}
// Adds one received payment. A Paystack reference is only ever recorded once, so the webhook, the
// return-from-checkout page and the staff polling can all call this safely.
async function recordPayment(orderId, { method, amount, reference, by }) {
  const entry = { method, amount, at: new Date(), ...(reference ? { reference } : {}), ...(by ? { by } : {}) };
  const filter = reference ? { _id: orderId, 'payments.reference': { $ne: reference } } : { _id: orderId };
  await Order.findOneAndUpdate(filter, { $push: { payments: entry } }, { returnDocument: 'after' });
  return syncPaymentState(orderId);
}
// Marks money received once Paystack itself says it arrived, for the amount that was asked for in that attempt.
async function settleTransaction(txn) {
  const order = await Order.findOne({ paymentReferences: txn.reference });
  if (!order) return null;
  if (txn.status !== 'success') return order;
  if (!order.payments.length && order.paymentStatus === 'paid') return order; // paid before part payments existed
  if (order.payments.some(p => p.reference === txn.reference)) return order;   // already counted
  const asked = order.paymentAttempts.find(a => a.reference === txn.reference)?.amount ?? order.total;
  if (txn.currency !== 'GHS' || Number(txn.amount) !== pesewas(asked)) { console.error(`Payment mismatch for ${order.orderNumber}: got ${txn.amount} ${txn.currency}`); return order; }
  if (pesewas(asked) > balanceCents(order)) console.warn(`Order ${order.orderNumber} received more than its balance (GHS ${asked}). Check it.`);
  return recordPayment(order._id, { method: PAID_METHOD[txn.channel] || 'momo', amount: asked, reference: txn.reference });
}
// Reads an amount typed by staff. Empty means "the whole balance". Returns { amount } or { error }.
function readAmount(value, order) {
  const balance = balanceCents(order);
  if (value === undefined || value === null || value === '') return { amount: balance / 100 };
  const cents = Math.round(Number(value) * 100);
  if (!Number.isFinite(cents) || cents <= 0 || cents > balance) return { error: `Enter an amount from 0.01 up to the balance of GHS ${(balance / 100).toFixed(2)}.` };
  return { amount: cents / 100 };
}
const publicPaymentView = o => o && ({ orderNumber: o.orderNumber, status: o.status, paymentStatus: o.paymentStatus });
const latestReference = o => o.paymentReferences[o.paymentReferences.length - 1];

app.get('/api/config', (req, res) => res.json({ paymentsEnabled: paymentsEnabled(), testMode: String(process.env.PAYSTACK_SECRET_KEY || '').startsWith('sk_test_') }));

// ---------- Authentication ----------
app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase(), password = String(req.body.password || '');
  const key = loginLimiter.key(req, username);
  if (loginLimiter.blocked(key)) return res.status(429).json({ message: 'Too many failed attempts. Try again in 15 minutes.' });
  const user = await User.findOne({ username }).select('+passwordHash');
  const ok = await verifyPassword(password, user?.passwordHash);
  if (!user || !ok || !user.active) { loginLimiter.fail(key); return res.status(401).json({ message: 'Wrong username or password.' }); }
  loginLimiter.clear(key);
  res.json({ token: signToken(user), user: publicUser(user) });
}));
app.get('/api/auth/me', staff, (req, res) => res.json({ user: publicUser(req.user) }));
app.post('/api/auth/change-password', staff, asyncRoute(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const user = await User.findById(req.user._id).select('+passwordHash');
  if (!(await verifyPassword(String(currentPassword || ''), user.passwordHash))) return res.status(400).json({ message: 'Current password is wrong.' });
  if (String(newPassword || '').length < MIN_PASSWORD) return res.status(400).json({ message: `New password must be at least ${MIN_PASSWORD} characters.` });
  user.passwordHash = await hashPassword(newPassword); user.tokenVersion += 1; await user.save();
  res.json({ token: signToken(user), user: publicUser(user) });
}));

// ---------- Team management (owner only) ----------
app.get('/api/users', ownerOnly, asyncRoute(async (req, res) => res.json((await User.find().sort({ createdAt: 1 })).map(publicUser))));
app.post('/api/users', ownerOnly, asyncRoute(async (req, res) => {
  const { name, role, password } = req.body; const username = String(req.body.username || '').trim().toLowerCase();
  if (!String(name || '').trim() || !username) return res.status(400).json({ message: 'Name and username are required.' });
  if (!ROLES.includes(role)) return res.status(400).json({ message: 'Choose a valid role.' });
  if (String(password || '').length < MIN_PASSWORD) return res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD} characters.` });
  res.status(201).json(publicUser(await User.create({ name: String(name).trim(), username, role, passwordHash: await hashPassword(password) })));
}));
app.patch('/api/users/:id', ownerOnly, asyncRoute(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) return res.status(404).json({ message: 'User not found.' });
  const { role, active, password, name } = req.body;
  const losesOwner = user.role === 'owner' && ((role !== undefined && role !== 'owner') || active === false);
  if (losesOwner && await User.countDocuments({ role: 'owner', active: true, _id: { $ne: user._id } }) === 0) return res.status(400).json({ message: 'There must always be at least one active owner.' });
  if (String(user._id) === String(req.user._id) && active === false) return res.status(400).json({ message: 'You cannot deactivate your own account.' });
  if (name !== undefined) user.name = String(name).trim() || user.name;
  if (role !== undefined) { if (!ROLES.includes(role)) return res.status(400).json({ message: 'Choose a valid role.' }); if (role !== user.role) { user.role = role; user.tokenVersion += 1; } }
  if (active !== undefined) { user.active = Boolean(active); if (!user.active) user.tokenVersion += 1; }
  if (password !== undefined) { if (String(password).length < MIN_PASSWORD) return res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD} characters.` }); user.passwordHash = await hashPassword(password); user.tokenVersion += 1; }
  await user.save(); res.json(publicUser(user));
}));

app.get('/api/health', (req, res) => res.json({ ok: true, app: 'StreetBite API', version: '1.0.0' }));
// Public: customers see only available items. ?all=true (including hidden items) is for owner and cashier.
app.get('/api/menu', optionalAuth, asyncRoute(async (req, res) => {
  const wantsAll = req.query.all === 'true';
  if (wantsAll && !['owner', 'cashier'].includes(req.user?.role)) return res.status(req.user ? 403 : 401).json({ message: req.user ? 'Your role is not allowed to do that.' : 'Please sign in.' });
  const filter = wantsAll ? {} : { available: true };
  res.json(await MenuItem.find(filter).sort({ category: 1, name: 1 }));
}));
app.post('/api/menu', ownerOnly, asyncRoute(async (req, res) => {
  const { name, price } = req.body;
  if (!name?.trim() || !Number.isFinite(Number(price)) || Number(price) < 0) return res.status(400).json({ message: 'A name and valid non-negative price are required.' });
  res.status(201).json(await MenuItem.create({ ...req.body, price: Number(price) }));
}));
app.patch('/api/menu/:id', ownerOnly, asyncRoute(async (req, res) => {
  const item = await MenuItem.findByIdAndUpdate(req.params.id, req.body, { returnDocument: 'after', runValidators: true });
  if (!item) return res.status(404).json({ message: 'Menu item not found.' });
  res.json(item);
}));
app.delete('/api/menu/:id', ownerOnly, asyncRoute(async (req, res) => {
  const item = await MenuItem.findByIdAndDelete(req.params.id);
  if (!item) return res.status(404).json({ message: 'Menu item not found.' });
  res.json({ ok: true });
}));

app.get('/api/customers', frontDesk, asyncRoute(async (req, res) => res.json(await Customer.find().sort({ updatedAt: -1 }).limit(200))));
app.post('/api/customers', frontDesk, asyncRoute(async (req, res) => {
  const { name } = req.body; const phone = cleanPhone(req.body.phone);
  if (!name?.trim() || !phone) return res.status(400).json({ message: 'Customer name and phone are required.' });
  const customer = await Customer.findOneAndUpdate({ phone }, { name: name.trim(), phone, address: req.body.address || '' }, { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true });
  res.status(201).json(customer);
}));

// The kitchen only needs to know what to cook and for whom, not contact details or payment.
const forRole = (order, user) => {
  const o = order.toObject();
  const full = { ...o, amountPaid: paidCents(o) / 100, balance: balanceCents(o) / 100 };
  if (user.role !== 'kitchen') return full;
  return { ...full, customer: { _id: o.customer?._id, name: o.customer?.name }, deliveryAddress: undefined, paymentMethod: undefined, paymentStatus: undefined, paymentReferences: undefined, paymentAttempts: undefined, payments: undefined, amountPaid: undefined, balance: undefined, paidAt: undefined };
};
app.get('/api/orders', staff, asyncRoute(async (req, res) => {
  const filter = req.query.status ? { status: String(req.query.status) } : {};
  const orders = await Order.find(filter).populate('customer').sort({ createdAt: -1 }).limit(300);
  res.json(orders.map(o => forRole(o, req.user)));
}));
app.get('/api/orders/:id', staff, asyncRoute(async (req, res) => {
  const order = await Order.findById(req.params.id).populate('customer');
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  res.json(forRole(order, req.user));
}));
// Public: customers place orders from /order without an account. Anonymous orders are always
// "online" and "unpaid"; only owner and cashier can choose the channel and payment details.
app.post('/api/orders', optionalAuth, asyncRoute(async (req, res) => {
  // An order sent as source "online" is always treated as a customer order (pending, unpaid, Paystack checkout),
  // even if the browser also holds a staff login. Only the staff order form sends phone or walk-in.
  const isStaff = Boolean(req.user) && req.body.source !== 'online';
  if (isStaff && !['owner', 'cashier'].includes(req.user.role)) return res.status(403).json({ message: 'Your role is not allowed to do that.' });
  const { customer: customerInput, items, orderType = 'pickup' } = req.body;
  // Staff can take part of the money in cash right away ("split") and collect the rest by Mobile Money.
  const splitCash = isStaff && req.body.paymentMethod === 'split' ? Math.round(Number(req.body.cashAmount) * 100) : 0;
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(customerInput?.email || '').trim()) ? customerInput.email.trim() : '';
  if (!customerInput?.name?.trim() || !cleanPhone(customerInput.phone)) return res.status(400).json({ message: 'Customer name and phone are required.' });
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) return res.status(400).json({ message: 'Add between 1 and 50 items.' });
  const customer = await Customer.findOneAndUpdate(
    { phone: cleanPhone(customerInput.phone) },
    { name: customerInput.name.trim(), phone: cleanPhone(customerInput.phone), address: customerInput.address || '' },
    { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
  );
  const orderItems = [];
  for (const line of items) {
    const product = await MenuItem.findById(line.menuItem);
    if (!product || !product.available) return res.status(400).json({ message: `Menu item unavailable: ${line.name || 'selected item'}` });
    const quantity = Math.min(99, Math.max(1, Math.floor(Number(line.quantity) || 1)));
    orderItems.push({ menuItem: product._id, name: product.name, unitPrice: product.price, quantity, notes: line.notes || '' });
  }
  const total = orderItems.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  if (isStaff && req.body.paymentMethod === 'split' && !(splitCash > 0 && splitCash < pesewas(total))) return res.status(400).json({ message: `Cash received must be more than 0 and less than the order total of GHS ${total.toFixed(2)}.` });
  const orderNumber = `SB-${Date.now().toString().slice(-8)}`;
  // Staff choose how the customer pays: 'cash' (paid and confirmed now) or anything else (stays pending).
  // Customers on /order always start pending and unpaid; paying online is what confirms their order.
  const cash = isStaff && req.body.paymentMethod === 'cash';
  let order = await Order.create({ orderNumber, customer: customer._id, items: orderItems, total, source: isStaff ? (req.body.source || 'phone') : 'online', orderType, deliveryAddress: req.body.deliveryAddress || customer.address, paymentMethod: 'unpaid', paymentStatus: 'unpaid', status: 'pending', notes: req.body.notes || '' });
  if (cash) order = await recordPayment(order._id, { method: 'cash', amount: total, by: req.user._id });
  else if (splitCash > 0) order = await recordPayment(order._id, { method: 'cash', amount: splitCash / 100, by: req.user._id });
  let paymentUrl = null, paymentError = null;
  if (!isStaff && paymentsEnabled()) {
    try {
      const reference = newReference(orderNumber);
      const checkout = await initializeCheckout({ email: email || fallbackEmail(customer.phone), total, reference, callbackUrl: `${clientOrigin()}/order`, orderNumber });
      await Order.updateOne({ _id: order._id }, { $push: { paymentReferences: checkout.reference || reference } });
      paymentUrl = checkout.authorization_url;
    } catch (e) { console.error('Paystack initialize failed:', e.message); paymentError = 'We saved your order but could not start the payment. The restaurant will contact you.'; }
  }
  res.status(201).json({ ...forRole(await order.populate('customer'), req.user || {}), paymentUrl, paymentError });
}));
const KITCHEN_STATUSES = ['completed'];
app.patch('/api/orders/:id/status', staff, asyncRoute(async (req, res) => {
  const allowed = ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ message: 'Invalid order status.' });
  if (req.user.role === 'kitchen' && !KITCHEN_STATUSES.includes(req.body.status)) return res.status(403).json({ message: 'The kitchen can only mark orders as completed.' });
  // Orders are confirmed by payment, so the kitchen only finishes orders that are confirmed.
  if (req.user.role === 'kitchen' && (await Order.findById(req.params.id))?.status !== 'confirmed') return res.status(403).json({ message: 'Only paid, confirmed orders can be completed from the kitchen.' });
  const order = await Order.findByIdAndUpdate(req.params.id, { status: req.body.status }, { returnDocument: 'after' }).populate('customer');
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  res.json(forRole(order, req.user));
}));
// Money received at the counter or by phone (cash by default). Send an amount to take only part of the
// balance; leave it out to take all of it. Receiving money confirms a pending order.
// { paymentStatus: 'unpaid' } removes the payments typed in by hand, as a correction. Paystack payments stay.
app.patch('/api/orders/:id/payment', frontDesk, asyncRoute(async (req, res) => {
  if (!['paid', 'unpaid'].includes(req.body.paymentStatus)) return res.status(400).json({ message: 'Invalid payment status.' });
  const existing = await Order.findById(req.params.id);
  if (!existing) return res.status(404).json({ message: 'Order not found.' });
  if (req.body.paymentStatus === 'unpaid') {
    await Order.updateOne({ _id: existing._id }, { $pull: { payments: { reference: { $exists: false } } } });
    return res.json(forRole(await syncPaymentState(existing._id), req.user));
  }
  if (existing.status === 'cancelled') return res.status(400).json({ message: 'This order is cancelled.' });
  if (balanceCents(existing) <= 0) return res.status(400).json({ message: 'This order is already paid in full.' });
  const { amount, error } = readAmount(req.body.amount, existing);
  if (error) return res.status(400).json({ message: error });
  const method = ['cash', 'momo', 'card'].includes(req.body.paymentMethod) ? req.body.paymentMethod : 'cash';
  res.json(forRole(await recordPayment(existing._id, { method, amount, by: req.user._id }), req.user));
}));

// ---------- Paystack ----------
const needPayments = (req, res, next) => paymentsEnabled() ? next() : res.status(503).json({ message: 'Online payments are not set up. Add PAYSTACK_SECRET_KEY to server/.env.' });

// Staff: send a mobile money prompt to the customer's phone.
app.post('/api/orders/:id/pay', frontDesk, needPayments, asyncRoute(async (req, res) => {
  const order = await Order.findById(req.params.id).populate('customer');
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (balanceCents(order) <= 0) return res.status(400).json({ message: 'This order is already paid in full.' });
  if (order.status === 'cancelled' || order.status === 'completed') return res.status(400).json({ message: 'This order is closed.' });
  const provider = String(req.body.provider || ''), phone = momoPhone(req.body.phone || order.customer.phone);
  if (!PROVIDERS.includes(provider)) return res.status(400).json({ message: 'Choose the customer\'s mobile money network.' });
  if (!/^\d{9,15}$/.test(phone)) return res.status(400).json({ message: 'Enter a valid mobile money number.' });
  const { amount, error } = readAmount(req.body.amount, order); // part of the balance, or all of it
  if (error) return res.status(400).json({ message: error });
  const reference = newReference(order.orderNumber);
  await Order.updateOne({ _id: order._id }, { $push: { paymentReferences: reference, paymentAttempts: { reference, amount } } });
  const charge = await chargeMobileMoney({ email: fallbackEmail(order.customer.phone), total: amount, reference, phone, provider, orderNumber: order.orderNumber });
  console.log(`Paystack charge ${reference}: ${charge.status}${charge.display_text ? ' - ' + charge.display_text : ''}`);
  if (charge.status === 'success') await settleTransaction({ ...charge, reference });
  res.json({ status: charge.status, message: charge.display_text || (charge.status === 'send_otp' ? 'Enter the code the customer received.' : 'Prompt sent. Ask the customer to approve it on their phone.') });
}));
app.post('/api/orders/:id/pay/otp', frontDesk, needPayments, asyncRoute(async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order || !order.paymentReferences.length) return res.status(404).json({ message: 'No payment in progress for this order.' });
  const reference = latestReference(order), charge = await submitOtp({ otp: String(req.body.otp || '').trim(), reference });
  if (charge.status === 'success') await settleTransaction({ ...charge, reference });
  res.json({ status: charge.status, message: charge.display_text || 'Code sent. Waiting for the customer to approve.' });
}));
// Staff: ask Paystack where the latest attempt stands (the screen calls this every few seconds while waiting).
app.post('/api/orders/:id/payment/check', frontDesk, needPayments, asyncRoute(async (req, res) => {
  let order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  const reference = order.paymentReferences.length ? latestReference(order) : null;
  if (reference && !order.payments.some(p => p.reference === reference) && balanceCents(order) > 0) {
    try { order = await settleTransaction(await verifyTransaction(reference)) || order; }
    catch (e) { if (e.status !== 404) throw e; } // Paystack has no record until the customer starts approving
  }
  // "settled" means the latest prompt's money has arrived (the order may still owe a balance).
  res.json({ status: order.status, paymentStatus: order.paymentStatus, settled: Boolean(reference) && order.payments.some(p => p.reference === reference), amountPaid: paidCents(order) / 100, balance: balanceCents(order) / 100 });
}));
// Public: the customer's browser comes back from Paystack checkout with ?reference=...
app.get('/api/payments/verify', limit('verify', 30, 10 * 60 * 1000), needPayments, asyncRoute(async (req, res) => {
  const reference = String(req.query.reference || '').slice(0, 100);
  if (!reference) return res.status(400).json({ message: 'Missing payment reference.' });
  let order;
  try { order = await settleTransaction(await verifyTransaction(reference)); } catch (e) { if (e.status !== 404) throw e; }
  if (!order) return res.status(404).json({ message: 'We could not find that payment.' });
  res.json(publicPaymentView(order));
}));
// Paystack calls this when a payment succeeds. The body is only used to find the reference; the
// result always comes from asking Paystack directly, so a forged request cannot mark anything paid.
app.post('/api/payments/webhook', limit('webhook', 120, 60 * 1000), asyncRoute(async (req, res) => {
  const reference = req.body?.data?.reference;
  if (paymentsEnabled() && req.body?.event === 'charge.success' && typeof reference === 'string') {
    try { await settleTransaction(await verifyTransaction(reference)); } catch (e) { console.error('Webhook verify failed:', e.message); return res.sendStatus(500); }
  }
  res.sendStatus(200);
}));

app.get('/api/reports/summary', frontDesk, asyncRoute(async (req, res) => {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const today = await Order.find({ createdAt: { $gte: start }, status: { $ne: 'cancelled' } });
  res.json({ ordersToday: today.length, salesToday: today.reduce((s, o) => s + o.total, 0), pending: await Order.countDocuments({ status: 'pending' }), active: await Order.countDocuments({ status: { $in: ['confirmed', 'preparing', 'ready'] } }) });
}));

app.use((err, req, res, next) => {
  console.error(err);
  if (err.code === 11000) return res.status(409).json({ message: 'A record with that value already exists.' });
  if (err.name === 'CastError') return res.status(400).json({ message: 'Invalid record ID.' });
  res.status(500).json({ message: err.message || 'Unexpected server error.' });
});

const port = process.env.PORT || 5000;
await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/streetbite');
await User.init();
await bootstrapOwner();
app.listen(port, '0.0.0.0', () => console.log(`StreetBite API listening on http://localhost:${port}`));
