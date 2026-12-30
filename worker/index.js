import {
  changeAdminPassword,
  clearSessionCookie,
  destroySession,
  getAdmin,
  getAuth,
  loginAdmin,
  setupAdmin,
} from './auth.js';
import {
  batchCreateAccounts,
  createAccount,
  deleteAccount,
  getAccountRow,
  listAccounts,
  serializeAccount,
  updateAccount,
} from './accounts.js';
import { getCredentialsKey } from './crypto.js';
import {
  HttpError,
  checkSameOrigin,
  errorResponse,
  isSecureRequest,
  json,
  readJson,
} from './http.js';
import { ensureSchema } from './schema.js';
import { previewSchedule } from './schedule.js';
import {
  exportLogsCsv,
  getAccountLogs,
  getOverview,
  queryLogs,
  runAccountNow,
  runScheduler,
} from './service.js';

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'invalid_id', '无效的账号 ID');
  }
  return id;
}

async function requireAuth(request, env) {
  const auth = await getAuth(request, env);
  if (!auth) throw new HttpError(401, 'unauthorized', '登录已过期，请重新登录');
  return auth;
}

async function route(request, env, url) {
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (method !== 'GET' && method !== 'HEAD') {
    checkSameOrigin(request, url);
  }

  if (pathname === '/api/health' && method === 'GET') {
    return json({ ok: true, service: 'agentscope-auto-login', time: Date.now() });
  }

  await ensureSchema(env);

  // ---------- Public auth endpoints ----------
  if (pathname === '/api/auth/status' && method === 'GET') {
    const admin = await getAdmin(env);
    const configured = Boolean(await getCredentialsKey(env));
    if (!admin) return json({ initialized: false, authenticated: false, configured });
    const auth = await getAuth(request, env);
    return json({
      initialized: true,
      authenticated: Boolean(auth),
      admin: auth?.admin || null,
      configured,
    });
  }

  if (pathname === '/api/auth/setup' && method === 'POST') {
    const body = await readJson(request);
    const session = await setupAdmin(env, body, request, url);
    return json(
      { admin: session.admin, expiresAt: session.expiresAt, configured: Boolean(await getCredentialsKey(env)) },
      201,
      { 'Set-Cookie': session.cookie },
    );
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJson(request);
    const session = await loginAdmin(env, body, request, url);
    return json(
      { admin: session.admin, expiresAt: session.expiresAt, configured: Boolean(await getCredentialsKey(env)) },
      200,
      { 'Set-Cookie': session.cookie },
    );
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    await destroySession(request, env);
    return json(
      { ok: true },
      200,
      { 'Set-Cookie': clearSessionCookie(isSecureRequest(request, url)) },
    );
  }

  // ---------- Protected endpoints ----------
  const auth = await requireAuth(request, env);

  if (pathname === '/api/auth/me' && method === 'GET') {
    return json({
      admin: auth.admin,
      configured: Boolean(await getCredentialsKey(env)),
      expiresAt: auth.expiresAt,
    });
  }

  if (pathname === '/api/auth/password' && method === 'POST') {
    const body = await readJson(request);
    await changeAdminPassword(env, auth, body);
    return json({ ok: true });
  }

  if (pathname === '/api/overview' && method === 'GET') {
    return json(await getOverview(env));
  }

  if (pathname === '/api/accounts' && method === 'GET') {
    return json({ items: await listAccounts(env) });
  }

  if (pathname === '/api/accounts' && method === 'POST') {
    const body = await readJson(request);
    const account = await createAccount(env, body);
    return json({ account }, 201);
  }

  if (pathname === '/api/accounts/batch' && method === 'POST') {
    const body = await readJson(request);
    const result = await batchCreateAccounts(env, body);
    return json(result, 201);
  }

  const accountMatch = pathname.match(/^\/api\/accounts\/(\d+)(?:\/(run|logs))?$/);
  if (accountMatch) {
    const id = parseId(accountMatch[1]);
    const action = accountMatch[2];

    if (!action && method === 'GET') {
      const row = await getAccountRow(env, id);
      if (!row) throw new HttpError(404, 'account_not_found', '账号不存在');
      return json({ account: serializeAccount(row) });
    }
    if (!action && method === 'PATCH') {
      const body = await readJson(request);
      const account = await updateAccount(env, id, body);
      return json({ account });
    }
    if (!action && method === 'DELETE') {
      await deleteAccount(env, id);
      return json({ ok: true });
    }
    if (action === 'run' && method === 'POST') {
      const result = await runAccountNow(env, id);
      return json(result);
    }
    if (action === 'logs' && method === 'GET') {
      const row = await getAccountRow(env, id);
      if (!row) throw new HttpError(404, 'account_not_found', '账号不存在');
      const limit = Number(url.searchParams.get('limit') || 10);
      return json({ items: await getAccountLogs(env, id, limit) });
    }
  }

  if (pathname === '/api/logs' && method === 'GET') {
    const params = Object.fromEntries(url.searchParams.entries());
    return json(await queryLogs(env, params));
  }

  if (pathname === '/api/logs/export' && method === 'GET') {
    const params = Object.fromEntries(url.searchParams.entries());
    const csv = await exportLogsCsv(env, params);
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="login-logs.csv"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  if (pathname === '/api/schedules/preview' && method === 'POST') {
    const body = await readJson(request);
    const preview = previewSchedule(body, Date.now(), 5);
    return json({
      valid: true,
      nextRuns: preview.nextRuns,
      schedule: {
        scheduleType: preview.schedule.schedule_type,
        cronExpression: preview.schedule.cron_expression,
        timezone: preview.schedule.timezone,
        intervalValue: preview.schedule.interval_value,
        intervalUnit: preview.schedule.interval_unit,
      },
    });
  }

  if (pathname === '/api/tasks/run-due' && method === 'POST') {
    return json(await runScheduler(env, { now: Date.now() }));
  }

  throw new HttpError(404, 'not_found', '接口不存在');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS?.fetch) return env.ASSETS.fetch(request);
      return new Response('Not Found', { status: 404 });
    }
    try {
      return await route(request, env, url);
    } catch (err) {
      return errorResponse(err);
    }
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      (async () => {
        try {
          await ensureSchema(env);
          const summary = await runScheduler(env);
          console.log(
            '[cron]',
            JSON.stringify({
              cron: controller?.cron,
              locked: summary.locked,
              due: summary.due,
              executed: summary.executed,
              succeeded: summary.succeeded,
              failed: summary.failed,
            }),
          );
        } catch (err) {
          console.error('[cron] tick failed:', err?.message || err);
        }
      })(),
    );
  },
};
