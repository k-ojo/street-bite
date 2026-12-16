import crypto from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { User } from './models.js';

const scrypt = promisify(crypto.scrypt);
export const ROLES = ['owner', 'cashier', 'kitchen'];
export const MIN_PASSWORD = 8;

// JWT secret: required in production. In development a random one is used (sessions reset on restart).
let secret = process.env.JWT_SECRET;
if (!secret) {
  if (process.env.NODE_ENV === 'production') { console.error('JWT_SECRET is required in production.'); process.exit(1); }
  secret = crypto.randomBytes(32).toString('hex');
  console.warn('JWT_SECRET is not set: using a temporary secret. Staff will be signed out whenever the server restarts.');
} else if (secret.length < 32) {
  console.error('JWT_SECRET must be at least 32 characters.'); process.exit(1);
}
const TOKEN_TTL = process.env.TOKEN_TTL || '12h';

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
const DUMMY_HASH = await hashPassword('not-a-real-password');
export async function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored || DUMMY_HASH).split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(String(password), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected) && stored !== undefined && stored !== null;
}

export const signToken = user => jwt.sign({ sub: String(user._id), role: user.role, v: user.tokenVersion }, secret, { expiresIn: TOKEN_TTL });

export const publicUser = u => ({ id: String(u._id), name: u.name, username: u.username, role: u.role, active: u.active, createdAt: u.createdAt });

// Reads the bearer token and loads the user fresh from the database, so a deactivated
// account, a changed role or a reset password takes effect immediately.
async function loadUser(req) {
  const header = req.get('authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  let payload;
  try { payload = jwt.verify(header.slice(7), secret, { algorithms: ['HS256'] }); } catch { return null; }
  const user = await User.findById(payload.sub);
  if (!user || !user.active || user.tokenVersion !== payload.v) return null;
  return user;
}

// Attaches req.user when a valid token is present; never rejects.
export const optionalAuth = async (req, res, next) => { try { req.user = await loadUser(req); next(); } catch (e) { next(e); } };

// Rejects with 401 (not signed in) or 403 (signed in, wrong role).
export const requireRole = (...roles) => async (req, res, next) => {
  try {
    const user = req.user ?? await loadUser(req);
    if (!user) return res.status(401).json({ message: 'Please sign in.' });
    if (!roles.includes(user.role)) return res.status(403).json({ message: 'Your role is not allowed to do that.' });
    req.user = user; next();
  } catch (e) { next(e); }
};

// Small in-memory limiter for login attempts: 10 failures per 15 minutes per IP + username.
const attempts = new Map();
const WINDOW = 15 * 60 * 1000, MAX_FAILS = 10;
export const loginLimiter = {
  key: (req, username) => `${req.ip}|${username}`,
  blocked(key) { const a = attempts.get(key); if (!a) return false; if (Date.now() - a.first > WINDOW) { attempts.delete(key); return false; } return a.count >= MAX_FAILS; },
  fail(key) { const a = attempts.get(key); if (!a || Date.now() - a.first > WINDOW) attempts.set(key, { count: 1, first: Date.now() }); else a.count++; },
  clear(key) { attempts.delete(key); }
};
setInterval(() => { for (const [k, a] of attempts) if (Date.now() - a.first > WINDOW) attempts.delete(k); }, WINDOW).unref();

// Creates the first owner from OWNER_USERNAME / OWNER_PASSWORD when no users exist yet.
export async function bootstrapOwner() {
  if (await User.estimatedDocumentCount() > 0) return;
  const { OWNER_USERNAME: username, OWNER_PASSWORD: password } = process.env;
  if (!username || !password) { console.warn('No staff accounts exist. Set OWNER_USERNAME and OWNER_PASSWORD in server/.env and restart to create the first owner.'); return; }
  if (password.length < MIN_PASSWORD) { console.error(`OWNER_PASSWORD must be at least ${MIN_PASSWORD} characters.`); return; }
  await User.create({ name: process.env.OWNER_NAME || 'Owner', username: username.trim().toLowerCase(), passwordHash: await hashPassword(password), role: 'owner' });
  console.log(`Created owner account "${username.trim().toLowerCase()}". You can remove OWNER_PASSWORD from .env now.`);
}
