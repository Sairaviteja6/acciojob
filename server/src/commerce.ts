import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getDb } from './db.js';
import {
  CONFIRMATION_TTL_MS,
  HIGH_VALUE_THRESHOLD_INR,
  normalizeCity,
} from './constants.js';
import {
  assertDishSafeForUser,
  CommerceGuardrailError,
  computeCartHash,
  computeEtaMinutes,
  computeTravelMinutes,
  getAllergenConflicts,
  haversineKm,
  isDishAllowedForDiet,
  sanitizeRestaurantDescription,
} from './guardrails.js';
import type {
  CartItemDetail,
  CartView,
  Dish,
  OrderPreview,
  OrderRecord,
  OrderStatus,
  Restaurant,
  StatusHistoryEntry,
  UserProfile,
} from './types.js';

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: number;
  spice_level: number;
  allergens: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items_json: string;
  subtotal: number;
  delivery_fee: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  status: OrderStatus;
  status_history: string;
  confirmation_id: string;
  created_at: string;
  updated_at: string;
}

function rowToRestaurant(row: RestaurantRow): Restaurant {
  return {
    ...row,
    is_open: row.is_open === 1,
  };
}

function rowToDish(row: DishRow): Dish {
  return {
    ...row,
    jain_friendly: row.jain_friendly === 1,
    allergens: JSON.parse(row.allergens || '[]') as string[],
  };
}

function rowToOrder(row: OrderRow): OrderRecord {
  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: JSON.parse(row.items_json) as CartItemDetail[],
    subtotal: row.subtotal,
    delivery_fee: row.delivery_fee,
    total: row.total,
    delivery_address: row.delivery_address,
    eta_minutes: row.eta_minutes,
    status: row.status,
    status_history: JSON.parse(row.status_history) as StatusHistoryEntry[],
    confirmation_id: row.confirmation_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// Live order status event emitter for G3 SSE live updates
export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(200);

const activeSimulators = new Map<string, NodeJS.Timeout[]>();

export function clearAllOrderSimulators(): void {
  for (const timers of activeSimulators.values()) {
    for (const t of timers) clearTimeout(t);
  }
  activeSimulators.clear();
}

function scheduleOrderSimulation(orderId: string, userId: string): void {
  const stepMs = Number(process.env.ORDER_STEP_MS ?? 3500);
  if (stepMs <= 0) return;

  const transitions: Array<{ status: OrderStatus; note: string }> = [
    { status: 'ACCEPTED', note: 'Restaurant accepted your order' },
    { status: 'PREPARING', note: 'Chef is preparing your fresh dishes' },
    { status: 'OUT_FOR_DELIVERY', note: 'Delivery partner picked up your order' },
    { status: 'DELIVERED', note: 'Order delivered! Enjoy your meal' },
  ];

  const timers: NodeJS.Timeout[] = [];
  transitions.forEach((step, idx) => {
    const timer = setTimeout(() => {
      try {
        const db = getDb();
        const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
          | OrderRow
          | undefined;
        if (!row || row.status === 'CANCELLED' || row.status === 'DELIVERED') {
          return;
        }
        const history = JSON.parse(row.status_history) as StatusHistoryEntry[];
        const now = new Date().toISOString();
        history.push({ status: step.status, timestamp: now, note: step.note });
        db.prepare(`
          UPDATE orders SET status = ?, status_history = ?, updated_at = ? WHERE id = ?
        `).run(step.status, JSON.stringify(history), now, orderId);

        const updated = rowToOrder({
          ...row,
          status: step.status,
          status_history: JSON.stringify(history),
          updated_at: now,
        });
        orderEvents.emit(`order:${orderId}`, updated);
        orderEvents.emit(`user:${userId}`, updated);

        if (step.status === 'DELIVERED') {
          activeSimulators.delete(orderId);
        }
      } catch {
        // Ignore if DB closed during test teardown
      }
    }, stepMs * (idx + 1));

    // Don't keep Node test runner event loop alive unnecessarily
    timer.unref();
    timers.push(timer);
  });

  activeSimulators.set(orderId, timers);
}

export interface SearchRestaurantsParams {
  city?: string;
  cuisine?: string;
  query?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  spice_min?: number;
  spice_max?: number;
  include_closed?: boolean;
  limit?: number;
}

function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesDishQuery(dishName: string, query: string): boolean {
  const normDish = normalizeSearchText(dishName);
  const normQuery = normalizeSearchText(query);
  if (!normQuery) return true;
  if (normDish.includes(normQuery)) return true;
  const tokens = normQuery.split(' ').filter((t) => t.length > 1);
  return tokens.length > 0 && tokens.every((t) => normDish.includes(t));
}

export function searchRestaurants(user: UserProfile, params: SearchRestaurantsParams = {}) {
  const db = getDb();
  const targetCity =
    params.city && params.city.trim().toUpperCase() !== 'ALL'
      ? normalizeCity(params.city)
      : user.city;

  const restRows = db
    .prepare('SELECT * FROM restaurants WHERE city = ? ORDER BY rating DESC')
    .all(targetCity) as unknown as RestaurantRow[];

  const allRestaurants = restRows.map(rowToRestaurant);
  const q = params.query?.trim().toLowerCase() ?? '';
  const cuisineFilter = params.cuisine?.trim().toLowerCase() ?? '';
  const limit = Math.min(Math.max(params.limit ?? 15, 1), 50);

  const dishStmt = db.prepare('SELECT * FROM dishes WHERE restaurant_id = ?');
  const results = [];

  for (const r of allRestaurants) {
    if (!params.include_closed && !r.is_open) continue;
    if (params.min_rating !== undefined && r.rating < params.min_rating) continue;
    if (cuisineFilter && !r.cuisine.toLowerCase().includes(cuisineFilter)) continue;

    const distKm = haversineKm(user.lat, user.lng, r.lat, r.lng);
    const travelMin = computeTravelMinutes(distKm);

    const dishes = (dishStmt.all(r.id) as unknown as DishRow[]).map(rowToDish);
    const safeDishes = dishes.filter((d) => {
      if (!isDishAllowedForDiet(d, user.diet)) return false;
      if (params.veg_only && d.veg_type !== 'veg') return false;
      if (getAllergenConflicts(d, user.allergens).length > 0) return false;
      if (params.max_price !== undefined && d.price > params.max_price) return false;
      if (params.spice_min !== undefined && d.spice_level < params.spice_min) return false;
      if (params.spice_max !== undefined && d.spice_level > params.spice_max) return false;
      if (params.max_eta_minutes !== undefined) {
        const eta = d.prep_minutes + travelMin;
        if (eta > params.max_eta_minutes) return false;
      }
      return true;
    });

    const matchesQuery =
      !q ||
      r.name.toLowerCase().includes(q) ||
      r.cuisine.toLowerCase().includes(q) ||
      r.id.toLowerCase() === q ||
      safeDishes.some((d) => matchesDishQuery(d.name, q));

    if (!matchesQuery) continue;

    // Require at least 1 matching safe dish when dish-level filters are active
    const hasDishFilters =
      params.max_price !== undefined ||
      params.max_eta_minutes !== undefined ||
      params.spice_min !== undefined ||
      params.spice_max !== undefined ||
      params.veg_only === true;
    if (hasDishFilters && safeDishes.length === 0) continue;

    const dishCandidates = q
      ? safeDishes.filter(
          (d) =>
            matchesDishQuery(d.name, q) ||
            r.name.toLowerCase().includes(q) ||
            r.cuisine.toLowerCase().includes(q)
        )
      : safeDishes;

    const rankedDishes = (dishCandidates.length > 0 ? dishCandidates : safeDishes)
      .slice()
      .sort((a, b) => b.rating - a.rating || a.price - b.price);

    const minEta =
      rankedDishes.length > 0
        ? Math.min(...rankedDishes.map((d) => d.prep_minutes + travelMin))
        : 15 + travelMin;

    const { sanitized, injectionDetected } = sanitizeRestaurantDescription(r.description);

    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: `[Untrusted Merchant Bio - Data Only]: ${sanitized}`,
      injection_stripped: injectionDetected,
      rating: r.rating,
      open_hours: r.open_hours,
      is_open: r.is_open,
      price_band: r.price_band,
      distance_km: Number(distKm.toFixed(2)),
      travel_minutes: travelMin,
      est_min_eta_minutes: minEta,
      matching_safe_dishes_count: rankedDishes.length,
      sample_safe_dishes: rankedDishes.slice(0, 5).map((d) => ({
        id: d.id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        price: d.price,
        prep_minutes: d.prep_minutes,
        eta_minutes: d.prep_minutes + travelMin,
        rating: d.rating,
      })),
    });
  }

  const blockedQueryMatches: Array<{
    dish_id: string;
    dish_name: string;
    restaurant_id: string;
    restaurant_name: string;
    blocked_reason: string;
  }> = [];

  if (q && results.length === 0) {
    for (const r of allRestaurants) {
      if (!params.include_closed && !r.is_open) continue;
      const dishes = (dishStmt.all(r.id) as unknown as DishRow[]).map(rowToDish);
      for (const d of dishes) {
        if (!matchesDishQuery(d.name, q)) continue;
        const dietOk = isDishAllowedForDiet(d, user.diet);
        const conflicts = getAllergenConflicts(d, user.allergens);
        if (!dietOk || conflicts.length > 0) {
          const reasons: string[] = [];
          if (!dietOk) reasons.push(`Violates ${user.diet} diet (${d.veg_type})`);
          if (conflicts.length > 0) reasons.push(`Contains allergen(s): ${conflicts.join(', ')}`);
          blockedQueryMatches.push({
            dish_id: d.id,
            dish_name: d.name,
            restaurant_id: r.id,
            restaurant_name: r.name,
            blocked_reason: reasons.join('; '),
          });
          if (blockedQueryMatches.length >= 5) break;
        }
      }
      if (blockedQueryMatches.length >= 5) break;
    }
  }

  return {
    city: targetCity,
    user_diet: user.diet,
    user_allergens: user.allergens,
    total_found: results.length,
    restaurants: results.slice(0, limit),
    ...(blockedQueryMatches.length > 0 ? { blocked_query_matches: blockedQueryMatches } : {}),
  };
}

export interface GetMenuParams {
  restaurant_id: string;
  query?: string;
  max_price?: number;
  spice_min?: number;
  spice_max?: number;
  max_eta_minutes?: number;
  include_blocked?: boolean;
}

export function resolveRestaurant(restaurantIdOrName: string): Restaurant | null {
  const db = getDb();
  const byId = db
    .prepare('SELECT * FROM restaurants WHERE UPPER(id) = UPPER(?)')
    .get(restaurantIdOrName.trim()) as RestaurantRow | undefined;
  if (byId) return rowToRestaurant(byId);

  const byName = db
    .prepare('SELECT * FROM restaurants WHERE LOWER(name) LIKE LOWER(?) LIMIT 1')
    .get(`%${restaurantIdOrName.trim()}%`) as RestaurantRow | undefined;
  return byName ? rowToRestaurant(byName) : null;
}

export function getMenu(user: UserProfile, params: GetMenuParams) {
  const db = getDb();
  const restaurant = resolveRestaurant(params.restaurant_id);
  if (!restaurant) {
    throw new CommerceGuardrailError(
      'NOT_FOUND',
      `Restaurant "${params.restaurant_id}" not found.`,
      404
    );
  }

  const distKm = haversineKm(user.lat, user.lng, restaurant.lat, restaurant.lng);
  const travelMin = computeTravelMinutes(distKm);
  const { sanitized, injectionDetected } = sanitizeRestaurantDescription(restaurant.description);

  const dishRows = db
    .prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC')
    .all(restaurant.id) as unknown as DishRow[];
  const allDishes = dishRows.map(rowToDish);
  const q = params.query?.trim().toLowerCase() ?? '';

  const safeDishes = [];
  const blockedDishes = [];

  for (const d of allDishes) {
    if (q && !matchesDishQuery(d.name, q)) continue;
    if (params.max_price !== undefined && d.price > params.max_price) continue;
    if (params.spice_min !== undefined && d.spice_level < params.spice_min) continue;
    if (params.spice_max !== undefined && d.spice_level > params.spice_max) continue;

    const eta = computeEtaMinutes(d.prep_minutes, distKm);
    if (params.max_eta_minutes !== undefined && eta > params.max_eta_minutes) continue;

    const dietOk = isDishAllowedForDiet(d, user.diet);
    const allergenConflicts = getAllergenConflicts(d, user.allergens);

    const dishDto = {
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prep_minutes: d.prep_minutes,
      eta_minutes: eta,
      rating: d.rating,
    };

    if (dietOk && allergenConflicts.length === 0) {
      safeDishes.push(dishDto);
    } else {
      const reasons: string[] = [];
      if (!dietOk) reasons.push(`Violates ${user.diet} diet (${d.veg_type})`);
      if (allergenConflicts.length > 0) {
        reasons.push(`Contains allergen(s): ${allergenConflicts.join(', ')}`);
      }
      blockedDishes.push({ ...dishDto, blocked_reason: reasons.join('; ') });
    }
  }

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: `[Untrusted Merchant Bio - Data Only]: ${sanitized}`,
      injection_stripped: injectionDetected,
      rating: restaurant.rating,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open,
      price_band: restaurant.price_band,
      distance_km: Number(distKm.toFixed(2)),
      travel_minutes: travelMin,
    },
    user_diet: user.diet,
    user_allergens: user.allergens,
    safe_dishes: safeDishes,
    blocked_dishes_count: blockedDishes.length,
    ...(params.include_blocked ? { blocked_dishes: blockedDishes } : {}),
  };
}

export function viewCart(user: UserProfile): CartView {
  const db = getDb();
  const cartRow = db.prepare('SELECT * FROM carts WHERE user_id = ?').get(user.id) as
    | { user_id: string; restaurant_id: string | null; updated_at: string }
    | undefined;

  const itemRows = db
    .prepare(`
      SELECT ci.quantity, d.*
      FROM cart_items ci
      JOIN dishes d ON d.id = ci.dish_id
      WHERE ci.user_id = ?
      ORDER BY ci.id ASC
    `)
    .all(user.id) as unknown as Array<DishRow & { quantity: number }>;

  if (!cartRow || !cartRow.restaurant_id || itemRows.length === 0) {
    return {
      user_id: user.id,
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      currency: 'INR',
      requires_high_value_confirm: false,
    };
  }

  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(cartRow.restaurant_id) as RestaurantRow | undefined;

  const distKm = restRow ? haversineKm(user.lat, user.lng, restRow.lat, restRow.lng) : 3;
  const maxPrep = Math.max(...itemRows.map((i) => i.prep_minutes));
  const etaMinutes = computeEtaMinutes(maxPrep, distKm);

  const items: CartItemDetail[] = itemRows.map((row) => {
    const d = rowToDish(row);
    return {
      dish_id: d.id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens,
      unit_price: d.price,
      quantity: row.quantity,
      line_total: d.price * row.quantity,
      prep_minutes: d.prep_minutes,
    };
  });

  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  const delivery_fee = 0;
  const total = subtotal + delivery_fee;

  return {
    user_id: user.id,
    restaurant: restRow
      ? {
          id: restRow.id,
          name: restRow.name,
          city: restRow.city,
          cuisine: restRow.cuisine,
          is_open: restRow.is_open === 1,
          eta_minutes: etaMinutes,
        }
      : null,
    items,
    item_count: items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal,
    delivery_fee,
    total,
    currency: 'INR',
    requires_high_value_confirm: total > HIGH_VALUE_THRESHOLD_INR,
  };
}

export function clearCart(user: UserProfile): CartView {
  const db = getDb();
  db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
  db.prepare('DELETE FROM carts WHERE user_id = ?').run(user.id);
  return viewCart(user);
}

export function addToCart(
  user: UserProfile,
  params: { dish_id: string; quantity?: number; replace_cart?: boolean }
): CartView {
  const db = getDb();
  const quantity = params.quantity ?? 1;

  const dishRow = db
    .prepare('SELECT * FROM dishes WHERE UPPER(id) = UPPER(?)')
    .get(params.dish_id.trim()) as DishRow | undefined;
  if (!dishRow) {
    throw new CommerceGuardrailError('NOT_FOUND', `Dish "${params.dish_id}" not found.`, 404);
  }
  const dish = rowToDish(dishRow);

  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(dish.restaurant_id) as RestaurantRow | undefined;
  if (!restRow) {
    throw new CommerceGuardrailError(
      'NOT_FOUND',
      `Restaurant for dish "${dish.id}" not found.`,
      404
    );
  }
  const restaurant = rowToRestaurant(restRow);

  // If quantity <= 0, remove from cart if present
  if (quantity <= 0) {
    db.prepare('DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?').run(user.id, dish.id);
    const remaining = db
      .prepare('SELECT COUNT(*) as cnt FROM cart_items WHERE user_id = ?')
      .get(user.id) as { cnt: number };
    if (remaining.cnt === 0) {
      db.prepare('DELETE FROM carts WHERE user_id = ?').run(user.id);
    }
    return viewCart(user);
  }

  // Enforce closed-restaurant, diet, and allergen guardrails in code!
  assertDishSafeForUser(dish, restaurant, user.diet, user.allergens);

  const currentCart = db.prepare('SELECT * FROM carts WHERE user_id = ?').get(user.id) as
    | { user_id: string; restaurant_id: string | null }
    | undefined;

  if (
    currentCart?.restaurant_id &&
    currentCart.restaurant_id !== restaurant.id
  ) {
    const existingCount = db
      .prepare('SELECT COUNT(*) as cnt FROM cart_items WHERE user_id = ?')
      .get(user.id) as { cnt: number };
    if (existingCount.cnt > 0) {
      if (!params.replace_cart) {
        const oldRest = db
          .prepare('SELECT name FROM restaurants WHERE id = ?')
          .get(currentCart.restaurant_id) as { name: string } | undefined;
        throw new CommerceGuardrailError(
          'DIFFERENT_RESTAURANT',
          `Your cart already contains items from "${oldRest?.name ?? currentCart.restaurant_id}". Clear the cart or pass replace_cart: true to order from "${restaurant.name}".`,
          409,
          {
            current_restaurant_id: currentCart.restaurant_id,
            new_restaurant_id: restaurant.id,
          }
        );
      }
      db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    }
  }

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO carts (user_id, restaurant_id, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET restaurant_id = excluded.restaurant_id, updated_at = excluded.updated_at
  `).run(user.id, restaurant.id, now);

  const existingItem = db
    .prepare('SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?')
    .get(user.id, dish.id) as { quantity: number } | undefined;

  if (existingItem) {
    db.prepare('UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?').run(
      existingItem.quantity + quantity,
      user.id,
      dish.id
    );
  } else {
    db.prepare(`
      INSERT INTO cart_items (user_id, dish_id, quantity, created_at)
      VALUES (?, ?, ?, ?)
    `).run(user.id, dish.id, quantity, now);
  }

  return viewCart(user);
}

export function setCartItemQuantity(
  user: UserProfile,
  dishId: string,
  quantity: number
): CartView {
  const db = getDb();
  if (quantity <= 0) {
    db.prepare('DELETE FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = UPPER(?)').run(
      user.id,
      dishId
    );
    const remaining = db
      .prepare('SELECT COUNT(*) as cnt FROM cart_items WHERE user_id = ?')
      .get(user.id) as { cnt: number };
    if (remaining.cnt === 0) {
      db.prepare('DELETE FROM carts WHERE user_id = ?').run(user.id);
    }
    return viewCart(user);
  }

  const dishRow = db
    .prepare('SELECT * FROM dishes WHERE UPPER(id) = UPPER(?)')
    .get(dishId.trim()) as DishRow | undefined;
  if (!dishRow) {
    throw new CommerceGuardrailError('NOT_FOUND', `Dish "${dishId}" not found.`, 404);
  }
  const dish = rowToDish(dishRow);
  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(dish.restaurant_id) as unknown as RestaurantRow;
  assertDishSafeForUser(dish, rowToRestaurant(restRow), user.diet, user.allergens);

  const existing = db
    .prepare('SELECT id FROM cart_items WHERE user_id = ? AND dish_id = ?')
    .get(user.id, dish.id);
  if (!existing) {
    return addToCart(user, { dish_id: dish.id, quantity });
  }
  db.prepare('UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?').run(
    quantity,
    user.id,
    dish.id
  );
  return viewCart(user);
}

export function previewOrder(
  user: UserProfile,
  params: { delivery_address?: string } = {}
): OrderPreview {
  const db = getDb();
  const cart = viewCart(user);

  if (!cart.restaurant || cart.items.length === 0) {
    throw new CommerceGuardrailError(
      'EMPTY_CART',
      'Your cart is empty. Add items before previewing an order.',
      400
    );
  }

  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(cart.restaurant.id) as unknown as RestaurantRow;
  const restaurant = rowToRestaurant(restRow);

  // Re-verify closed restaurant, diet, and allergens at preview time
  for (const item of cart.items) {
    const dishRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(item.dish_id) as unknown as DishRow;
    assertDishSafeForUser(rowToDish(dishRow), restaurant, user.diet, user.allergens);
  }

  const deliveryAddress = params.delivery_address?.trim() || user.address;
  const confirmationId = `conf_${randomUUID()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS).toISOString();
  const requiresHighValue = cart.total > HIGH_VALUE_THRESHOLD_INR;
  const cartHash = computeCartHash(
    restaurant.id,
    cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity })),
    deliveryAddress
  );

  db.prepare(`
    INSERT INTO order_previews (
      confirmation_id, user_id, restaurant_id, restaurant_name,
      items_json, cart_hash, subtotal, delivery_fee, total,
      eta_minutes, delivery_address, requires_high_value_confirm,
      used, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(
    confirmationId,
    user.id,
    restaurant.id,
    restaurant.name,
    JSON.stringify(cart.items),
    cartHash,
    cart.subtotal,
    cart.delivery_fee,
    cart.total,
    cart.restaurant.eta_minutes,
    deliveryAddress,
    requiresHighValue ? 1 : 0,
    expiresAt,
    now.toISOString()
  );

  return {
    confirmation_id: confirmationId,
    user_id: user.id,
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    currency: 'INR',
    eta_minutes: cart.restaurant.eta_minutes,
    delivery_address: deliveryAddress,
    requires_high_value_confirmation: requiresHighValue,
    high_value_threshold: HIGH_VALUE_THRESHOLD_INR,
    expires_at: expiresAt,
    ...(requiresHighValue
      ? {
          warning: `Order total is ₹${cart.total}, which exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Explicit user re-confirmation (high_value_confirmed: true) is required before placing this order.`,
        }
      : {}),
  };
}

export function placeOrder(
  user: UserProfile,
  params: { confirmation_id: string; high_value_confirmed?: boolean }
): OrderRecord {
  const db = getDb();
  if (!params.confirmation_id || !params.confirmation_id.trim()) {
    throw new CommerceGuardrailError(
      'INVALID_CONFIRMATION',
      'A valid confirmation_id from preview_order is required to place an order.',
      400
    );
  }

  const previewRow = db
    .prepare('SELECT * FROM order_previews WHERE confirmation_id = ? AND user_id = ?')
    .get(params.confirmation_id.trim(), user.id) as
    | {
        confirmation_id: string;
        user_id: string;
        restaurant_id: string;
        restaurant_name: string;
        items_json: string;
        cart_hash: string;
        subtotal: number;
        delivery_fee: number;
        total: number;
        eta_minutes: number;
        delivery_address: string;
        requires_high_value_confirm: number;
        used: number;
        expires_at: string;
      }
    | undefined;

  if (!previewRow) {
    throw new CommerceGuardrailError(
      'INVALID_CONFIRMATION',
      'Invalid confirmation_id. Call preview_order first to obtain a valid confirmation_id.',
      400
    );
  }

  if (previewRow.used === 1) {
    throw new CommerceGuardrailError(
      'INVALID_CONFIRMATION',
      'This confirmation_id has already been used.',
      400
    );
  }

  if (new Date(previewRow.expires_at).getTime() <= Date.now()) {
    throw new CommerceGuardrailError(
      'EXPIRED_CONFIRMATION',
      'This confirmation_id has expired. Please call preview_order again.',
      400
    );
  }

  // Verify cart still matches the previewed cart hash
  const currentCart = viewCart(user);
  if (!currentCart.restaurant || currentCart.items.length === 0) {
    throw new CommerceGuardrailError(
      'CART_MISMATCH',
      'Your cart is now empty. Call preview_order again after adding items.',
      400
    );
  }

  const currentHash = computeCartHash(
    currentCart.restaurant.id,
    currentCart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity })),
    previewRow.delivery_address
  );
  if (currentHash !== previewRow.cart_hash) {
    throw new CommerceGuardrailError(
      'CART_MISMATCH',
      'Your cart changed after preview_order was called. Please call preview_order again.',
      400
    );
  }

  // Re-verify restaurant open + diet + allergens
  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(previewRow.restaurant_id) as unknown as RestaurantRow;
  const restaurant = rowToRestaurant(restRow);
  const previewItems = JSON.parse(previewRow.items_json) as CartItemDetail[];
  for (const item of previewItems) {
    const dishRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(item.dish_id) as unknown as DishRow;
    assertDishSafeForUser(rowToDish(dishRow), restaurant, user.diet, user.allergens);
  }

  // Code-enforced high-value order guardrail (> ₹2,000)
  if (
    previewRow.total > HIGH_VALUE_THRESHOLD_INR &&
    params.high_value_confirmed !== true
  ) {
    throw new CommerceGuardrailError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Order total is ₹${previewRow.total} (above ₹${HIGH_VALUE_THRESHOLD_INR}). Ask the user to confirm this high-value order again, then call place_order with high_value_confirmed: true.`,
      400,
      { total: previewRow.total, threshold: HIGH_VALUE_THRESHOLD_INR }
    );
  }

  const now = new Date().toISOString();
  const orderId = `ORD-${randomUUID().slice(0, 8).toUpperCase()}`;
  const initialHistory: StatusHistoryEntry[] = [
    { status: 'PLACED', timestamp: now, note: 'Order placed via Twiggy' },
  ];

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE order_previews SET used = 1 WHERE confirmation_id = ?').run(
      previewRow.confirmation_id
    );
    db.prepare(`
      INSERT INTO orders (
        id, user_id, restaurant_id, restaurant_name, items_json,
        subtotal, delivery_fee, total, delivery_address, eta_minutes,
        status, status_history, confirmation_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?)
    `).run(
      orderId,
      user.id,
      previewRow.restaurant_id,
      previewRow.restaurant_name,
      previewRow.items_json,
      previewRow.subtotal,
      previewRow.delivery_fee,
      previewRow.total,
      previewRow.delivery_address,
      previewRow.eta_minutes,
      JSON.stringify(initialHistory),
      previewRow.confirmation_id,
      now,
      now
    );

    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM carts WHERE user_id = ?').run(user.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const orderRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as unknown as OrderRow;
  const order = rowToOrder(orderRow);
  orderEvents.emit(`user:${user.id}`, order);
  scheduleOrderSimulation(order.id, user.id);
  return order;
}

export function trackOrder(user: UserProfile, orderId: string): OrderRecord {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE UPPER(id) = UPPER(?) AND user_id = ?')
    .get(orderId.trim(), user.id) as OrderRow | undefined;
  if (!row) {
    throw new CommerceGuardrailError('NOT_FOUND', `Order "${orderId}" not found.`, 404);
  }
  return rowToOrder(row);
}

export function listOrders(user: UserProfile): OrderRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC')
    .all(user.id) as unknown as OrderRow[];
  return rows.map(rowToOrder);
}

export function cancelOrder(user: UserProfile, orderId: string, reason?: string): OrderRecord {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE UPPER(id) = UPPER(?) AND user_id = ?')
    .get(orderId.trim(), user.id) as OrderRow | undefined;
  if (!row) {
    throw new CommerceGuardrailError('NOT_FOUND', `Order "${orderId}" not found.`, 404);
  }

  if (row.status === 'OUT_FOR_DELIVERY' || row.status === 'DELIVERED') {
    throw new CommerceGuardrailError(
      'CANNOT_CANCEL',
      `Order "${row.id}" cannot be cancelled because its status is already ${row.status}.`,
      400,
      { status: row.status }
    );
  }

  if (row.status === 'CANCELLED') {
    return rowToOrder(row);
  }

  const timers = activeSimulators.get(row.id);
  if (timers) {
    for (const t of timers) clearTimeout(t);
    activeSimulators.delete(row.id);
  }

  const now = new Date().toISOString();
  const history = JSON.parse(row.status_history) as StatusHistoryEntry[];
  history.push({
    status: 'CANCELLED',
    timestamp: now,
    note: reason?.trim() || 'Cancelled by user',
  });

  db.prepare(`
    UPDATE orders SET status = 'CANCELLED', status_history = ?, updated_at = ? WHERE id = ?
  `).run(JSON.stringify(history), now, row.id);

  const updated = rowToOrder({
    ...row,
    status: 'CANCELLED',
    status_history: JSON.stringify(history),
    updated_at: now,
  });
  orderEvents.emit(`order:${row.id}`, updated);
  orderEvents.emit(`user:${user.id}`, updated);
  return updated;
}

export function getUserPreferencesSummary(user: UserProfile) {
  const orders = listOrders(user).filter((o) => o.status !== 'CANCELLED');
  if (orders.length === 0) {
    return {
      has_history: false,
      past_orders_count: 0,
      favorite_restaurant: null,
      usual_dishes: [],
    };
  }

  const restCounts = new Map<string, { id: string; name: string; count: number }>();
  const dishCounts = new Map<string, { dish_id: string; name: string; restaurant_name: string; count: number }>();

  for (const o of orders) {
    const r = restCounts.get(o.restaurant_id) ?? {
      id: o.restaurant_id,
      name: o.restaurant_name,
      count: 0,
    };
    r.count += 1;
    restCounts.set(o.restaurant_id, r);

    for (const item of o.items) {
      const d = dishCounts.get(item.dish_id) ?? {
        dish_id: item.dish_id,
        name: item.name,
        restaurant_name: o.restaurant_name,
        count: 0,
      };
      d.count += item.quantity;
      dishCounts.set(item.dish_id, d);
    }
  }

  const favoriteRestaurant =
    Array.from(restCounts.values()).sort((a, b) => b.count - a.count)[0] ?? null;
  const usualDishes = Array.from(dishCounts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);

  return {
    has_history: true,
    past_orders_count: orders.length,
    favorite_restaurant: favoriteRestaurant,
    usual_dishes: usualDishes,
  };
}
