import 'dotenv/config';
import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import morgan from 'morgan';
import { MenuItem, Customer, Order, User } from './models.js';
import { ROLES, MIN_PASSWORD, hashPassword, verifyPassword, signToken, publicUser, optionalAuth, requireRole, loginLimiter, bootstrapOwner } from './auth.js';

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(',') || true }));
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
app.use(morgan('dev'));
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const staff = requireRole('owner', 'cashier', 'kitchen');
const frontDesk = requireRole('owner', 'cashier');   // takes orders, payments and customers
const ownerOnly = requireRole('owner');
const cleanPhone = value => String(value || '').trim().replace(/[()\s-]/g, '');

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
  if (user.role !== 'kitchen') return order;
  const o = order.toObject();
  return { ...o, customer: { _id: o.customer?._id, name: o.customer?.name }, deliveryAddress: undefined, paymentMethod: undefined, paymentStatus: undefined };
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
  if (req.user && !['owner', 'cashier'].includes(req.user.role)) return res.status(403).json({ message: 'Your role is not allowed to do that.' });
  const isStaff = Boolean(req.user);
  const { customer: customerInput, items, orderType = 'pickup' } = req.body;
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
  const orderNumber = `SB-${Date.now().toString().slice(-8)}`;
  const order = await Order.create({ orderNumber, customer: customer._id, items: orderItems, total, source: isStaff ? (req.body.source || 'phone') : 'online', orderType, deliveryAddress: req.body.deliveryAddress || customer.address, paymentMethod: isStaff ? (req.body.paymentMethod || 'unpaid') : 'unpaid', paymentStatus: isStaff ? (req.body.paymentStatus || 'unpaid') : 'unpaid', notes: req.body.notes || '' });
  res.status(201).json(await order.populate('customer'));
}));
const KITCHEN_STATUSES = ['confirmed', 'completed'];
app.patch('/api/orders/:id/status', staff, asyncRoute(async (req, res) => {
  const allowed = ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ message: 'Invalid order status.' });
  if (req.user.role === 'kitchen' && !KITCHEN_STATUSES.includes(req.body.status)) return res.status(403).json({ message: 'The kitchen can only mark orders as confirmed or completed.' });
  const order = await Order.findByIdAndUpdate(req.params.id, { status: req.body.status }, { returnDocument: 'after' }).populate('customer');
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  res.json(forRole(order, req.user));
}));
app.patch('/api/orders/:id/payment', frontDesk, asyncRoute(async (req, res) => {
  if (!['paid', 'unpaid'].includes(req.body.paymentStatus)) return res.status(400).json({ message: 'Invalid payment status.' });
  const order = await Order.findByIdAndUpdate(req.params.id, { paymentStatus: req.body.paymentStatus }, { returnDocument: 'after' }).populate('customer');
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  res.json(order);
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
app.listen(port, () => console.log(`StreetBite API listening on http://localhost:${port}`));
