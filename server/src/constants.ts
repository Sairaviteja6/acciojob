import type { Diet } from './types.js';

export const HIGH_VALUE_THRESHOLD_INR = 2000;
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000; // 10 minutes

export const CITY_DEFAULTS: Record<string, { lat: number; lng: number; address: string }> = {
  Bengaluru: { lat: 12.968, lng: 77.5871, address: '12th Main, Indiranagar, Bengaluru 560038' },
  Mumbai: { lat: 19.059, lng: 72.8782, address: '14th Road, Bandra West, Mumbai 400050' },
  Delhi: { lat: 28.6225, lng: 77.2146, address: 'Block B, Connaught Place, New Delhi 110001' },
  Hyderabad: { lat: 17.3892, lng: 78.4804, address: 'Road No 12, Banjara Hills, Hyderabad 500034' },
  Chennai: { lat: 13.0689, lng: 80.2747, address: 'Khader Nawaz Khan Rd, Nungambakkam, Chennai 600006' },
  Pune: { lat: 18.5116, lng: 73.8745, address: 'Lane 7, Koregaon Park, Pune 411001' },
};

export const VALID_CITIES = Object.keys(CITY_DEFAULTS);

export const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  paneer: 'dairy',
  ghee: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  egg: 'egg',
  eggs: 'egg',
  tree_nut: 'tree_nut',
  treenut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  tree_nuts: 'tree_nut',
  nuts: 'tree_nut',
  nut: 'tree_nut',
  cashew: 'tree_nut',
  almond: 'tree_nut',
  pistachio: 'tree_nut',
  walnut: 'tree_nut',
};

export function normalizeAllergen(raw: string): string {
  const key = raw.trim().toLowerCase();
  return ALLERGEN_ALIASES[key] ?? key;
}

export function normalizeAllergens(list: string[] | undefined | null): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.add(normalizeAllergen(item));
    }
  }
  return Array.from(out);
}

export function normalizeDiet(raw: string | undefined | null): Diet {
  const val = (raw ?? 'veg').trim().toLowerCase();
  if (val === 'jain') return 'jain';
  if (val === 'eggetarian' || val === 'egg') return 'eggetarian';
  if (val === 'nonveg' || val === 'non-veg' || val === 'non_veg') return 'nonveg';
  return 'veg';
}

export function normalizeCity(raw: string | undefined | null): string {
  const val = (raw ?? 'Bengaluru').trim().toLowerCase();
  if (val === 'bangalore' || val === 'bengaluru') return 'Bengaluru';
  if (val === 'mumbai' || val === 'bombay') return 'Mumbai';
  if (val === 'delhi' || val === 'new delhi') return 'Delhi';
  if (val === 'hyderabad') return 'Hyderabad';
  if (val === 'chennai' || val === 'madras') return 'Chennai';
  if (val === 'pune') return 'Pune';
  return 'Bengaluru';
}
