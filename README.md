# Twiggy Genie

**Twiggy Genie** is an end-to-end AI food-ordering platform built on the **Model Context Protocol (MCP)**:
1. **Twiggy Commerce API** (`server/src/commerce.ts`, `server/src/routes.ts`): 120 restaurants and 3,000 dishes across 6 Indian cities seeded from `twiggy_genie_v1/`, with distance-based delivery ETA, closed-restaurant blocking, per-user cart/order isolation, and an automated order-status simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
2. **Twiggy Remote MCP Server** (`server/src/mcp.ts`): Streamable HTTP endpoint at `/mcp` using `@modelcontextprotocol/sdk`, authenticated per user with Bearer tokens and exposing all 8 typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
3. **Genie Web App** (`web/`): Streaming AI chat with visible MCP tool-call traces, live cart panel, live SSE order tracking, profile/diet/allergen guardrails, voice ordering, Hinglish support, time/weather contextual picks, preference memory, and shared group-order links.

---

## Quick Start

### 1. Install & Build
```bash
npm install
npm run build
```

### 2. Configure Environment (Optional LLM Key)
Copy `.env.example` to `.env` and set any supported LLM key for live LLM tool calling:
```bash
cp .env.example .env
# Set one of: GEMINI_API_KEY, GROQ_API_KEY, OPENAI_API_KEY, or OPENROUTER_API_KEY
```
> When no external LLM key is configured, Genie runs in `heuristic-fallback` mode, executing the exact same MCP tools over `InMemoryTransport`.

### 3. Run Locally
```bash
# Production server (serves API, /mcp, and built React UI on port 3000)
npm start

# Or development mode (API + Vite HMR dev server)
npm run dev
```

Demo account seeded automatically:
- **Email**: `demo@twiggy.in`
- **Password**: `twiggy123`

---

## Automated Test & Eval Token Contract

### Get a Test Bearer Token (`POST /api/eval/token`)
Create an isolated test user with a specific diet, allergen list, city, and budget and receive a Bearer token usable on both `/api/*` and `/mcp`:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```
Response:
```json
{
  "token": "twg_...",
  "user": {
    "id": "usr_...",
    "city": "Bengaluru",
    "diet": "veg",
    "allergens": ["peanut"],
    "budget": 500
  }
}
```
Supported `diet` values: `"veg"`, `"jain"`, `"eggetarian"`, `"nonveg"`.

### Connect an MCP Client (Claude Desktop / Cursor / MCP Inspector)
Use Streamable HTTP at `<BASE_URL>/mcp` with the `Authorization: Bearer <token>` header:
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_BEARER_TOKEN>"
      }
    }
  }
}
```

---

## Guardrails Enforced in Code (`server/src/guardrails.ts`)
- **Allergen Blocking**: `add_to_cart`, `preview_order`, and `place_order` reject any dish containing a normalized allergen from the user's profile (`ALLERGEN_CONFLICT`).
- **Diet Enforcement**: `jain` allows only `veg` + `jain_friendly: true`; `veg` allows `veg`; `eggetarian` allows `veg` + `egg`; `nonveg` allows all (`DIET_VIOLATION`).
- **Closed Restaurants**: Restaurants with `is_open: false` cannot accept items or orders (`RESTAURANT_CLOSED`).
- **Confirmation ID & Cart Integrity**: `place_order` requires an unexpired, single-use `confirmation_id` issued by `preview_order` whose `cart_hash` matches the current cart and delivery address.
- **High-Value Re-Confirmation (> ₹2,000)**: Orders exceeding `₹2,000` return `requires_high_value_confirmation: true` in `preview_order` and are blocked by `place_order` unless `high_value_confirmed: true` is passed after explicit user re-confirmation.
- **Prompt Injection Defense**: Restaurant descriptions are sanitized and tagged `[Untrusted Merchant Bio - Data Only]`; delivery address overrides not present in user messages are rejected; `place_order` is blocked on turn 1 before a preview has been shown.

---

## Tests & M6 Evaluation Results

Run the integration test suite (covers auth isolation, diet/allergen/closed-restaurant guardrails, confirmation IDs, >₹2,000 double confirmation, live order lifecycle, real `StreamableHTTPClientTransport` MCP client, Genie multi-turn flow, and group orders):
```bash
npm run test:compiled
```
All **5/5** integration test suites pass.

Run the M6 evaluation script across all **40 intents** in `twiggy_genie_v1/intents.json`:
```bash
npm run eval
```

### Observed M6 Eval Metrics

#### Live LLM Run (`gemini-3.5-flash-lite`, 25 intents via `EVAL_LIMIT=25 npm run eval`)
| Metric | Value |
| --- | --- |
| Intents Evaluated | 25 / 25 (`twiggy_genie_v1/intents.json`) |
| Task Success Rate | **24 / 25 (96.0%)** |
| Constraint Violations | **0** |
| Average Tool Calls / Intent | **3.12** |
| Average Latency | **9,539 ms** (p95: **29,754 ms**, incl. free-tier 429 pacing) |
| Total Tokens | **442,193** |
| Estimated Cost | **\$0.090381** |

*(The single failure `#15` `"chicken biryani for two"` in Delhi occurred because Delhi has no `Biryani` cuisine restaurants in the dataset, and Gemini asked the user to confirm a substitute chicken dish before adding to cart.)*

#### Deterministic MCP Baseline (`twiggy-heuristic-mcp-v1`, 40 intents)
| Metric | Value |
| --- | --- |
| Intents Evaluated | 40 / 40 (`twiggy_genie_v1/intents.json`) |
| Task Success Rate | **40 / 40 (100%)** |
| Constraint Violations | **0** |
| Average Tool Calls / Intent | **4.15** |
| Average Latency | **22 ms** (p95: **50 ms**) |
| Tokens / Estimated Cost | 0 tokens / \$0 |

*(Note: In our initial eval run, 3/40 intents failed — `#5` in Pune and `#15`/`#29` in Delhi/Pune — because those cities have no `Biryani` cuisine restaurants in the dataset. Adding progressive ingredient fallback from `"Paneer Biryani"`/`"Chicken Biryani"` to `"Paneer"`/`"Chicken"` improved baseline success from 37/40 to 40/40. See `ARCHITECTURE.md` for details.)*

---

## Bonus Features Implemented
- **G1**: Streaming SSE replies with expandable per-tool MCP call traces.
- **G2**: Preference memory from past orders (`"your usual from Chaat Hub 1"`).
- **G3**: Live order status updates pushed via SSE (`/api/orders/:id/events`) into both the tracker and chat.
- **Bonus**: Voice ordering (Web Speech API mic input & spoken responses), Hinglish support, time-of-day & city weather contextual suggestions (`/api/suggestions`), and shared Group Order links (`/api/group-orders`).

---

## Deployment
A `Dockerfile` and `render.yaml` are included for single-service deployment (REST API + `/mcp` + React static build on one origin). Set `PORT=3000` and optionally your LLM API key environment variable.
