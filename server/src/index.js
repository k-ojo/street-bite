import 'dotenv/config';
import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import morgan from 'morgan';
import { MenuItem, Customer, Order } from './models.js';

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(',') || true }));
app.use(express.json());
app.use(morgan('dev'));
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const cleanPhone = value => String(value || '').trim().replace(/[()\s-]/g, '');

app.get('/api/health', (req, res) => res.json({ ok: true, app: 'StreetBite API', version: '1.0.0' }));
app.get('/api/menu', asyncRoute(async (req, res) => {
  const filter = req.query.all === 'true' ? {} : { available: true };
  res.json(await MenuItem.find(filter).sort({ category: 1, name: 1 }));
}));
app.post('/api/menu', asyncRoute(async (req, res) => {
  const { name, price } = req.body;
  if (!name?.trim() || !Number.isFinite(Number(price)) || Number(price) < 0) return res.status(400).json({ message: 'A name and valid non-negative price are required.' });
  res.status(201).json(await MenuItem.create({ ...req.body, price: Number(price) }));
}));
app.patch('/api/menu/:id', asyncRoute(async (req, res) => {
  const item = await MenuItem.findByIdAndUpdate(req.params.id, req.body, { returnDocument: 'after', runValidators: true });
  if (!item) return res.status(404).json({ message: 'Menu item not found.' });
  res.json(item);
}));
app.delete('/api/menu/:id', asyncRoute(async (req, res) => {
  const item = await MenuItem.findByIdAndDelete(req.params.id);
  if (!item) return res.status(404).json({ message: 'Menu item not found.' });
  res.json({ ok: true });
}));

app.get('/api/customers', asyncRoute(async (req, res) => res.json(await Customer.find().sort({ updatedAt: -1 }).limit(200))));
app.post('/api/customers', asyncRoute(async (req, res) => {
  const { name } = req.body; const phone = cleanPhone(req.body.phone);
  if (!name?.trim() || !phone) return res.status(400).json({ message: 'Customer name and phone are required.' });
  const customer = await Customer.findOneAndUpdate({ phone }, { name: name.trim(), phone, address: req.body.address || '' }, { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true });
  res.status(201).json(customer);
}));

app.get('/api/orders', asyncRoute(async (req, res) => {
  const filter = req.query.status ? { status: req.query.status } : {};
  res.json(await Order.find(filter).populate('customer').sort({ createdAt: -1 }).limit(300));
}));
app.get('/api/orders/:id', asyncRoute(async (req, res) => {
  const order = await Order.findById(req.params.id).populate('customer');
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  res.json(order);
}));
app.post('/api/orders', asyncRoute(async (req, res) => {
  const { customer: customerInput, items, orderType = 'pickup' } = req.body;
  if (!customerInput?.name?.trim() || !cleanPhone(customerInput.phone)) return res.status(400).json({ message: 'Customer name and phone are required.' });
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ message: 'Add at least one item.' });
  const customer = await Customer.findOneAndUpdate(
    { phone: cleanPhone(customerInput.phone) },
    { name: customerInput.name.trim(), phone: cleanPhone(customerInput.phone), address: customerInput.address || '' },
    { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
  );
  const orderItems = [];
  for (const line of items) {
    const product = await MenuItem.findById(line.menuItem);
    if (!product || !product.available) return res.status(400).json({ message: `Menu item unavailable: ${line.name || 'selected item'}` });
    const quantity = Math.max(1, Math.floor(Number(line.quantity) || 1));
    orderItems.push({ menuItem: product._id, name: product.name, unitPrice: product.price, quantity, notes: line.notes || '' });
  }
  const total = orderItems.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const orderNumber = `SB-${Date.now().toString().slice(-8)}`;
  const order = await Order.create({ orderNumber, customer: customer._id, items: orderItems, total, source: req.body.source || 'phone', orderType, deliveryAddress: req.body.deliveryAddress || customer.address, paymentMethod: req.body.paymentMethod || 'unpaid', paymentStatus: req.body.paymentStatus || 'unpaid', notes: req.body.notes || '' });
  res.status(201).json(await order.populate('customer'));
}));
app.patch('/api/orders/:id/status', asyncRoute(async (req, res) => {
  const allowed = ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ message: 'Invalid order status.' });
  const order = await Order.findByIdAndUpdate(req.params.id, { status: req.body.status }, { returnDocument: 'after' }).populate('customer');
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  res.json(order);
}));
app.patch('/api/orders/:id/payment', asyncRoute(async (req, res) => {
  if (!['paid', 'unpaid'].includes(req.body.paymentStatus)) return res.status(400).json({ message: 'Invalid payment status.' });
  const order = await Order.findByIdAndUpdate(req.params.id, { paymentStatus: req.body.paymentStatus }, { returnDocument: 'after' }).populate('customer');
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  res.json(order);
}));
app.get('/api/reports/summary', asyncRoute(async (req, res) => {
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
app.listen(port, () => console.log(`StreetBite API listening on http://localhost:${port}`));
