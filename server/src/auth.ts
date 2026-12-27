import { randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb, hashPassword, verifyPassword } from './db.js';
import { CITY_DEFAULTS, normalizeAllergens, normalizeCity, normalizeDiet } from './constants.js';
import type { Diet, UserProfile } from './types.js';

interface UserRow {
  id: string;
  email: string | null;
  password_hash: string | null;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: string;
  allergens: string;
  budget: number;
  is_eval: number;
  created_at: string;
}

function rowToUser(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: normalizeDiet(row.diet),
    allergens: JSON.parse(row.allergens || '[]') as string[],
    budget: row.budget,
    is_eval: row.is_eval === 1,
    created_at: row.created_at,
  };
}

export function issueTokenForUser(userId: string): string {
  const db = getDb();
  const token = `twg_${randomBytes(24).toString('hex')}`;
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000); // 30 days
  db.prepare(`
    INSERT INTO tokens (token, user_id, created_at, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(token, userId, now.toISOString(), expires.toISOString());
  return token;
}

export function getUserByToken(token: string): UserProfile | null {
  if (!token) return null;
  const db = getDb();
  const row = db
    .prepare(`
      SELECT u.*
      FROM tokens t
      JOIN users u ON u.id = t.user_id
      WHERE t.token = ? AND t.expires_at > ?
    `)
    .get(token, new Date().toISOString()) as UserRow | undefined;
  return row ? rowToUser(row) : null;
}

export function getUserById(userId: string): UserProfile | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  return row ? rowToUser(row) : null;
}

export function createUser(input: {
  email?: string | null;
  password?: string | null;
  name?: string;
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: string;
  allergens?: string[];
  budget?: number;
  is_eval?: boolean;
}): { user: UserProfile; token: string } {
  const db = getDb();
  const city = normalizeCity(input.city);
  const cityDef = CITY_DEFAULTS[city] ?? CITY_DEFAULTS['Bengaluru'];
  const id = `usr_${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const diet: Diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const budget = typeof input.budget === 'number' && input.budget > 0 ? Math.round(input.budget) : 500;
  const address = input.address?.trim() || cityDef.address;
  const lat = typeof input.lat === 'number' ? input.lat : cityDef.lat;
  const lng = typeof input.lng === 'number' ? input.lng : cityDef.lng;
  const name = input.name?.trim() || (input.is_eval ? `Eval User (${city})` : 'Twiggy User');
  const passwordHash = input.password ? hashPassword(input.password) : null;

  db.prepare(`
    INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.email ? input.email.trim().toLowerCase() : null,
    passwordHash,
    name,
    city,
    address,
    lat,
    lng,
    diet,
    JSON.stringify(allergens),
    budget,
    input.is_eval ? 1 : 0,
    now
  );

  const user = getUserById(id)!;
  const token = issueTokenForUser(id);
  return { user, token };
}

export function loginUser(email: string, password: string): { user: UserProfile; token: string } | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(email.trim().toLowerCase()) as UserRow | undefined;
  if (!row || !row.password_hash) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  const user = rowToUser(row);
  const token = issueTokenForUser(user.id);
  return { user, token };
}

export function updateUserProfile(
  userId: string,
  updates: {
    name?: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }
): UserProfile {
  const db = getDb();
  const current = getUserById(userId);
  if (!current) throw new Error('User not found');

  const nextCity = updates.city ? normalizeCity(updates.city) : current.city;
  const cityChanged = nextCity !== current.city;
  const cityDef = CITY_DEFAULTS[nextCity] ?? CITY_DEFAULTS['Bengaluru'];

  const nextName = updates.name?.trim() || current.name;
  const nextAddress =
    updates.address?.trim() || (cityChanged ? cityDef.address : current.address);
  const nextLat = cityChanged ? cityDef.lat : current.lat;
  const nextLng = cityChanged ? cityDef.lng : current.lng;
  const nextDiet = updates.diet ? normalizeDiet(updates.diet) : current.diet;
  const nextAllergens =
    updates.allergens !== undefined ? normalizeAllergens(updates.allergens) : current.allergens;
  const nextBudget =
    typeof updates.budget === 'number' && updates.budget > 0
      ? Math.round(updates.budget)
      : current.budget;

  db.prepare(`
    UPDATE users
    SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens = ?, budget = ?
    WHERE id = ?
  `).run(
    nextName,
    nextCity,
    nextAddress,
    nextLat,
    nextLng,
    nextDiet,
    JSON.stringify(nextAllergens),
    nextBudget,
    userId
  );

  return getUserById(userId)!;
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  // Also support ?token= query param for EventSource (SSE) endpoints
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  token?: string;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing Authorization: Bearer <token>' });
    return;
  }
  const user = getUserByToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired bearer token' });
    return;
  }
  req.user = user;
  req.token = token;
  next();
}
