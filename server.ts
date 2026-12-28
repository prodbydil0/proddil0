import 'dotenv/config';
import compression from 'compression';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { closeDatabase, initDatabase } from './server/db';
import { PUBLIC_UPLOADS_DIR, ensureStorageDirectories } from './server/storage';
import { createApiRouter } from './server/routes';
import { getBaseUrl, renderHtml, resolvePageMeta, seoRoutes } from './server/seo';
import { getSetupCode, securityHeaders } from './server/security';
import { getAdminAuthStatus } from './server/auth';
import { startBackgroundJobs } from './server/jobs';

export async function createAppServer() {
  ensureStorageDirectories();
  await initDatabase();

  const app = express();
  app.disable('x-powered-by');
  // Number of reverse proxies in front of the app. Decides whose address rate limiting sees.
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));
  app.use(securityHeaders);
  app.use(compression());
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        if (req.url?.startsWith('/api/webhooks/')) (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  app.use('/uploads', express.static(PUBLIC_UPLOADS_DIR, { immutable: true, maxAge: '365d', fallthrough: false }));
  app.use(express.static(path.resolve(process.cwd(), 'public'), { maxAge: '7d' }));
  app.use('/api', createApiRouter());
  app.use(seoRoutes());

  const sendPage = (req: express.Request, res: express.Response, template: string) => {
    // A shared /?beat=name link opens the store with that beat, so its preview card shows the beat as well.
    const beat = req.path === '/' && typeof req.query.beat === 'string' ? resolvePageMeta(`/beat/${encodeURIComponent(req.query.beat)}`, getBaseUrl(req)) : null;
    const meta = beat?.status === 200 ? beat : resolvePageMeta(req.path, getBaseUrl(req));
    res.status(meta.status).setHeader('Cache-Control', 'no-cache');
    if (meta.noindex) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (req.path.startsWith('/vault/')) res.setHeader('Referrer-Policy', 'no-referrer');
    res.type('html').send(renderHtml(template, meta, res.locals.cspNonce));
  };

  if (process.env.NODE_ENV === 'production' || process.env.SERVE_DIST === 'true') {
    const distDir = path.resolve(process.cwd(), 'dist');
    const template = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    app.use('/assets', express.static(path.join(distDir, 'assets'), { immutable: true, maxAge: '365d', fallthrough: false }));
    app.use(express.static(distDir, { index: false, maxAge: '7d' }));
    app.get('*', (req, res) => sendPage(req, res, template));
  } else if (process.env.NODE_ENV !== 'test') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
    app.use(vite.middlewares);
    app.get('*', async (req, res, next) => {
      try {
        const template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
        sendPage(req, res, await vite.transformIndexHtml(req.originalUrl, template));
      } catch (err) {
        next(err);
      }
    });
  }

  app.use((err: Error & { statusCode?: number; status?: number; code?: string }, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const tooLarge = err.code === 'LIMIT_FILE_SIZE' || err.status === 413;
    const status = tooLarge ? 413 : err.statusCode || err.status || 500;
    if (status >= 500) console.error(`[error] ${req.method} ${req.path}: ${err.message}`);
    if (res.headersSent) return;
    if (!req.path.startsWith('/api')) {
      res.status(status).type('text/plain').send(status === 404 ? 'Not found' : 'Something went wrong.');
      return;
    }
    res.status(status).json({
      error: tooLarge ? 'That file is too large.' : status < 500 ? err.message : 'Something went wrong on our side. Please try again.',
      ...(err.code && status < 500 ? { code: err.code } : {}),
    });
  });

  return app;
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectExecution) {
  const port = Number(process.env.PORT || 3000);
  createAppServer()
    .then((app) => {
      const stopJobs = startBackgroundJobs();
      const server = app.listen(port, '0.0.0.0', () => {
        console.log(`[prod.dil0] Store: http://localhost:${port}`);
        console.log(`[prod.dil0] Admin: http://localhost:${port}/studio-admin`);
        if (getAdminAuthStatus().needsInitialSetup) {
          console.log(`[prod.dil0] No admin password yet. Setup code for remote setup: ${getSetupCode()}`);
        }
      });
      const shutdown = () => {
        stopJobs();
        server.close(() => {
          closeDatabase();
          process.exit(0);
        });
        setTimeout(() => process.exit(0), 8000).unref();
      };
      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
    })
    .catch((err) => {
      console.error('[prod.dil0] Failed to start server:', err);
      process.exit(1);
    });
}
