import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  createUser,
  loginUser,
  requireAuth,
  updateUserProfile,
  type AuthenticatedRequest,
} from './auth.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  getMenu,
  getUserPreferencesSummary,
  listOrders,
  orderEvents,
  placeOrder,
  previewOrder,
  searchRestaurants,
  setCartItemQuantity,
  trackOrder,
  viewCart,
} from './commerce.js';
import { CommerceGuardrailError } from './guardrails.js';
import {
  addGroupOrderItem,
  createGroupOrder,
  getGroupOrder,
  importGroupOrderIntoHostCart,
} from './groupOrders.js';
import { getContextualSuggestions } from './suggestions.js';
import type { OrderRecord, UserProfile } from './types.js';
import { CITY_DEFAULTS } from './constants.js';

function handleRouteError(res: Response, err: unknown): void {
  if (err instanceof CommerceGuardrailError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: 'Validation error', issues: err.issues });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Internal server error';
  res.status(500).json({ error: msg });
}

const defaultGuestUser: UserProfile = {
  id: 'guest',
  email: null,
  name: 'Guest',
  city: 'Bengaluru',
  address: CITY_DEFAULTS['Bengaluru'].address,
  lat: CITY_DEFAULTS['Bengaluru'].lat,
  lng: CITY_DEFAULTS['Bengaluru'].lng,
  diet: 'veg',
  allergens: [],
  budget: 500,
  is_eval: false,
  created_at: new Date().toISOString(),
};

export function createApiRouter(): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'twiggy-genie', timestamp: new Date().toISOString() });
  });

  // Required Automated Test Contract: POST /api/eval/token
  const evalTokenSchema = z.object({
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg', 'non-veg']).default('veg'),
    allergens: z.array(z.string()).default([]),
    city: z.string().default('Bengaluru'),
    budget: z.number().positive().optional().default(500),
    address: z.string().optional(),
    name: z.string().optional(),
  });

  router.post('/eval/token', (req, res) => {
    try {
      const parsed = evalTokenSchema.parse(req.body ?? {});
      const { user, token } = createUser({
        diet: parsed.diet,
        allergens: parsed.allergens,
        city: parsed.city,
        budget: parsed.budget,
        address: parsed.address,
        name: parsed.name,
        is_eval: true,
      });
      res.status(201).json({
        token,
        user: {
          id: user.id,
          name: user.name,
          city: user.city,
          address: user.address,
          diet: user.diet,
          allergens: user.allergens,
          budget: user.budget,
        },
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // M1 Auth & Profile
  const signupSchema = z.object({
    email: z.string().email(),
    password: z.string().min(4),
    name: z.string().min(1).default('Twiggy User'),
    city: z.string().default('Bengaluru'),
    address: z.string().optional(),
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).default('veg'),
    allergens: z.array(z.string()).default([]),
    budget: z.number().positive().default(500),
  });

  router.post('/auth/signup', (req, res) => {
    try {
      const parsed = signupSchema.parse(req.body);
      const { user, token } = createUser({
        email: parsed.email,
        password: parsed.password,
        name: parsed.name,
        city: parsed.city,
        address: parsed.address,
        diet: parsed.diet,
        allergens: parsed.allergens,
        budget: parsed.budget,
        is_eval: false,
      });
      res.status(201).json({ token, user });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes('UNIQUE')) {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }
      handleRouteError(res, err);
    }
  });

  const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  });

  router.post('/auth/login', (req, res) => {
    try {
      const parsed = loginSchema.parse(req.body);
      const result = loginUser(parsed.email, parsed.password);
      if (!result) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      res.json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({
      user: req.user,
      preferences: getUserPreferencesSummary(req.user!),
    });
  });

  const profilePatchSchema = z.object({
    name: z.string().min(1).optional(),
    city: z.string().optional(),
    address: z.string().min(3).optional(),
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
    allergens: z.array(z.string()).optional(),
    budget: z.number().positive().optional(),
  });

  router.patch('/auth/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const parsed = profilePatchSchema.parse(req.body);
      const updated = updateUserProfile(req.user!.id, parsed);
      res.json({ user: updated });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // M2 Commerce API: Restaurants & Menus
  router.get('/restaurants', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user ?? defaultGuestUser;
      const result = searchRestaurants(user, {
        city: typeof req.query.city === 'string' ? req.query.city : undefined,
        cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
        query: typeof req.query.query === 'string' ? req.query.query : undefined,
        veg_only: req.query.veg_only === 'true',
        max_price: req.query.max_price ? Number(req.query.max_price) : undefined,
        min_rating: req.query.min_rating ? Number(req.query.min_rating) : undefined,
        max_eta_minutes: req.query.max_eta_minutes
          ? Number(req.query.max_eta_minutes)
          : undefined,
        spice_min: req.query.spice_min ? Number(req.query.spice_min) : undefined,
        spice_max: req.query.spice_max ? Number(req.query.spice_max) : undefined,
        include_closed: req.query.include_closed === 'true',
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      });
      res.json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/restaurants/:id/menu', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user ?? defaultGuestUser;
      const result = getMenu(user, {
        restaurant_id: String(req.params.id),
        query: typeof req.query.query === 'string' ? req.query.query : undefined,
        max_price: req.query.max_price ? Number(req.query.max_price) : undefined,
        spice_min: req.query.spice_min ? Number(req.query.spice_min) : undefined,
        spice_max: req.query.spice_max ? Number(req.query.spice_max) : undefined,
        max_eta_minutes: req.query.max_eta_minutes
          ? Number(req.query.max_eta_minutes)
          : undefined,
        include_blocked: req.query.include_blocked === 'true',
      });
      res.json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Cart endpoints
  router.get('/cart', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.json(viewCart(req.user!));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/cart/items', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const schema = z.object({
        dish_id: z.string().min(1),
        quantity: z.number().int().optional().default(1),
        replace_cart: z.boolean().optional().default(false),
      });
      const parsed = schema.parse(req.body);
      res.json(addToCart(req.user!, parsed));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.patch('/cart/items/:dishId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const schema = z.object({ quantity: z.number().int() });
      const parsed = schema.parse(req.body);
      res.json(setCartItemQuantity(req.user!, String(req.params.dishId), parsed.quantity));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.delete('/cart', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.json(clearCart(req.user!));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Orders & Lifecycle
  router.post('/orders/preview', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const schema = z.object({ delivery_address: z.string().optional() });
      const parsed = schema.parse(req.body ?? {});
      res.json(previewOrder(req.user!, parsed));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/orders', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const schema = z.object({
        confirmation_id: z.string().min(1),
        high_value_confirmed: z.boolean().optional().default(false),
      });
      const parsed = schema.parse(req.body);
      res.status(201).json(placeOrder(req.user!, parsed));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/orders', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.json({ orders: listOrders(req.user!) });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/orders/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.json(trackOrder(req.user!, String(req.params.id)));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/orders/:id/cancel', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const schema = z.object({ reason: z.string().optional() });
      const parsed = schema.parse(req.body ?? {});
      res.json(cancelOrder(req.user!, String(req.params.id), parsed.reason));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // G3: Live order status updates over SSE
  router.get('/orders/:id/events', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const order = trackOrder(req.user!, String(req.params.id));
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const send = (payload: OrderRecord) => {
        res.write(`event: order_status\ndata: ${JSON.stringify(payload)}\n\n`);
      };

      send(order);

      const onUpdate = (updated: OrderRecord) => {
        send(updated);
      };

      const eventKey = `order:${order.id}`;
      orderEvents.on(eventKey, onUpdate);

      const keepAlive = setInterval(() => {
        res.write(': ping\n\n');
      }, 15000);

      req.on('close', () => {
        clearInterval(keepAlive);
        orderEvents.off(eventKey, onUpdate);
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // G2 + Bonus: Contextual time-of-day, weather, and preference memory
  router.get('/suggestions', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.json(getContextualSuggestions(req.user!));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Bonus: Group orders via shared link
  router.post('/group-orders', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const schema = z.object({
        title: z.string().optional(),
        restaurant_id: z.string().optional(),
      });
      const parsed = schema.parse(req.body ?? {});
      res.status(201).json(createGroupOrder(req.user!, parsed));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/group-orders/:code', (req, res) => {
    try {
      res.json(getGroupOrder(String(req.params.code)));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/group-orders/:code/items', (req, res) => {
    try {
      const schema = z.object({
        participant_name: z.string().min(1),
        dish_id: z.string().min(1),
        quantity: z.number().int().positive().optional().default(1),
      });
      const parsed = schema.parse(req.body);
      res.json(addGroupOrderItem(String(req.params.code), parsed));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/group-orders/:code/import', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.json(importGroupOrderIntoHostCart(req.user!, String(req.params.code)));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  return router;
}
