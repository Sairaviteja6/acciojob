import { randomBytes } from 'node:crypto';
import { getDb } from './db.js';
import { addToCart, resolveRestaurant, viewCart } from './commerce.js';
import { assertDishSafeForUser, CommerceGuardrailError } from './guardrails.js';
import type { Dish, Restaurant, UserProfile } from './types.js';

interface GroupOrderRow {
  code: string;
  host_user_id: string;
  restaurant_id: string | null;
  city: string;
  title: string;
  status: string;
  created_at: string;
}

interface GroupItemRow {
  id: number;
  group_code: string;
  participant_name: string;
  dish_id: string;
  quantity: number;
  created_at: string;
  dish_name: string;
  price: number;
  veg_type: 'veg' | 'egg' | 'nonveg';
  allergens: string;
  restaurant_id: string;
  restaurant_name: string;
}

export function createGroupOrder(
  user: UserProfile,
  input: { title?: string; restaurant_id?: string }
) {
  const db = getDb();
  const code = `GRP-${randomBytes(3).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();

  let restaurantId: string | null = null;
  if (input.restaurant_id) {
    const r = resolveRestaurant(input.restaurant_id);
    if (!r) {
      throw new CommerceGuardrailError(
        'NOT_FOUND',
        `Restaurant "${input.restaurant_id}" not found.`,
        404
      );
    }
    if (!r.is_open) {
      throw new CommerceGuardrailError(
        'RESTAURANT_CLOSED',
        `Restaurant "${r.name}" is closed.`,
        400
      );
    }
    restaurantId = r.id;
  }

  const title = input.title?.trim() || `${user.name}'s Group Order`;

  db.prepare(`
    INSERT INTO group_orders (code, host_user_id, restaurant_id, city, title, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'OPEN', ?)
  `).run(code, user.id, restaurantId, user.city, title, now);

  return getGroupOrder(code);
}

export function getGroupOrder(code: string) {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM group_orders WHERE UPPER(code) = UPPER(?)')
    .get(code.trim()) as GroupOrderRow | undefined;
  if (!row) {
    throw new CommerceGuardrailError('NOT_FOUND', `Group order "${code}" not found.`, 404);
  }

  const items = db
    .prepare(`
      SELECT gi.*, d.name as dish_name, d.price, d.veg_type, d.allergens, d.restaurant_id, r.name as restaurant_name
      FROM group_order_items gi
      JOIN dishes d ON d.id = gi.dish_id
      JOIN restaurants r ON r.id = d.restaurant_id
      WHERE gi.group_code = ?
      ORDER BY gi.id ASC
    `)
    .all(row.code) as unknown as GroupItemRow[];

  const restaurant = row.restaurant_id
    ? (db.prepare('SELECT id, name, city, cuisine, is_open FROM restaurants WHERE id = ?').get(
        row.restaurant_id
      ) as { id: string; name: string; city: string; cuisine: string; is_open: number } | undefined)
    : undefined;

  const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0);

  return {
    code: row.code,
    host_user_id: row.host_user_id,
    city: row.city,
    title: row.title,
    status: row.status,
    restaurant: restaurant ? { ...restaurant, is_open: restaurant.is_open === 1 } : null,
    items: items.map((i) => ({
      id: i.id,
      participant_name: i.participant_name,
      dish_id: i.dish_id,
      dish_name: i.dish_name,
      veg_type: i.veg_type,
      allergens: JSON.parse(i.allergens || '[]') as string[],
      unit_price: i.price,
      quantity: i.quantity,
      line_total: i.price * i.quantity,
    })),
    total: subtotal,
    created_at: row.created_at,
  };
}

export function addGroupOrderItem(
  code: string,
  input: { participant_name: string; dish_id: string; quantity?: number }
) {
  const db = getDb();
  const group = db
    .prepare('SELECT * FROM group_orders WHERE UPPER(code) = UPPER(?)')
    .get(code.trim()) as GroupOrderRow | undefined;
  if (!group) {
    throw new CommerceGuardrailError('NOT_FOUND', `Group order "${code}" not found.`, 404);
  }
  if (group.status !== 'OPEN') {
    throw new CommerceGuardrailError('CANNOT_CANCEL', 'This group order is already locked.', 400);
  }

  const dishRow = db
    .prepare('SELECT * FROM dishes WHERE UPPER(id) = UPPER(?)')
    .get(input.dish_id.trim()) as
    | {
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
    | undefined;
  if (!dishRow) {
    throw new CommerceGuardrailError('NOT_FOUND', `Dish "${input.dish_id}" not found.`, 404);
  }

  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(dishRow.restaurant_id) as
    | (Omit<Restaurant, 'is_open'> & { is_open: number })
    | undefined;
  if (!restRow || restRow.is_open !== 1) {
    throw new CommerceGuardrailError(
      'RESTAURANT_CLOSED',
      `Restaurant "${restRow?.name ?? dishRow.restaurant_id}" is closed.`,
      400
    );
  }

  if (group.restaurant_id && group.restaurant_id !== dishRow.restaurant_id) {
    throw new CommerceGuardrailError(
      'DIFFERENT_RESTAURANT',
      `This group order is locked to restaurant ${group.restaurant_id}.`,
      409
    );
  }

  if (!group.restaurant_id) {
    db.prepare('UPDATE group_orders SET restaurant_id = ? WHERE code = ?').run(
      dishRow.restaurant_id,
      group.code
    );
  }

  const qty = Math.max(1, Math.min(20, input.quantity ?? 1));
  const participant = input.participant_name.trim() || 'Friend';

  db.prepare(`
    INSERT INTO group_order_items (group_code, participant_name, dish_id, quantity, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(group.code, participant, dishRow.id, qty, new Date().toISOString());

  return getGroupOrder(group.code);
}

export function importGroupOrderIntoHostCart(user: UserProfile, code: string) {
  const db = getDb();
  const group = getGroupOrder(code);
  if (group.host_user_id !== user.id) {
    throw new CommerceGuardrailError(
      'INVALID_CONFIRMATION',
      'Only the host of this group order can import it into their checkout cart.',
      403
    );
  }
  if (group.items.length === 0) {
    throw new CommerceGuardrailError('EMPTY_CART', 'Group order has no items yet.', 400);
  }

  // Validate all items against host's diet/allergens or warn clearly
  for (const item of group.items) {
    const dishRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(item.dish_id) as {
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
    };
    const restRow = db
      .prepare('SELECT * FROM restaurants WHERE id = ?')
      .get(dishRow.restaurant_id) as Omit<Restaurant, 'is_open'> & { is_open: number };
    const dish: Dish = {
      ...dishRow,
      jain_friendly: dishRow.jain_friendly === 1,
      allergens: JSON.parse(dishRow.allergens || '[]') as string[],
    };
    assertDishSafeForUser(
      dish,
      { ...restRow, is_open: restRow.is_open === 1 },
      user.diet,
      user.allergens
    );
  }

  let cart = viewCart(user);
  for (let i = 0; i < group.items.length; i++) {
    const item = group.items[i];
    cart = addToCart(user, {
      dish_id: item.dish_id,
      quantity: item.quantity,
      replace_cart: i === 0,
    });
  }

  db.prepare("UPDATE group_orders SET status = 'IMPORTED' WHERE code = ?").run(group.code);
  return cart;
}
