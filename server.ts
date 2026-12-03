import 'dotenv/config';
import http from 'http';
import path from 'path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import type { LiveExecutionEvent } from './src/shared/types';
import { createApp, syncWorkflowMcpEndpoints } from './server/app';
import { store } from './server/storageAdapter';
import { executionBus } from './server/workflowRunner';
import { cronManager } from './server/cronManager';
import { webhookRegistry } from './server/webhookRegistry';
import { formsPoller } from './server/formsPoller';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

async function bootstrap(): Promise<void> {
  // 1. Hydrate persistent database & restore all active workflows
  await store.init();
  formsPoller.init();

  const activeWorkflows = await store.listAllActiveWorkflows();
  let restoredMcpCount = 0;
  for (const wf of activeWorkflows) {
    cronManager.syncWorkflow(wf);
    webhookRegistry.syncWorkflow(wf);
    formsPoller.syncWorkflow(wf);
    const eps = await syncWorkflowMcpEndpoints(wf);
    restoredMcpCount += eps.length;
  }

  console.log(
    `[Kshri Flow] Restored ${activeWorkflows.length} active workflow(s) (${cronManager.getActiveJobCount()} cron schedules, ${webhookRegistry.getActiveCount()} webhooks, ${formsPoller.getActiveCount()} form pollers, ${restoredMcpCount} MCP endpoints)`
  );

  // 2. Build hardened Express application
  const bootedAtMs = Date.now();
  const app = createApp({ bootedAtMs });
  const server = http.createServer(app);

  // 3. Attach WebSocket Live Telemetry Hub (/ws/telemetry)
  const wss = new WebSocketServer({ server, path: '/ws/telemetry' });
  const wsClients = new Set<WebSocket>();

  wss.on('connection', (ws) => {
    wsClients.add(ws);
    ws.send(JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() }));
    ws.on('close', () => {
      wsClients.delete(ws);
    });
  });

  const handleTelemetry = (event: LiveExecutionEvent) => {
    const serialized = JSON.stringify(event);
    for (const client of wsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };
  executionBus.on('telemetry', handleTelemetry);

  // 4. Mount Vite Dev Middleware or Production Static Bundle
  let viteServer: { close: () => Promise<void> } | null = null;
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Kshri Flow] Full-stack engine listening on http://0.0.0.0:${PORT} (storage: ${store.driverName})`);
  });

  // 5. Graceful Shutdown on SIGTERM / SIGINT (Cloud Run / Docker / Kubernetes safe)
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Kshri Flow] Received ${signal}. Starting graceful shutdown...`);

    const forceExitTimer = setTimeout(() => {
      console.error('[Kshri Flow] Shutdown timed out after 10s, forcing exit.');
      process.exit(1);
    }, 10_000);
    forceExitTimer.unref();

    try {
      executionBus.off('telemetry', handleTelemetry);
      cronManager.stopAll();
      formsPoller.stopAll();

      for (const ws of wsClients) {
        try {
          ws.close(1001, 'Server shutting down');
        } catch {
          // Ignore individual socket close errors
        }
      }
      wsClients.clear();

      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });

      if (viteServer) {
        await viteServer.close().catch(() => {});
      }

      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });

      await store.close();
      console.log('[Kshri Flow] Graceful shutdown complete.');
      process.exit(0);
    } catch (err) {
      console.error('[Kshri Flow] Error during graceful shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('[Kshri Flow] Fatal boot error:', err);
  process.exit(1);
});
