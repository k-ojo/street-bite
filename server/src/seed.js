import 'dotenv/config';
import mongoose from 'mongoose';
import { MenuItem } from './models.js';
await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/streetbite');
const menu = [
  ['Jollof rice with chicken', 'Smoky jollof served with grilled chicken.', 'Meals', 65],
  ['Fried rice with chicken', 'Fried rice, vegetables and chicken.', 'Meals', 65],
  ['Waakye', 'Waakye with spaghetti, gari and stew.', 'Meals', 50],
  ['Beef burger', 'Beef patty, lettuce and house sauce.', 'Fast food', 55],
  ['Chicken sandwich', 'Grilled chicken sandwich.', 'Fast food', 45],
  ['Bottled water', '500ml bottled water.', 'Drinks', 8],
  ['Sobolo', 'Chilled hibiscus drink.', 'Drinks', 12]
].map(([name, description, category, price]) => ({ name, description, category, price, available: true }));
for (const item of menu) await MenuItem.updateOne({ name: item.name }, { $set: item }, { upsert: true });
console.log(`Seeded ${menu.length} StreetBite sample menu items.`);
await mongoose.disconnect();
