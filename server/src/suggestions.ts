import { getUserPreferencesSummary, searchRestaurants } from './commerce.js';
import type { UserProfile } from './types.js';

const CITY_WEATHER_PROFILES: Record<string, { condition: string; tempC: number; mood: string }> = {
  Bengaluru: { condition: 'Light Evening Drizzle', tempC: 22, mood: 'warm_comfort' },
  Mumbai: { condition: 'Humid Coastal Breeze', tempC: 29, mood: 'fresh_light' },
  Delhi: { condition: 'Crisp Winter Evening', tempC: 17, mood: 'hot_spicy' },
  Hyderabad: { condition: 'Pleasant Clear Sky', tempC: 25, mood: 'biryani_feast' },
  Chennai: { condition: 'Warm Sea Breeze', tempC: 30, mood: 'south_refresh' },
  Pune: { condition: 'Cool Hill Breeze', tempC: 21, mood: 'street_chai' },
};

export function getContextualSuggestions(user: UserProfile, hourOverride?: number) {
  const istNow = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })
  );
  const hour = hourOverride ?? istNow.getHours();

  let mealSlot: string;
  let suggestedCuisines: string[];
  let promptHint: string;

  if (hour >= 6 && hour < 11) {
    mealSlot = 'Breakfast';
    suggestedCuisines = ['South Indian', 'Healthy'];
    promptHint = 'Light morning South Indian breakfast under ₹250';
  } else if (hour >= 11 && hour < 15) {
    mealSlot = 'Lunch';
    suggestedCuisines = ['North Indian', 'Biryani', 'South Indian'];
    promptHint = 'Quick lunch combo arriving within 30 minutes';
  } else if (hour >= 15 && hour < 18) {
    mealSlot = 'Evening Snacks';
    suggestedCuisines = ['Street Food', 'Desserts'];
    promptHint = 'Crispy evening chaat or sweet treat under ₹200';
  } else if (hour >= 18 && hour < 22) {
    mealSlot = 'Dinner';
    suggestedCuisines = ['North Indian', 'Biryani', 'Chinese'];
    promptHint = 'Hearty dinner within your budget';
  } else {
    mealSlot = 'Late Night Cravings';
    suggestedCuisines = ['Biryani', 'Desserts', 'Street Food'];
    promptHint = 'Comfort food or dessert delivered fast';
  }

  const weather = CITY_WEATHER_PROFILES[user.city] ?? CITY_WEATHER_PROFILES['Bengaluru'];
  const weatherRecommendation =
    weather.tempC <= 23
      ? `It's ${weather.tempC}°C (${weather.condition}) in ${user.city} — piping hot comfort dishes fit the weather.`
      : `It's ${weather.tempC}°C (${weather.condition}) in ${user.city} — fresh, balanced bowls and light classics hit the spot.`;

  const searchRes = searchRestaurants(user, {
    cuisine: suggestedCuisines[0],
    max_price: user.budget,
    limit: 3,
  });

  const preferences = getUserPreferencesSummary(user);

  return {
    meal_slot: mealSlot,
    city: user.city,
    weather,
    headline: `${mealSlot} picks in ${user.city}`,
    subtitle: weatherRecommendation,
    quick_prompt: promptHint,
    preferences,
    featured_restaurants: searchRes.restaurants,
  };
}
