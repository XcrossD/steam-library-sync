import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../core/app.js';
import { logger } from '../core/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const updateSettingsSchema = z.object({
  autoSyncConfidence: z.number().min(0.5).max(1).optional(),
  dryRunDefault: z.boolean().optional(),
  cronEnabled: z.boolean().optional(),
  cronSchedule: z.string().min(1).optional(),
  rematchUnmatchedDays: z.number().int().min(1).max(365).optional(),
  webhookUrl: z.string().optional(),
  webhookType: z.enum(['auto', 'discord', 'ntfy', 'generic']).optional(),
  webhookAuthHeader: z.string().optional(),
  webhookNotifyOnChangesOnly: z.boolean().optional(),
});

function createBasicAuthMiddleware(password: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!password) {
      next();
      return;
    }
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Basic ')) {
      res.setHeader('WWW-Authenticate', 'Basic realm="steam-library-sync"');
      res.status(401).send('Authentication required');
      return;
    }
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    const suppliedPass = sep >= 0 ? decoded.slice(sep + 1) : decoded;
    if (suppliedPass !== password) {
      res.setHeader('WWW-Authenticate', 'Basic realm="steam-library-sync"');
      res.status(401).send('Invalid credentials');
      return;
    }
    next();
  };
}

export function createServer(ctx: AppContext): express.Express {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  if (ctx.env.webPassword) {
    app.use(createBasicAuthMiddleware(ctx.env.webPassword));
  }

  // --- Status ---
  app.get('/api/status', (_req, res) => {
    const providers = [
      ctx.steam.getStatus(),
      ...ctx.registry.list().map((p) => p.getStatus()),
    ];
    const counts = ctx.db.getStatusCounts();
    const wishlistOverlaps = ctx.db.getWishlistOverlaps();
    const recentRuns = ctx.db.getRecentSyncRuns(1);

    res.json({
      providers,
      counts,
      wishlistOverlaps,
      lastRun: recentRuns[0] ?? null,
      scheduler: ctx.scheduler.getStatus(),
      syncRunning: ctx.engine.isRunning(),
      progress: ctx.engine.getProgress(),
      wishlistRemovalProgress: ctx.engine.getWishlistRemovalProgress(),
    });
  });

  // --- Steam Auth ---
  app.post('/api/auth/steam/qr', async (_req, res) => {
    try {
      const result = await ctx.steam.startQrLogin();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/auth/steam/qr/:pendingId', (req, res) => {
    res.json(ctx.steam.getPendingLoginStatus(req.params.pendingId));
  });

  app.delete('/api/auth/steam/qr/:pendingId', (req, res) => {
    ctx.steam.cancelPendingLogin(req.params.pendingId);
    res.json({ ok: true });
  });

  app.post('/api/auth/steam/credentials', async (req, res) => {
    try {
      const body = z
        .object({ accountName: z.string().min(1), password: z.string().min(1) })
        .parse(req.body);
      const result = await ctx.steam.startCredentialsLogin(body.accountName, body.password);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/auth/steam/guard', async (req, res) => {
    try {
      const body = z
        .object({ pendingId: z.string().min(1), code: z.string().min(1) })
        .parse(req.body);
      const status = await ctx.steam.submitGuardCode(body.pendingId, body.code);
      res.json(status);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Provider OAuth ---
  app.get('/api/auth/:provider/instructions', (req, res) => {
    const provider = ctx.registry.get(req.params.provider);
    if (!provider) {
      res.status(404).json({ error: `Unknown provider: ${req.params.provider}` });
      return;
    }
    res.json(provider.getAuthInstructions());
  });

  app.post('/api/auth/:provider/complete', async (req, res) => {
    const provider = ctx.registry.get(req.params.provider);
    if (!provider) {
      res.status(404).json({ error: `Unknown provider: ${req.params.provider}` });
      return;
    }
    try {
      const input = z.record(z.string()).parse(req.body ?? {});
      const result = await provider.completeAuth(input);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/auth/:provider', (req, res) => {
    if (req.params.provider === 'steam') {
      ctx.steam.disconnect();
      res.json({ ok: true });
      return;
    }
    const provider = ctx.registry.get(req.params.provider);
    if (!provider) {
      res.status(404).json({ error: `Unknown provider: ${req.params.provider}` });
      return;
    }
    provider.disconnect();
    res.json({ ok: true });
  });

  // --- Sync ---
  app.post('/api/sync', (req, res) => {
    if (ctx.engine.isRunning()) {
      res.status(409).json({ error: 'A sync is already in progress.' });
      return;
    }
    try {
      const body = z
        .object({
          dryRun: z.boolean().optional(),
          source: z.string().optional(),
          rematch: z.boolean().optional(),
        })
        .parse(req.body ?? {});

      void ctx.engine
        .runSync({
          ...body,
          trigger: 'web',
        })
        .catch((err) => {
          logger.error('Background sync run failed', err);
        });

      res.status(202).json({
        started: true,
        progress: ctx.engine.getProgress(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/sync/progress', (_req, res) => {
    res.json({
      progress: ctx.engine.getProgress(),
      lastRun: ctx.db.getRecentSyncRuns(1)[0] ?? null,
    });
  });

  app.post('/api/sync/cancel', (_req, res) => {
    const cancelling = ctx.engine.requestCancel();
    res.json({ ok: true, cancelling });
  });

  app.get('/api/sync/runs', (req, res) => {
    const limitRaw = Number.parseInt(String(req.query.limit ?? '20'), 10);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 && limitRaw <= 100 ? limitRaw : 20;
    const runs = ctx.db.getRecentSyncRuns(limit).map((run) => ({
      ...run,
      dry_run: Boolean(run.dry_run),
      summary: run.summary_json ? JSON.parse(run.summary_json) : null,
    }));
    res.json(runs);
  });

  // --- Games & Reviews ---
  app.get('/api/games', (req, res) => {
    const provider = typeof req.query.provider === 'string' ? req.query.provider : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const wishlistOnly = req.query.wishlistOnly === 'true' || req.query.wishlistOnly === '1';
    const games = ctx.db.listGames({ provider, status, search, wishlistOnly });
    res.json(games);
  });

  app.get('/api/reviews', (_req, res) => {
    res.json(ctx.db.getPendingReviews());
  });

  app.post('/api/reviews/:gameId/approve', async (req, res) => {
    const gameId = Number.parseInt(req.params.gameId, 10);
    if (!Number.isFinite(gameId)) {
      res.status(400).json({ error: 'Invalid gameId' });
      return;
    }
    try {
      const body = z
        .object({
          steamAppId: z.number().int().positive(),
          steamName: z.string().optional(),
          steamImageUrl: z.string().optional(),
          syncImmediately: z.boolean().optional(),
        })
        .parse(req.body);
      const updated = await ctx.engine.approveMatch({
        gameId,
        steamAppId: body.steamAppId,
        steamName: body.steamName,
        steamImageUrl: body.steamImageUrl,
        syncImmediately: body.syncImmediately ?? true,
      });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/reviews/:gameId/skip', (req, res) => {
    const gameId = Number.parseInt(req.params.gameId, 10);
    if (!Number.isFinite(gameId)) {
      res.status(400).json({ error: 'Invalid gameId' });
      return;
    }
    try {
      res.json(ctx.engine.skipMatch(gameId));
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/games/:gameId/undo', async (req, res) => {
    const gameId = Number.parseInt(req.params.gameId, 10);
    if (!Number.isFinite(gameId)) {
      res.status(400).json({ error: 'Invalid gameId' });
      return;
    }
    try {
      const updated = await ctx.engine.undoByGameId(gameId);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Wishlist Removal ---
  app.delete('/api/wishlist/:appId', async (req, res) => {
    const appId = Number.parseInt(req.params.appId, 10);
    if (!Number.isFinite(appId) || appId <= 0) {
      res.status(400).json({ error: 'Invalid appId' });
      return;
    }
    try {
      const result = await ctx.engine.removeFromWishlist(appId);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/wishlist/remove-all', (_req, res) => {
    if (ctx.engine.isWishlistRemovalRunning()) {
      res.status(409).json({ error: 'Wishlist removal is already in progress.' });
      return;
    }
    void ctx.engine.removeAllWishlistOverlaps().catch((err) => {
      logger.error('Background wishlist removal failed', err);
    });
    res.status(202).json({
      started: true,
      progress: ctx.engine.getWishlistRemovalProgress(),
    });
  });

  app.get('/api/wishlist/progress', (_req, res) => {
    res.json({ progress: ctx.engine.getWishlistRemovalProgress() });
  });

  app.post('/api/wishlist/cancel', (_req, res) => {
    const cancelling = ctx.engine.requestCancelWishlistRemoval();
    res.json({ ok: true, cancelling });
  });

  app.get('/api/steam/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q) {
      res.json([]);
      return;
    }
    try {
      const items = await ctx.matcher.searchStore(q);
      res.json(
        items.slice(0, 10).map((item) => ({
          appId: item.id,
          name: item.name,
          imageUrl: item.tiny_image,
        })),
      );
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Settings & Notifications ---
  app.get('/api/settings', (_req, res) => {
    res.json({
      settings: ctx.db.getSettings(),
      scheduler: ctx.scheduler.getStatus(),
      authProtected: Boolean(ctx.env.webPassword),
      igdb: ctx.igdb.getStatus(),
    });
  });

  app.put('/api/settings/igdb', (req, res) => {
    try {
      const body = z
        .object({
          clientId: z.string().min(1),
          clientSecret: z.string().min(1),
        })
        .parse(req.body ?? {});
      const status = ctx.igdb.configure(body.clientId, body.clientSecret);
      res.json({ ok: true, igdb: status });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/settings/igdb', (_req, res) => {
    ctx.igdb.disconnect();
    res.json({ ok: true, igdb: ctx.igdb.getStatus() });
  });

  app.post('/api/settings/igdb/test', async (_req, res) => {
    const result = await ctx.igdb.testConnection();
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.put('/api/settings', (req, res) => {
    try {
      const parsed = updateSettingsSchema.parse(req.body ?? {});
      const updated = ctx.db.updateSettings(parsed);
      let schedulerStatus = ctx.scheduler.getStatus();
      if (parsed.cronEnabled !== undefined || parsed.cronSchedule !== undefined) {
        schedulerStatus = ctx.scheduler.reschedule(updated.cronEnabled, updated.cronSchedule);
      }
      res.json({ settings: updated, scheduler: schedulerStatus });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/notifications/test', async (_req, res) => {
    const result = await ctx.notifier.sendTestNotification();
    res.status(result.ok ? 200 : 400).json(result);
  });

  // --- Static Frontend ---
  const webDist = path.resolve(__dirname, '../web');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(webDist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.send(
        'Steam Library Sync API is running. Run "npm run build:web" to build the Web UI.',
      );
    });
  }

  return app;
}

export function startServer(
  ctx: AppContext,
  options?: { host?: string; port?: number },
): Promise<{ close: () => Promise<void>; url: string }> {
  const host = options?.host ?? ctx.env.host;
  const port = options?.port ?? ctx.env.port;

  // Apply saved cron schedule when running server mode
  const settings = ctx.db.getSettings();
  if (settings.cronEnabled) {
    try {
      ctx.scheduler.reschedule(true, settings.cronSchedule);
    } catch (err) {
      logger.warn(`Failed to start saved cron schedule: ${err instanceof Error ? err.message : err}`);
    }
  }

  const app = createServer(ctx);
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      const displayHost = host === '0.0.0.0' ? 'localhost' : host;
      const url = `http://${displayHost}:${port}`;
      logger.info(`Web Dashboard running at ${url}`);
      resolve({
        url,
        close: () =>
          new Promise<void>((res, rej) => {
            ctx.scheduler.stop();
            server.close((err) => (err ? rej(err) : res()));
          }),
      });
    });
    server.on('error', reject);
  });
}
