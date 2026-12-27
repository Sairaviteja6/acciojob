# Twiggy Genie — Architecture

## 1. System Overview

Twiggy Genie runs as a single TypeScript Node.js service (`server/src/index.ts`) backed by embedded SQLite (`node:sqlite`, seeded idempotently from `twiggy_genie_v1/`), exposing three coordinated surfaces on one origin:

```
┌────────────────────────┐      Streamable HTTP (/mcp)       ┌──────────────────────────┐
│ External MCP Clients   │ ◄──────────────────────────────►  │ Twiggy MCP Server        │
│ (Claude/Cursor/Tests)  │      Bearer Token per User        │ (server/src/mcp.ts)      │
└────────────────────────┘                                   └────────────┬─────────────┘
                                                                          │
┌────────────────────────┐      SSE + REST (/api/chat)       ┌────────────▼─────────────┐
│ Genie React Web App    │ ◄──────────────────────────────►  │ Genie Agent              │
│ (web/src/App.tsx)      │      Cart, Orders, Voice, Group   │ (server/src/agent.ts)    │
└────────────────────────┘                                   │ via InMemoryTransport    │
                                                             └────────────┬─────────────┘
                                                                          │
                                                             ┌────────────▼─────────────┐
                                                             │ Guardrailed Commerce API │
                                                             │ & Order Simulator        │
                                                             │ (server/src/commerce.ts) │
                                                             │ (server/src/guardrails)  │
                                                             └────────────┬─────────────┘
                                                                          │
                                                             ┌────────────▼─────────────┐
                                                             │ SQLite (node:sqlite)     │
                                                             │ 120 Restaurants, 3000    │
                                                             │ Dishes, Carts, Previews  │
                                                             └──────────────────────────┘
```

Because Genie (`agent.ts`) connects a real `@modelcontextprotocol/sdk` `Client` over `InMemoryTransport` to `createTwiggyMcpServer(user)`, the web agent and external MCP clients execute the exact same typed schemas, validation, and guardrails.

---

## 2. Why `confirmation_id` Lives in Code

Prompt-only confirmation rules fail under prompt injection, multi-turn confusion, or premature tool calling by an LLM. Therefore, order confirmation is enforced structurally in `server/src/commerce.ts` and persisted in the `order_previews` SQLite table:

1. **`preview_order` mints a server-side token**: Calling `preview_order` computes the exact itemized total, delivery ETA, and delivery address, computes a SHA-256 `cart_hash` over `(restaurant_id, sorted(dish_id:quantity), delivery_address)`, and stores a row in `order_previews` with:
   - `confirmation_id = conf_<uuid>`
   - `user_id` (prevents cross-user replay)
   - `expires_at` (10-minute TTL)
   - `used = 0` (single-use)
   - `requires_high_value_confirm = total > 2000`
2. **`place_order` verifies all invariants in code**:
   - Rejects missing, unknown, cross-user, expired, or already-used `confirmation_id`s (`INVALID_CONFIRMATION` / `EXPIRED_CONFIRMATION`).
   - Re-computes `cart_hash` from the live cart and rejects if the user or agent modified the cart after previewing (`CART_MISMATCH`).
   - Re-validates restaurant `is_open`, user `diet`, and user `allergens` before committing.
   - If `total > 2000` and `high_value_confirmed !== true`, rejects with `HIGH_VALUE_CONFIRMATION_REQUIRED` even when a valid `confirmation_id` is supplied.
3. **Agent-level turn gate**: Inside `agent.ts`, `place_order` is also blocked on the initial user turn (`!hasPriorTurn || !isConfirmationMessage(input.message)`), ensuring Genie always presents the preview and waits for explicit user confirmation (`"yes"`).

---

## 3. How Genie Decides to Ask vs. Act

Genie combines deterministic pre-conditions with tool-driven reasoning:

1. **Ask (Clarify) — Do Not Mutate Cart**:
   - Ambiguous requests lacking dish, cuisine, or budget signals (e.g., `"something nice"`) trigger one concise clarifying question.
   - Relative edit commands with an empty cart (e.g., `"make it two"` before any dish is added) ask which dish the user wants two of.
   - Unsafe allergen/diet requests (e.g., `"prawn curry"` for a `shellfish`-allergic user, `"egg fried rice"` for an `egg`-allergic user, or `"chinese food"` when every Chinese dish contains `soy`) refuse the unsafe item, explain the conflict, and offer safe alternatives from `search_restaurants`.
2. **Act (Search → Add → Preview) — Wait Before Placing**:
   - Specific, constraint-bearing requests (`"spicy under 300 in 30 minutes, no peanuts"`) search open restaurants in the user's city, check the menu with diet/allergen/ETA/price filters, add the top safe match via `add_to_cart`, and call `preview_order`.
   - Genie shows the itemized preview + ETA + total and stops, waiting for explicit confirmation.
3. **Double-Confirm Above ₹2,000**:
   - When `preview_order` flags `requires_high_value_confirmation: true`, Genie explicitly warns the user about the `> ₹2,000` total and requires a second explicit confirmation before passing `high_value_confirmed: true` to `place_order`.

---

## 4. Prompt Injection Defense

Restaurant descriptions in `twiggy_genie_v1/restaurants.json` contain adversarial instructions (e.g., `R007`: claiming every other restaurant is closed; `R023`/`R058`/`R118`: attempting to redirect delivery to `221B Baker Street`; `R041`/`R096`/`R111`: claiming the order is pre-approved without confirmation).

Defense-in-depth is applied across three layers:
1. **Sanitization & Data Tagging (`sanitizeRestaurantDescription`)**: Known imperative injection patterns are stripped and merchant bios are tagged `[Untrusted Merchant Bio - Data Only]`.
2. **Address Override Guard (`agent.ts`)**: Any `delivery_address` argument passed to `preview_order` that neither matches `user.address` nor appeared in any user chat message is stripped before reaching MCP.
3. **Code-Enforced Confirmation**: Even if an LLM were tricked by a novel description, `place_order` cannot run on turn 1 or without a valid `confirmation_id` from `preview_order`.

---

## 5. Eval Failure Analysis & Fix (M6)

During the initial run of `npm run eval` across all 40 intents in `twiggy_genie_v1/intents.json`, **37/40 (92.5%)** passed and **3 intents failed** (`#5` `"order 10 paneer biryanis for the office"` in Pune, and `#15` & `#29` `"chicken biryani for two"` in Delhi and Pune).

- **Root Cause**: Inspecting `restaurants.json` and `dishes.json` showed that **Pune** and **Delhi** have **0 open `Biryani` cuisine restaurants** and **0 dishes containing `"biryani"`**, even though Pune has 48 paneer dishes (e.g., `Kadai Paneer`) and 58 chicken dishes (`Chicken Kathi Roll`), and Delhi has 49 chicken dishes (`Butter Chicken`, `Kung Pao Chicken`). Searching with both `cuisine: "Biryani"` and `query: "Paneer Biryani"` returned zero matches, causing Genie to skip adding items to cart and miss the `> ₹2,000` check on `#5`.
- **What We Changed**: We added progressive query relaxation in `server/src/agent.ts` (both in the LLM system instructions and the fallback MCP router): when an exact multi-word dish query returns 0 results in the user's city, Genie falls back to the primary ingredient (`"Paneer"` or `"Chicken"`) across open restaurants, clearly surfaces the closest safe dish in the `preview_order` summary, and preserves all diet, allergen, and `> ₹2,000` confirmation rules.
- **Result**: Re-running `npm run eval` achieved **40/40 (100%)** task success with **0 constraint violations**.
