import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Express } from 'express';
import { requireAuth, type AuthenticatedRequest } from './auth.js';
import { getChatHistory, runGenieTurn } from './agent.js';
import { getProjectRoot, initDatabase } from './db.js';
import { mountMcpRoutes } from './mcp.js';
import { createApiRouter } from './routes.js';

export function createApp(dbPath?: string): Express {
  initDatabase(dbPath);

  const app = express();
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '1mb' }));

  // Mount Twiggy Commerce REST API
  app.use('/api', createApiRouter());

  // Genie Chat History & Streaming SSE Agent endpoint
  app.get('/api/chat/:sessionId', requireAuth, (req: AuthenticatedRequest, res) => {
    const messages = getChatHistory(req.user!.id, String(req.params.sessionId));
    res.json({ session_id: String(req.params.sessionId), messages });
  });

  app.post('/api/chat', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { message, session_id } = (req.body ?? {}) as {
      message?: string;
      session_id?: string;
    };

    if (!message || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'message is required' });
      return;
    }

    const wantsStream = req.headers.accept?.includes('text/event-stream') || req.query.stream === 'true';

    if (!wantsStream) {
      try {
        const result = await runGenieTurn(req.user!, {
          message: message.trim(),
          session_id,
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Genie agent error',
        });
      }
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const emit = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await runGenieTurn(
        req.user!,
        { message: message.trim(), session_id },
        {
          onMeta: (meta) => emit('meta', meta),
          onToolCall: (tc) => emit('tool_call', tc),
          onToolResult: (tr) => emit('tool_result', tr),
          onCartUpdate: (cart) => emit('cart_update', cart),
          onOrderUpdate: (order) => emit('order_update', order),
          onToken: (text) => emit('token', { text }),
        }
      );
      emit('done', result);
    } catch (err) {
      emit('error', {
        error: err instanceof Error ? err.message : 'Genie agent error',
      });
    } finally {
      res.end();
    }
  });

  // Mount Streamable HTTP MCP Server at /mcp
  mountMcpRoutes(app);

  // Serve built React frontend in production (or when web/dist exists)
  const webDistDir = path.join(getProjectRoot(), 'web', 'dist');
  if (fs.existsSync(webDistDir)) {
    app.use(express.static(webDistDir));
    app.get(/^(?!\/api|\/mcp).*/, (_req, res) => {
      res.sendFile(path.join(webDistDir, 'index.html'));
    });
  }

  return app;
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const port = Number(process.env.PORT ?? 3000);
  const app = createApp();
  app.listen(port, () => {
    console.log(`Twiggy Genie server running at http://localhost:${port}`);
    console.log(`  - REST API: http://localhost:${port}/api`);
    console.log(`  - MCP (Streamable HTTP): http://localhost:${port}/mcp`);
  });
}
