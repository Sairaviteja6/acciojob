import { randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { extractBearerToken, getUserById, getUserByToken } from './auth.js';
import {
  addToCart,
  cancelOrder,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from './commerce.js';
import { CommerceGuardrailError } from './guardrails.js';
import type { UserProfile } from './types.js';

function formatToolSuccess(data: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function formatToolError(err: unknown) {
  const payload =
    err instanceof CommerceGuardrailError
      ? {
          error: err.message,
          code: err.code,
          ...(err.details ? { details: err.details } : {}),
        }
      : {
          error: err instanceof Error ? err.message : 'Unexpected tool error',
          code: 'TOOL_ERROR',
        };
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

// Always load latest user profile from DB on every tool call so profile edits apply immediately
function freshUser(userId: string, fallback: UserProfile): UserProfile {
  return getUserById(userId) ?? fallback;
}

export function createTwiggyMcpServer(userSnapshot: UserProfile): McpServer {
  const userId = userSnapshot.id;
  const server = new McpServer(
    {
      name: 'twiggy-genie-mcp',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // 1. search_restaurants
  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search open restaurants in the user city with dietary/allergen safety filtering, cuisine, spice level, max dish price, rating, and delivery ETA (prep + travel time). Closed restaurants are excluded by default.',
      inputSchema: {
        city: z.string().optional().describe('City name (defaults to user profile city)'),
        cuisine: z.string().optional().describe('Cuisine filter, e.g. South Indian, Biryani, Chinese, Desserts, North Indian, Street Food, Healthy, Seafood'),
        query: z.string().optional().describe('Keyword matching restaurant name, cuisine, or dish name'),
        veg_only: z.boolean().optional().describe('Restrict to purely vegetarian dishes'),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
        min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating (0-5)'),
        max_eta_minutes: z.number().positive().optional().describe('Maximum delivery ETA in minutes'),
        spice_min: z.number().int().min(0).max(5).optional().describe('Minimum spice level (0-5)'),
        spice_max: z.number().int().min(0).max(5).optional().describe('Maximum spice level (0-5)'),
        include_closed: z.boolean().optional().describe('Include closed restaurants (cannot accept orders)'),
        limit: z.number().int().min(1).max(30).optional().describe('Max restaurants to return (default 10)'),
      },
      outputSchema: {
        city: z.string(),
        user_diet: z.string(),
        user_allergens: z.array(z.string()),
        total_found: z.number(),
        restaurants: z.array(z.any()),
        blocked_query_matches: z.array(z.any()).optional(),
      },
    },
    async (args) => {
      try {
        const user = freshUser(userId, userSnapshot);
        const result = searchRestaurants(user, args);
        return formatToolSuccess(result as unknown as Record<string, unknown>);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 2. get_menu
  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Fetch a restaurant menu with delivery ETA per dish and automatic filtering for user diet and allergens.',
      inputSchema: {
        restaurant_id: z.string().min(1).describe('Restaurant ID (e.g. R001) or restaurant name'),
        query: z.string().optional().describe('Dish name search keyword'),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
        spice_min: z.number().int().min(0).max(5).optional().describe('Minimum spice level (0-5)'),
        spice_max: z.number().int().min(0).max(5).optional().describe('Maximum spice level (0-5)'),
        max_eta_minutes: z.number().positive().optional().describe('Maximum delivery ETA in minutes'),
        include_blocked: z.boolean().optional().describe('Also list dishes blocked by user diet/allergens with reasons'),
      },
      outputSchema: {
        restaurant: z.any(),
        user_diet: z.string(),
        user_allergens: z.array(z.string()),
        safe_dishes: z.array(z.any()),
        blocked_dishes_count: z.number(),
        blocked_dishes: z.array(z.any()).optional(),
      },
    },
    async (args) => {
      try {
        const user = freshUser(userId, userSnapshot);
        const result = getMenu(user, args);
        return formatToolSuccess(result as unknown as Record<string, unknown>);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 3. add_to_cart
  server.registerTool(
    'add_to_cart',
    {
      title: 'Add to Cart',
      description:
        'Add a dish (by dish_id, e.g. D0001) to the user cart. Enforces closed-restaurant checks, diet rules, and allergen blocks in code. Pass quantity <= 0 to remove an item.',
      inputSchema: {
        dish_id: z.string().min(1).describe('Dish ID (e.g. D0001)'),
        quantity: z.number().int().default(1).describe('Quantity to add (default 1; <= 0 removes item)'),
        replace_cart: z
          .boolean()
          .optional()
          .describe('If true, clears items from a different restaurant before adding'),
      },
      outputSchema: {
        user_id: z.string(),
        restaurant: z.any().nullable(),
        items: z.array(z.any()),
        item_count: z.number(),
        subtotal: z.number(),
        delivery_fee: z.number(),
        total: z.number(),
        currency: z.string(),
        requires_high_value_confirm: z.boolean(),
      },
    },
    async (args) => {
      try {
        const user = freshUser(userId, userSnapshot);
        const result = addToCart(user, args);
        return formatToolSuccess(result as unknown as Record<string, unknown>);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 4. view_cart
  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the current authenticated user cart, itemized prices, total, and ETA.',
      inputSchema: {},
      outputSchema: {
        user_id: z.string(),
        restaurant: z.any().nullable(),
        items: z.array(z.any()),
        item_count: z.number(),
        subtotal: z.number(),
        delivery_fee: z.number(),
        total: z.number(),
        currency: z.string(),
        requires_high_value_confirm: z.boolean(),
      },
    },
    async () => {
      try {
        const user = freshUser(userId, userSnapshot);
        const result = viewCart(user);
        return formatToolSuccess(result as unknown as Record<string, unknown>);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 5. preview_order
  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Generate an itemized order summary and an unexpired confirmation_id required before calling place_order. Flags high-value orders above ₹2,000.',
      inputSchema: {
        delivery_address: z
          .string()
          .optional()
          .describe('Optional delivery address override (defaults to user profile address)'),
      },
      outputSchema: {
        confirmation_id: z.string(),
        user_id: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        items: z.array(z.any()),
        subtotal: z.number(),
        delivery_fee: z.number(),
        total: z.number(),
        currency: z.string(),
        eta_minutes: z.number(),
        delivery_address: z.string(),
        requires_high_value_confirmation: z.boolean(),
        high_value_threshold: z.number(),
        expires_at: z.string(),
        warning: z.string().optional(),
      },
    },
    async (args) => {
      try {
        const user = freshUser(userId, userSnapshot);
        const result = previewOrder(user, args);
        return formatToolSuccess(result as unknown as Record<string, unknown>);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 6. place_order
  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place the order using a valid, unexpired confirmation_id obtained from preview_order. For orders above ₹2,000, high_value_confirmed must be true after explicit user re-confirmation.',
      inputSchema: {
        confirmation_id: z.string().min(1).describe('confirmation_id returned by preview_order'),
        high_value_confirmed: z
          .boolean()
          .optional()
          .describe('Must be true when order total exceeds ₹2,000 and user explicitly confirmed again'),
      },
      outputSchema: {
        id: z.string(),
        user_id: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        items: z.array(z.any()),
        subtotal: z.number(),
        delivery_fee: z.number(),
        total: z.number(),
        delivery_address: z.string(),
        eta_minutes: z.number(),
        status: z.string(),
        status_history: z.array(z.any()),
        confirmation_id: z.string(),
        created_at: z.string(),
        updated_at: z.string(),
      },
    },
    async (args) => {
      try {
        const user = freshUser(userId, userSnapshot);
        const result = placeOrder(user, args);
        return formatToolSuccess(result as unknown as Record<string, unknown>);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 7. track_order
  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description:
        'Check the live status and timeline of an order belonging to the authenticated user.',
      inputSchema: {
        order_id: z.string().min(1).describe('Order ID (e.g. ORD-XXXXXXXX)'),
      },
      outputSchema: {
        id: z.string(),
        user_id: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        items: z.array(z.any()),
        subtotal: z.number(),
        delivery_fee: z.number(),
        total: z.number(),
        delivery_address: z.string(),
        eta_minutes: z.number(),
        status: z.string(),
        status_history: z.array(z.any()),
        confirmation_id: z.string(),
        created_at: z.string(),
        updated_at: z.string(),
      },
    },
    async (args) => {
      try {
        const user = freshUser(userId, userSnapshot);
        const result = trackOrder(user, args.order_id);
        return formatToolSuccess(result as unknown as Record<string, unknown>);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 8. cancel_order
  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description:
        'Cancel an active order (allowed while PLACED, ACCEPTED, or PREPARING; blocked once OUT_FOR_DELIVERY or DELIVERED).',
      inputSchema: {
        order_id: z.string().min(1).describe('Order ID to cancel'),
        reason: z.string().optional().describe('Optional cancellation reason'),
      },
      outputSchema: {
        id: z.string(),
        user_id: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        items: z.array(z.any()),
        subtotal: z.number(),
        delivery_fee: z.number(),
        total: z.number(),
        delivery_address: z.string(),
        eta_minutes: z.number(),
        status: z.string(),
        status_history: z.array(z.any()),
        confirmation_id: z.string(),
        created_at: z.string(),
        updated_at: z.string(),
      },
    },
    async (args) => {
      try {
        const user = freshUser(userId, userSnapshot);
        const result = cancelOrder(user, args.order_id, args.reason);
        return formatToolSuccess(result as unknown as Record<string, unknown>);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  return server;
}

interface McpSession {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  userId: string;
}

const sessions = new Map<string, McpSession>();

function authenticateMcp(req: Request, res: Response): UserProfile | null {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized: Missing Bearer token' },
      id: null,
    });
    return null;
  }
  const user = getUserByToken(token);
  if (!user) {
    res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized: Invalid or expired Bearer token' },
      id: null,
    });
    return null;
  }
  return user;
}

export function mountMcpRoutes(app: Express): void {
  app.post('/mcp', async (req: Request, res: Response) => {
    const user = authenticateMcp(req, res);
    if (!user) return;

    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

    try {
      if (sessionId) {
        const session = sessions.get(sessionId);
        if (!session) {
          res.status(404).json({
            jsonrpc: '2.0',
            error: { code: -32000, message: 'Session not found' },
            id: null,
          });
          return;
        }
        if (session.userId !== user.id) {
          res.status(403).json({
            jsonrpc: '2.0',
            error: { code: -32003, message: 'Forbidden: Session belongs to a different user' },
            id: null,
          });
          return;
        }
        await session.transport.handleRequest(req, res, req.body);
        return;
      }

      if (isInitializeRequest(req.body)) {
        const server = createTwiggyMcpServer(user);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          enableJsonResponse: true,
          onsessioninitialized: (newSessionId) => {
            sessions.set(newSessionId, { transport, server, userId: user.id });
          },
        });

        transport.onclose = () => {
          if (transport.sessionId) {
            sessions.delete(transport.sessionId);
          }
          server.close().catch(() => {});
        };

        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      // Stateless fallback for direct JSON-RPC calls without prior initialize
      const server = createTwiggyMcpServer(user);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : 'Internal MCP server error',
          },
          id: null,
        });
      }
    }
  });

  app.get('/mcp', async (req: Request, res: Response) => {
    const user = authenticateMcp(req, res);
    if (!user) return;

    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;
    const session = sessionId ? sessions.get(sessionId) : undefined;
    if (!session) {
      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Invalid or missing mcp-session-id' },
        id: null,
      });
      return;
    }
    if (session.userId !== user.id) {
      res.status(403).json({
        jsonrpc: '2.0',
        error: { code: -32003, message: 'Forbidden: Session belongs to a different user' },
        id: null,
      });
      return;
    }
    await session.transport.handleRequest(req, res);
  });

  app.delete('/mcp', async (req: Request, res: Response) => {
    const user = authenticateMcp(req, res);
    if (!user) return;

    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;
    const session = sessionId ? sessions.get(sessionId) : undefined;
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (session.userId !== user.id) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    await session.transport.handleRequest(req, res);
    sessions.delete(sessionId!);
  });
}
