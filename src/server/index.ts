import { Hono } from 'hono';
import { createDb } from './db/client.js';
import type { AppEnv } from './lib/context.js';
import { timingSafeEqual } from './lib/crypto.js';
import { authMiddleware, dbMiddleware } from './middleware/auth.js';
import { meRoutes } from './routes/me.js';
import { rolesRoutes } from './routes/roles.js';
import { membersRoutes } from './routes/members.js';
import { clientsRoutes } from './routes/clients.js';
import { projectsRoutes } from './routes/projects.js';
import { renewalsRoutes } from './routes/renewals.js';
import { expensesRoutes } from './routes/expenses.js';
import { contractsRoutes } from './routes/contracts.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { googleOAuthCallbackRoute, settingsRoutes } from './routes/settings.js';
import { auditRoutes } from './routes/audit.js';
import documentsRoute from './routes/documents.js';
import publicRoute from './routes/public.js';
import agentRoute from './routes/agent.js';
import { runDailyAlerts } from './cron/daily-alerts.js';

const app = new Hono<AppEnv>();

// Structured JSON request logging + request ID
app.use('*', async (c, next) => {
  const requestId = crypto.randomUUID();
  c.set('requestId', requestId);
  const start = Date.now();

  await next();

  const durationMs = Date.now() - start;
  if (c.req.path.startsWith('/api/')) {
    console.log(
      JSON.stringify({
        message: 'api_request',
        requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs,
      }),
    );
  }
});

// Global structured error handler
app.onError((err, c) => {
  console.error(
    JSON.stringify({
      message: 'unhandled_api_error',
      requestId: c.get('requestId'),
      method: c.req.method,
      path: c.req.path,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  return c.json({ error: 'Internal server error' }, 500);
});

// Public health check (no DB/auth required)
app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    service: 'avunor-ops',
    timestamp: new Date().toISOString(),
    devBypass: c.env.DEV_BYPASS_AUTH === 'true',
  });
});

// Public tokenized client endpoints (DB only, NO Clerk auth)
app.use('/api/public/*', dbMiddleware());
app.route('/api/public', publicRoute);

// Standalone Google OAuth 2.0 callback (browser redirect verified via encrypted state cookie)
app.use('/api/oauth/google/callback', dbMiddleware());
app.route('/api/oauth/google/callback', googleOAuthCallbackRoute);

// Authenticated studio team APIs (/api/v1/*)
const v1Prefixes = [
  '/api/v1/me',
  '/api/v1/dashboard',
  '/api/v1/roles',
  '/api/v1/members',
  '/api/v1/clients',
  '/api/v1/projects',
  '/api/v1/renewals',
  '/api/v1/documents',
  '/api/v1/expenses',
  '/api/v1/contracts',
  '/api/v1/settings',
  '/api/v1/audit-logs',
  '/api/v1/agent',
] as const;

for (const prefix of v1Prefixes) {
  app.use(prefix, dbMiddleware(), authMiddleware());
  app.use(`${prefix}/*`, dbMiddleware(), authMiddleware());
}

app.route('/api/v1/me', meRoutes);
app.route('/api/v1/dashboard', dashboardRoutes);
app.route('/api/v1/roles', rolesRoutes);
app.route('/api/v1/members', membersRoutes);
app.route('/api/v1/clients', clientsRoutes);
app.route('/api/v1/projects', projectsRoutes);
app.route('/api/v1/renewals', renewalsRoutes);
app.route('/api/v1/documents', documentsRoute);
app.route('/api/v1/expenses', expensesRoutes);
app.route('/api/v1/contracts', contractsRoutes);
app.route('/api/v1/settings', settingsRoutes);
app.route('/api/v1/audit-logs', auditRoutes);
app.route('/api/v1/agent', agentRoute);

// Vercel Cron: Daily invoice/renewal alerts
app.get('/api/cron/daily-alerts', async (c) => {
  const cronSecret = c.env.CRON_SECRET?.trim();
  if (cronSecret) {
    const authHeader = c.req.header('authorization') ?? '';
    const expected = `Bearer ${cronSecret}`;
    if (!timingSafeEqual(authHeader, expected)) {
      return c.json({ error: 'Unauthorized cron request' }, 401);
    }
  }

  if (!c.env.DATABASE_URL) {
    return c.json({ error: 'Database is not configured (missing DATABASE_URL)' }, 503);
  }

  const db = createDb(c.env.DATABASE_URL);
  const summary = await runDailyAlerts(db, c.env);
  console.log(
    JSON.stringify({
      message: 'cron_daily_alerts_complete',
      ...summary,
    }),
  );
  return c.json({ ok: true, ...summary });
});

// Catch unknown API routes before falling back to SPA assets
app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

// Fallback to optional static assets binding (SPA)
app.all('*', async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.json({ error: 'Not found' }, 404);
});

export { app };

export default app;
