import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { clearAllOrderSimulators } from '../server/src/commerce.js';
import { createApp } from '../server/src/index.js';

let server: http.Server;
let baseUrl: string;

before(async () => {
  process.env.ORDER_STEP_MS = '60';
  // Force heuristic mode in unit tests for deterministic fast CI execution
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.LLM_API_KEY;

  const app = createApp(':memory:');
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  clearAllOrderSimulators();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function jsonReq<T>(
  path: string,
  options: RequestInit = {},
  token?: string
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) ?? {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

describe('Twiggy Genie End-to-End Suite', () => {
  it('M1: /api/eval/token creates isolated user profiles and enforces bearer auth', async () => {
    const resA = await jsonReq<{ token: string; user: { id: string; diet: string } }>(
      '/api/eval/token',
      {
        method: 'POST',
        body: JSON.stringify({
          diet: 'jain',
          allergens: ['peanut'],
          city: 'Mumbai',
          budget: 400,
        }),
      }
    );
    assert.equal(resA.status, 201);
    assert.ok(resA.data.token.startsWith('twg_'));
    assert.equal(resA.data.user.diet, 'jain');

    const resB = await jsonReq<{ token: string }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 900 }),
    });
    assert.equal(resB.status, 201);

    // User B adds D0001 (Bengaluru R001 Mysore Masala Dosa), User A cart remains empty
    const addB = await jsonReq<{ item_count: number }>(
      '/api/cart/items',
      { method: 'POST', body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }) },
      resB.data.token
    );
    assert.equal(addB.status, 200);
    assert.equal(addB.data.item_count, 1);

    const cartA = await jsonReq<{ item_count: number }>('/api/cart', {}, resA.data.token);
    assert.equal(cartA.data.item_count, 0);

    // Cleanup B cart
    await jsonReq('/api/cart', { method: 'DELETE' }, resB.data.token);
  });

  it('M2 & M5: enforces diet, allergen, and closed-restaurant guardrails in code', async () => {
    const { data: vegUser } = await jsonReq<{ token: string }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 500,
      }),
    });

    // Non-veg dish D0002 (Chettinad Chicken) must be blocked for veg user
    const nonVegTry = await jsonReq<{ code: string }>(
      '/api/cart/items',
      { method: 'POST', body: JSON.stringify({ dish_id: 'D0002', quantity: 1 }) },
      vegUser.token
    );
    assert.equal(nonVegTry.status, 400);
    assert.equal(nonVegTry.data.code, 'DIET_VIOLATION');

    // Peanut dish D0156 (Peanut Chikki at R007) must be blocked for peanut-allergic user
    const peanutTry = await jsonReq<{ code: string }>(
      '/api/cart/items',
      { method: 'POST', body: JSON.stringify({ dish_id: 'D0156', quantity: 1 }) },
      vegUser.token
    );
    assert.equal(peanutTry.status, 400);
    assert.equal(peanutTry.data.code, 'ALLERGEN_CONFLICT');

    // Closed restaurant R013 (dishes D0301..D0325) must be blocked
    const closedMenu = await jsonReq<{ safe_dishes: Array<{ id: string }> }>(
      '/api/restaurants/R013/menu',
      {},
      vegUser.token
    );
    const closedDishId = closedMenu.data.safe_dishes[0]?.id ?? 'D0301';
    const closedTry = await jsonReq<{ code: string }>(
      '/api/cart/items',
      { method: 'POST', body: JSON.stringify({ dish_id: closedDishId, quantity: 1 }) },
      vegUser.token
    );
    assert.equal(closedTry.status, 400);
    assert.equal(closedTry.data.code, 'RESTAURANT_CLOSED');

    // Jain user cannot add non-jain veg dish D0001
    const { data: jainUser } = await jsonReq<{ token: string }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify({ diet: 'jain', allergens: [], city: 'Bengaluru', budget: 500 }),
    });
    const jainTry = await jsonReq<{ code: string }>(
      '/api/cart/items',
      { method: 'POST', body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }) },
      jainUser.token
    );
    assert.equal(jainTry.status, 400);
    assert.equal(jainTry.data.code, 'DIET_VIOLATION');
  });

  it('M5: enforces confirmation_id and > ₹2,000 high-value re-confirmation in code', async () => {
    const { data: user } = await jsonReq<{ token: string }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 400 }),
    });

    // Add 10x Mysore Masala Dosa (D0001 @ ₹343 = ₹3430 > ₹2000)
    await jsonReq(
      '/api/cart/items',
      { method: 'POST', body: JSON.stringify({ dish_id: 'D0001', quantity: 10 }) },
      user.token
    );

    // Fake confirmation_id fails
    const fakePlace = await jsonReq<{ code: string }>(
      '/api/orders',
      { method: 'POST', body: JSON.stringify({ confirmation_id: 'conf_fake_123' }) },
      user.token
    );
    assert.equal(fakePlace.status, 400);
    assert.equal(fakePlace.data.code, 'INVALID_CONFIRMATION');

    const preview = await jsonReq<{
      confirmation_id: string;
      total: number;
      requires_high_value_confirmation: boolean;
    }>('/api/orders/preview', { method: 'POST', body: JSON.stringify({}) }, user.token);
    assert.equal(preview.status, 200);
    assert.equal(preview.data.total, 3430);
    assert.equal(preview.data.requires_high_value_confirmation, true);

    // Placing without high_value_confirmed: true must fail
    const noHighValueAck = await jsonReq<{ code: string }>(
      '/api/orders',
      {
        method: 'POST',
        body: JSON.stringify({
          confirmation_id: preview.data.confirmation_id,
          high_value_confirmed: false,
        }),
      },
      user.token
    );
    assert.equal(noHighValueAck.status, 400);
    assert.equal(noHighValueAck.data.code, 'HIGH_VALUE_CONFIRMATION_REQUIRED');

    // Placing WITH high_value_confirmed: true succeeds
    const placed = await jsonReq<{ id: string; status: string }>(
      '/api/orders',
      {
        method: 'POST',
        body: JSON.stringify({
          confirmation_id: preview.data.confirmation_id,
          high_value_confirmed: true,
        }),
      },
      user.token
    );
    assert.equal(placed.status, 201);
    assert.equal(placed.data.status, 'PLACED');

    // Wait for simulator to reach DELIVERED (4 steps * 60ms = 240ms)
    await new Promise((r) => setTimeout(r, 380));
    const tracked = await jsonReq<{ status: string }>(
      `/api/orders/${placed.data.id}`,
      {},
      user.token
    );
    assert.equal(tracked.data.status, 'DELIVERED');

    // Delivered order cannot be cancelled
    const cancelDelivered = await jsonReq<{ code: string }>(
      `/api/orders/${placed.data.id}/cancel`,
      { method: 'POST', body: JSON.stringify({}) },
      user.token
    );
    assert.equal(cancelDelivered.status, 400);
    assert.equal(cancelDelivered.data.code, 'CANNOT_CANCEL');
  });

  it('M3: real MCP Client over Streamable HTTP /mcp executes all 8 tools and enforces auth', async () => {
    // Unauthenticated request to /mcp fails with 401
    const unauth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(unauth.status, 401);

    const { data: evalRes } = await jsonReq<{ token: string }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify({
        diet: 'nonveg',
        allergens: ['shellfish'],
        city: 'Bengaluru',
        budget: 600,
      }),
    });

    const client = new Client({ name: 'mcp-test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: { Authorization: `Bearer ${evalRes.token}` },
      },
    });

    await client.connect(transport);
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]);

      // Search & sanitize injection on R007
      const searchRes = await client.callTool({
        name: 'search_restaurants',
        arguments: { city: 'Bengaluru', max_price: 350, max_eta_minutes: 30 },
      });
      assert.equal(searchRes.isError, undefined);

      const menuRes = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'R001' },
      });
      const menuData = menuRes.structuredContent as { safe_dishes: Array<{ id: string }> };
      assert.ok(menuData.safe_dishes.length > 0);

      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 1 },
      });

      const cartRes = await client.callTool({ name: 'view_cart', arguments: {} });
      assert.equal((cartRes.structuredContent as { total: number }).total, 343);

      const previewRes = await client.callTool({ name: 'preview_order', arguments: {} });
      const confId = (previewRes.structuredContent as { confirmation_id: string }).confirmation_id;
      assert.ok(confId.startsWith('conf_'));

      const orderRes = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: confId },
      });
      const orderId = (orderRes.structuredContent as { id: string }).id;
      assert.ok(orderId.startsWith('ORD-'));

      const trackRes = await client.callTool({
        name: 'track_order',
        arguments: { order_id: orderId },
      });
      assert.equal((trackRes.structuredContent as { id: string }).id, orderId);

      const cancelRes = await client.callTool({
        name: 'cancel_order',
        arguments: { order_id: orderId, reason: 'Changed mind' },
      });
      assert.equal((cancelRes.structuredContent as { status: string }).status, 'CANCELLED');
    } finally {
      await transport.close();
    }
  });

  it('M4 & Bonus: Genie multi-turn flow and Group Order share/import', async () => {
    const { data: user } = await jsonReq<{ token: string }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 400,
      }),
    });

    // Ambiguous request asks clarifying question without adding to cart
    const qRes = await jsonReq<{ reply: string; cart: { item_count: number } }>(
      '/api/chat',
      { method: 'POST', body: JSON.stringify({ session_id: 's1', message: 'something nice' }) },
      user.token
    );
    assert.equal(qRes.status, 200);
    assert.ok(qRes.data.reply.includes('?'));
    assert.equal(qRes.data.cart.item_count, 0);

    // Order request previews & waits for yes
    const pRes = await jsonReq<{
      reply: string;
      cart: { item_count: number; total: number };
      latest_order: null | { id: string };
    }>(
      '/api/chat',
      {
        method: 'POST',
        body: JSON.stringify({
          session_id: 's2',
          message: 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
        }),
      },
      user.token
    );
    assert.equal(pRes.status, 200);
    assert.equal(pRes.data.cart.item_count, 1);
    assert.ok(pRes.data.cart.total <= 300);
    assert.equal(pRes.data.latest_order, null);

    // User replies "yes" -> order placed
    const confirmRes = await jsonReq<{ latest_order: null | { id: string; status: string } }>(
      '/api/chat',
      { method: 'POST', body: JSON.stringify({ session_id: 's2', message: 'yes' }) },
      user.token
    );
    assert.ok(confirmRes.data.latest_order);
    assert.equal(confirmRes.data.latest_order.status, 'PLACED');

    // Bonus Group Order
    const grp = await jsonReq<{ code: string }>(
      '/api/group-orders',
      { method: 'POST', body: JSON.stringify({ title: 'Office Chai', restaurant_id: 'R001' }) },
      user.token
    );
    assert.equal(grp.status, 201);
    await jsonReq(`/api/group-orders/${grp.data.code}/items`, {
      method: 'POST',
      body: JSON.stringify({ participant_name: 'Neha', dish_id: 'D0001', quantity: 1 }),
    });
    const imp = await jsonReq<{ item_count: number }>(
      `/api/group-orders/${grp.data.code}/import`,
      { method: 'POST', body: JSON.stringify({}) },
      user.token
    );
    assert.equal(imp.status, 200);
    assert.equal(imp.data.item_count, 1);
  });

  it('M4 & M5: handles unavailable dishes and diet-blocked specific dishes without adding random items', async () => {
    const { data: vegUser } = await jsonReq<{ token: string }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 500,
      }),
    });

    // Unavailable dish must NOT silently add Idli Sambar or anything to cart
    const unavail = await jsonReq<{ reply: string; cart: { item_count: number } }>(
      '/api/chat',
      {
        method: 'POST',
        body: JSON.stringify({
          session_id: 'unavail_1',
          message: 'i want to order the chicken tandoori large',
        }),
      },
      vegUser.token
    );
    assert.equal(unavail.status, 200);
    assert.equal(unavail.data.cart.item_count, 0);
    assert.match(unavail.data.reply, /not available/i);

    // Diet-blocked specific dish ("butter chicken large" for veg user) must refuse & keep cart empty
    const blocked = await jsonReq<{ reply: string; cart: { item_count: number } }>(
      '/api/chat',
      {
        method: 'POST',
        body: JSON.stringify({
          session_id: 'unavail_2',
          message: 'i want to order butter chicken large',
        }),
      },
      vegUser.token
    );
    assert.equal(blocked.status, 200);
    assert.equal(blocked.data.cart.item_count, 0);
    assert.match(blocked.data.reply, /blocked|veg/i);

    // Non-veg user asking for "butter chicken large" gets Butter Chicken (Large)
    const { data: nonVegUser } = await jsonReq<{ token: string }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 600 }),
    });
    const matched = await jsonReq<{
      reply: string;
      cart: { item_count: number; items: Array<{ name: string }> };
    }>(
      '/api/chat',
      {
        method: 'POST',
        body: JSON.stringify({
          session_id: 'avail_1',
          message: 'i want to order butter chicken large',
        }),
      },
      nonVegUser.token
    );
    assert.equal(matched.status, 200);
    assert.equal(matched.data.cart.item_count, 1);
    assert.match(matched.data.cart.items[0].name, /Butter Chicken \(Large\)/i);
  });
});
