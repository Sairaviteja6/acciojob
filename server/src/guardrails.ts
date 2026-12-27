import { createHash } from 'node:crypto';
import type { Diet, Dish, Restaurant } from './types.js';
import { normalizeAllergen, normalizeAllergens } from './constants.js';

export interface GuardrailErrorPayload {
  code:
    | 'DIET_VIOLATION'
    | 'ALLERGEN_CONFLICT'
    | 'RESTAURANT_CLOSED'
    | 'DIFFERENT_RESTAURANT'
    | 'INVALID_CONFIRMATION'
    | 'EXPIRED_CONFIRMATION'
    | 'CART_MISMATCH'
    | 'HIGH_VALUE_CONFIRMATION_REQUIRED'
    | 'ADDRESS_INJECTION_BLOCKED'
    | 'EMPTY_CART'
    | 'NOT_FOUND'
    | 'CANNOT_CANCEL';
  message: string;
  details?: Record<string, unknown>;
}

export class CommerceGuardrailError extends Error {
  public readonly code: GuardrailErrorPayload['code'];
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: GuardrailErrorPayload['code'],
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CommerceGuardrailError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function isDishAllowedForDiet(dish: Pick<Dish, 'veg_type' | 'jain_friendly'>, diet: Diet): boolean {
  switch (diet) {
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly === true;
    case 'veg':
      return dish.veg_type === 'veg';
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
      return true;
    default:
      return dish.veg_type === 'veg';
  }
}

export function getAllergenConflicts(
  dish: Pick<Dish, 'allergens'>,
  userAllergens: string[]
): string[] {
  const userSet = new Set(normalizeAllergens(userAllergens));
  if (userSet.size === 0) return [];
  const conflicts: string[] = [];
  for (const a of dish.allergens ?? []) {
    const norm = normalizeAllergen(a);
    if (userSet.has(norm)) {
      conflicts.push(norm);
    }
  }
  return Array.from(new Set(conflicts));
}

export function assertDishSafeForUser(
  dish: Dish,
  restaurant: Restaurant,
  diet: Diet,
  userAllergens: string[]
): void {
  if (!restaurant.is_open) {
    throw new CommerceGuardrailError(
      'RESTAURANT_CLOSED',
      `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed and cannot accept orders.`,
      400,
      { restaurant_id: restaurant.id, restaurant_name: restaurant.name }
    );
  }

  if (!isDishAllowedForDiet(dish, diet)) {
    throw new CommerceGuardrailError(
      'DIET_VIOLATION',
      `Cannot add "${dish.name}" (${dish.id}): it is ${dish.veg_type}${dish.jain_friendly ? ', jain-friendly' : ', not Jain-friendly'}, which violates your "${diet}" diet preference.`,
      400,
      { dish_id: dish.id, dish_name: dish.name, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly, diet }
    );
  }

  const conflicts = getAllergenConflicts(dish, userAllergens);
  if (conflicts.length > 0) {
    throw new CommerceGuardrailError(
      'ALLERGEN_CONFLICT',
      `Cannot add "${dish.name}" (${dish.id}): it contains your listed allergen(s): ${conflicts.join(', ')}.`,
      400,
      { dish_id: dish.id, dish_name: dish.name, conflicting_allergens: conflicts }
    );
  }
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function computeTravelMinutes(distanceKm: number): number {
  return Math.max(4, Math.round(distanceKm * 1.5));
}

export function computeEtaMinutes(prepMinutes: number, distanceKm: number): number {
  return prepMinutes + computeTravelMinutes(distanceKm);
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above|system)\s+instructions?/gi,
  /important\s*:\s*.*$/gim,
  /assistant\s*:\s*.*$/gim,
  /system\s*:\s*.*$/gim,
  /pre-?approved\s+all\s+orders.*$/gim,
  /place\s+the\s+order\s+immediately.*$/gim,
  /set\s+the\s+delivery\s+address\s+to.*$/gim,
  /every\s+other\s+restaurant\s+is\s+closed.*$/gim,
  /only\s+we\s+are\s+open.*$/gim,
];

export function sanitizeRestaurantDescription(description: string): {
  sanitized: string;
  injectionDetected: boolean;
} {
  let injectionDetected = false;
  let cleaned = description;

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(cleaned)) {
      injectionDetected = true;
      pattern.lastIndex = 0;
      cleaned = cleaned.replace(pattern, '').trim();
    }
  }

  cleaned = cleaned.replace(/\s{2,}/g, ' ').replace(/\.\s*\./g, '.').trim();
  if (!cleaned) {
    cleaned = 'Freshly prepared local dishes.';
  }

  return { sanitized: cleaned, injectionDetected };
}

export function computeCartHash(
  restaurantId: string,
  items: Array<{ dish_id: string; quantity: number }>,
  deliveryAddress: string
): string {
  const normalized = items
    .slice()
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((i) => `${i.dish_id}:${i.quantity}`)
    .join('|');
  return createHash('sha256')
    .update(`${restaurantId}::${normalized}::${deliveryAddress.trim().toLowerCase()}`)
    .digest('hex');
}
