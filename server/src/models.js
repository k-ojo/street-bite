import mongoose from 'mongoose';

const menuItemSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  description: { type: String, default: '' },
  category: { type: String, default: 'Meals' },
  price: { type: Number, required: true, min: 0 },
  available: { type: Boolean, default: true },
  imageUrl: { type: String, default: '' }
}, { timestamps: true });

const customerSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  phone: { type: String, required: true, trim: true, index: true },
  address: { type: String, default: '' }
}, { timestamps: true });
customerSchema.index({ phone: 1 }, { unique: true });

const orderSchema = new mongoose.Schema({
  orderNumber: { type: String, unique: true },
  source: { type: String, enum: ['phone', 'walk-in', 'online'], default: 'phone' },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
  items: [{ menuItem: { type: mongoose.Schema.Types.ObjectId, ref: 'MenuItem' }, name: String, unitPrice: Number, quantity: Number, notes: String }],
  orderType: { type: String, enum: ['pickup', 'delivery'], default: 'pickup' },
  deliveryAddress: { type: String, default: '' },
  paymentMethod: { type: String, enum: ['cash', 'momo', 'card', 'split', 'unpaid'], default: 'unpaid' }, // 'split' = more than one method
  paymentStatus: { type: String, enum: ['unpaid', 'partial', 'paid'], default: 'unpaid' },
  // Every amount actually received, in GHS. An order can be paid in several parts (part MoMo, part cash).
  payments: { type: [{ method: { type: String, enum: ['cash', 'momo', 'card'], required: true }, amount: { type: Number, required: true, min: 0 }, reference: String, at: { type: Date, default: Date.now }, by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' } }], default: [] },
  // Amount asked for in each Paystack attempt, so a part-payment is checked against what was requested, not the full total.
  paymentAttempts: { type: [{ reference: String, amount: Number }], default: [] },
  status: { type: String, enum: ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'], default: 'pending' },
  paymentReferences: { type: [String], index: true },  // every Paystack attempt for this order
  paidAt: { type: Date },
  notes: { type: String, default: '' },
  total: { type: Number, required: true, min: 0 }
}, { timestamps: true });

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  username: { type: String, required: true, trim: true, lowercase: true, unique: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['owner', 'cashier', 'kitchen'], required: true },
  active: { type: Boolean, default: true },
  tokenVersion: { type: Number, default: 0 } // bump to sign the user out everywhere
}, { timestamps: true });

export const User = mongoose.model('User', userSchema);
export const MenuItem = mongoose.model('MenuItem', menuItemSchema);
export const Customer = mongoose.model('Customer', customerSchema);
export const Order = mongoose.model('Order', orderSchema);
