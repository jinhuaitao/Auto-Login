const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getPlatformProxy } = require('wrangler');

const TEST_KEY = Buffer.alloc(32, 7).toString('base64');
const ORIGIN = 'https://test.local';

let proxy;
let baseEnv;
let testEnv;
let worker;
let ensureSchema;
let cryptoMod;
let scheduleMod;
let targetMod;
let serviceMod;
let accountsMod;
let stateDir;

async function request(pathname, options = {}) {
  const { method = 'GET', body, cookie, headers = {}, env = testEnv } = options;
  const h = new Headers(headers);
  if (!h.has('Origin')) h.set('Origin', ORIGIN);
  if (cookie) h.set('Cookie', cookie);
  if (body !== undefined) h.set('Content-Type', 'application/json');
  const res = await worker.default.fetch(
    new Request(ORIGIN + pathname, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    env,
  );
  const setCookie = res.headers.get('set-cookie');
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  return {
    res,
    data,
    setCookie,
    cookie: setCookie ? setCookie.split(';')[0] : cookie,
  };
}

function client(initialCookie = '') {
  let cookie = initialCookie;
  return {
    get cookie() {
      return cookie;
    },
    async req(pathname, options = {}) {
      const result = await request(pathname, { ...options, cookie });
      if (result.setCookie) cookie = result.cookie;
      return result;
    },
  };
}

async function setupAdmin() {
  const c = client();
  const res = await c.req('/api/auth/setup', {
    method: 'POST',
    body: { username: 'admin', password: 'AdminPass!2026' },
  });
  assert.equal(res.res.status, 201);
  return c;
}

const DEFAULT_SCHEDULE = {
  scheduleType: 'cron',
  cronExpression: '0 9 * * *',
  timezone: 'Asia/Shanghai',
  enabled: true,
};

async function createAccount(c, account, password, schedule = {}) {
  return c.req('/api/accounts', {
    method: 'POST',
    body: { account, password, ...DEFAULT_SCHEDULE, ...schedule },
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeTarget(overrides = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (overrides.delayMs) await new Promise((r) => setTimeout(r, overrides.delayMs));
    if (overrides.throwError) throw overrides.throwError;
    if (String(url).endsWith('/api/v1/auth/login')) {
      return overrides.login
        ? overrides.login(url, init)
        : jsonResponse({
            data: {
              accessToken: 'secret-access-token',
              refreshToken: 'secret-refresh-token',
              expiresIn: 3600,
              user: { nickname: 'Alice' },
            },
            meta: {},
          });
    }
    if (String(url).endsWith('/api/v1/auth/userinfo')) {
      return overrides.userinfo
        ? overrides.userinfo(url, init)
        : jsonResponse({ data: { id: 1, nickname: 'Alice', email: 'alice@example.com' } });
    }
    if (String(url).endsWith('/api/v1/users/me/credits')) {
      return overrides.credits
        ? overrides.credits(url, init)
        : jsonResponse({
            data: {
              lifetime_score: 28,
              redeemable_score: 8,
              balance_credits: 264.0,
              redeem_min: 10,
              redeem_max: 5000,
              daily_redeemed_score: 0,
              daily_redeem_remaining: 5000,
            },
          });
    }
    return jsonResponse({ error: { message: 'not found' } }, 404);
  };
  return { calls, fetchImpl };
}

function makeFakeSchedulerBinding() {
  const calls = [];
  const stub = {
    async fetch(url, init = {}) {
      const pathname = new URL(String(url)).pathname;
      calls.push({ path: pathname, method: init.method || 'GET' });
      if (pathname === '/run-due') {
        return jsonResponse({
          locked: false,
          due: 2,
          executed: 2,
          succeeded: 2,
          failed: 0,
          skipped: 0,
          errors: [],
          batches: 1,
          durationMs: 5,
          nextAlarmAt: null,
        });
      }
      return jsonResponse({ alarmAt: null, nextRunAt: null, now: Date.now() });
    },
  };
  return {
    calls,
    binding: {
      idFromName(name) {
        calls.push({ path: '/idFromName', name });
        return name;
      },
      get() {
        return stub;
      },
    },
  };
}

function makeDoState(initialAlarm = null) {
  let alarm = initialAlarm;
  const operations = [];
  return {
    state: {
      storage: {
        async getAlarm() {
          return alarm;
        },
        async setAlarm(timestamp) {
          alarm = timestamp;
          operations.push({ op: 'set', timestamp });
        },
        async deleteAlarm() {
          alarm = null;
          operations.push({ op: 'delete' });
        },
      },
    },
    operations,
    get alarm() {
      return alarm;
    },
  };
}

function makeSchedulerDo(fetchImpl) {
  const doState = makeDoState();
  const instance = new worker.Scheduler(doState.state, testEnv);
  instance.fetchImpl = fetchImpl;
  return { instance, doState };
}

before(async () => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-test-'));
  proxy = await getPlatformProxy({
    configPath: './wrangler.jsonc',
    persist: { path: stateDir },
  });
  baseEnv = proxy.env;
  testEnv = {
    DB: baseEnv.DB,
    TARGET_BASE_URL: 'https://platform.agentscope.io',
    LOG_RETENTION_DAYS: '90',
    CREDENTIALS_KEY: TEST_KEY,
  };
  worker = await import('../worker/index.js');
  ({ ensureSchema } = await import('../worker/schema.js'));
  cryptoMod = await import('../worker/crypto.js');
  scheduleMod = await import('../worker/schedule.js');
  targetMod = await import('../worker/target.js');
  serviceMod = await import('../worker/service.js');
  accountsMod = await import('../worker/accounts.js');
  await ensureSchema(testEnv);
});

after(async () => {
  await proxy?.dispose();
  if (stateDir) fs.rmSync(stateDir, { recursive: true, force: true });
});

beforeEach(async () => {
  const tables = [
    'sessions',
    'admins',
    'accounts',
    'login_logs',
    'scheduler_state',
    'scheduler_locks',
    'auth_attempts',
  ];
  await testEnv.DB.batch(tables.map((table) => testEnv.DB.prepare(`DELETE FROM ${table}`)));
});

describe('管理员认证与会话', () => {
  it('完成首次初始化、登录、登出与会话保护', async () => {
    const anon = client();
    let res = await anon.req('/api/auth/status');
    assert.equal(res.res.status, 200);
    assert.deepEqual(res.data, { initialized: false, authenticated: false, configured: true });

    res = await anon.req('/api/accounts');
    assert.equal(res.res.status, 401);
    assert.equal(res.data.error.code, 'unauthorized');
    assert.equal(res.res.headers.get('cache-control'), 'no-store');
    assert.equal(res.res.headers.get('x-content-type-options'), 'nosniff');

    res = await anon.req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'admin', password: 'short' },
    });
    assert.equal(res.res.status, 400);
    assert.equal(res.data.error.code, 'weak_password');

    res = await anon.req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'admin', password: 'AdminPass!2026' },
    });
    assert.equal(res.res.status, 201);
    assert.equal(res.data.admin.username, 'admin');
    assert.match(res.setCookie, /HttpOnly/);
    assert.match(res.setCookie, /SameSite=Lax/);
    assert.match(res.setCookie, /Path=\//);

    res = await anon.req('/api/auth/status');
    assert.equal(res.data.initialized, true);
    assert.equal(res.data.authenticated, true);
    assert.equal(res.data.admin.username, 'admin');

    res = await anon.req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'other', password: 'AdminPass!2026' },
    });
    assert.equal(res.res.status, 409);
    assert.equal(res.data.error.code, 'already_initialized');

    res = await anon.req('/api/auth/logout', { method: 'POST' });
    assert.equal(res.res.status, 200);
    assert.match(res.setCookie, /Max-Age=0/);

    res = await anon.req('/api/accounts');
    assert.equal(res.res.status, 401, 'old cookie must be revoked after logout');

    const loginClient = client();
    res = await loginClient.req('/api/auth/login', {
      method: 'POST',
      body: { username: 'ADMIN', password: 'wrong-password' },
    });
    assert.equal(res.res.status, 401);
    assert.equal(res.data.error.code, 'invalid_credentials');

    res = await loginClient.req('/api/auth/login', {
      method: 'POST',
      body: { username: 'ADMIN', password: 'AdminPass!2026' },
    });
    assert.equal(res.res.status, 200);
    assert.equal(res.data.admin.username, 'admin');
    res = await loginClient.req('/api/accounts');
    assert.equal(res.res.status, 200);
  });

  it('连续失败 5 次后锁定登录，且不同 IP 互不影响', async () => {
    const c = client();
    const setup = await c.req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'admin', password: 'AdminPass!2026' },
    });
    assert.equal(setup.res.status, 201);
    for (let i = 0; i < 5; i += 1) {
      const res = await request('/api/auth/login', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '203.0.113.7' },
        body: { username: 'admin', password: 'bad-password' },
      });
      assert.equal(res.res.status, 401);
    }
    let res = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.7' },
      body: { username: 'admin', password: 'AdminPass!2026' },
    });
    assert.equal(res.res.status, 429);
    assert.equal(res.data.error.code, 'too_many_attempts');

    res = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.8' },
      body: { username: 'admin', password: 'AdminPass!2026' },
    });
    assert.equal(res.res.status, 200, 'another IP should not be locked');
  });

  it('修改管理员密码后旧密码失效并吊销其他会话', async () => {
    const a = await setupAdmin();
    const b = client();
    const login = await b.req('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'AdminPass!2026' },
    });
    assert.equal(login.res.status, 200);

    let res = await a.req('/api/auth/password', {
      method: 'POST',
      body: { currentPassword: 'wrong', newPassword: 'NewAdminPass!2026' },
    });
    assert.equal(res.res.status, 401);
    assert.equal(res.data.error.code, 'invalid_current_password');

    res = await a.req('/api/auth/password', {
      method: 'POST',
      body: { currentPassword: 'AdminPass!2026', newPassword: 'NewAdminPass!2026' },
    });
    assert.equal(res.res.status, 200);

    res = await a.req('/api/accounts');
    assert.equal(res.res.status, 200, 'current session remains valid');
    res = await b.req('/api/accounts');
    assert.equal(res.res.status, 401, 'other sessions are revoked');

    res = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.20' },
      body: { username: 'admin', password: 'AdminPass!2026' },
    });
    assert.equal(res.res.status, 401);
    res = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.20' },
      body: { username: 'admin', password: 'NewAdminPass!2026' },
    });
    assert.equal(res.res.status, 200);
  });

  it('拒绝跨站写请求与非法 JSON', async () => {
    const c = await setupAdmin();
    let res = await c.req('/api/accounts', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
      body: {},
    });
    assert.equal(res.res.status, 403);
    assert.equal(res.data.error.code, 'bad_origin');

    res = await worker.default.fetch(
      new Request(`${ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: '{broken',
      }),
      testEnv,
    );
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.code, 'invalid_json');

    res = await c.req('/api/does-not-exist');
    assert.equal(res.res.status, 404);
  });
});

describe('凭据加密与账号管理', () => {
  it('AES-GCM 加解密可逆、随机 IV 且能检测篡改', async () => {
    const plain = 'p@ssw0rd-中文-🔐';
    const first = await cryptoMod.encryptCredential(plain, testEnv);
    const second = await cryptoMod.encryptCredential(plain, testEnv);
    assert.notEqual(first, second);
    assert.match(first, /^v1\./);
    assert.ok(!first.includes(plain));
    assert.equal(await cryptoMod.decryptCredential(first, testEnv), plain);
    const parts = first.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;
    await assert.rejects(() => cryptoMod.decryptCredential(tampered, testEnv));

    await assert.rejects(
      () => cryptoMod.encryptCredential(plain, { CREDENTIALS_KEY: '' }),
      (err) => err.code === 'encryption_key_missing' && err.status === 503,
    );
    await assert.rejects(
      () => cryptoMod.encryptCredential(plain, { CREDENTIALS_KEY: 'not-a-valid-key' }),
      (err) => err.code === 'encryption_key_missing',
    );
    const hexKey = Buffer.alloc(32, 9).toString('hex');
    const hexCipher = await cryptoMod.encryptCredential('hex-key', { CREDENTIALS_KEY: hexKey });
    assert.equal(
      await cryptoMod.decryptCredential(hexCipher, { CREDENTIALS_KEY: hexKey }),
      'hex-key',
    );
  });

  it('管理员密码使用加盐 PBKDF2 哈希', async () => {
    const one = await cryptoMod.hashPassword('AdminPass!2026');
    const two = await cryptoMod.hashPassword('AdminPass!2026');
    assert.notEqual(one.salt, two.salt);
    assert.notEqual(one.hash, two.hash);
    assert.equal(await cryptoMod.verifyPassword('AdminPass!2026', one.salt, one.hash), true);
    assert.equal(await cryptoMod.verifyPassword('AdminPass!2027', one.salt, one.hash), false);
  });

  it('账号增删改查：密码不回显、密文落库、计划随变更重算', async () => {
    const c = await setupAdmin();
    const nowBefore = Date.now();
    let res = await createAccount(c, 'demo@example.com', 'MySecret,Pass----123', {
      scheduleType: 'interval',
      intervalValue: 6,
      intervalUnit: 'hours',
    });
    assert.equal(res.res.status, 201);
    const created = res.data.account;
    assert.equal(created.account, 'demo@example.com');
    assert.equal(created.hasPassword, true);
    assert.equal(created.password, undefined);
    assert.equal(created.passwordEnc, undefined);
    assert.equal(created.scheduleType, 'interval');
    assert.equal(created.intervalValue, 6);
    assert.ok(created.nextRunAt > nowBefore + 5 * 3600_000);
    assert.equal(created.lastRedeemableScore, null);
    assert.equal(created.lastBalanceCredits, null);

    const logColumns = await testEnv.DB.prepare('PRAGMA table_info(login_logs)').all();
    assert.ok(logColumns.results.some((col) => col.name === 'redeemable_score'));
    assert.ok(logColumns.results.some((col) => col.name === 'balance_credits'));

    const row = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(created.id).first();
    assert.ok(row.password_enc.startsWith('v1.'));
    assert.ok(!row.password_enc.includes('MySecret'));
    assert.equal(
      await cryptoMod.decryptCredential(row.password_enc, testEnv),
      'MySecret,Pass----123',
    );

    res = await createAccount(c, 'DEMO@example.com', 'other');
    assert.equal(res.res.status, 409);
    assert.equal(res.data.error.code, 'account_exists');

    res = await c.req('/api/accounts', {
      method: 'POST',
      body: { account: 'bad cron', password: 'x', ...DEFAULT_SCHEDULE },
    });
    assert.equal(res.res.status, 400);
    assert.equal(res.data.error.code, 'invalid_account');

    res = await createAccount(c, 'cron@example.com', 'pw', { cronExpression: '* * *' });
    assert.equal(res.res.status, 400);
    assert.equal(res.data.error.code, 'invalid_schedule');

    res = await createAccount(c, 'cron@example.com', 'pw', { cronExpression: '0 0 31 2 *' });
    assert.equal(res.res.status, 400);
    assert.equal(res.data.error.code, 'invalid_schedule');

    res = await createAccount(c, 'cron@example.com', 'pw', { timezone: 'Mars/Olympus' });
    assert.equal(res.res.status, 400);

    res = await createAccount(c, 'interval@example.com', 'pw', {
      scheduleType: 'interval',
      intervalValue: 0,
      intervalUnit: 'minutes',
    });
    assert.equal(res.res.status, 400);

    res = await createAccount(c, 'cron@example.com', 'pw', {
      cronExpression: '  0   9 * * 1-5 ',
      timezone: 'Asia/Shanghai',
    });
    assert.equal(res.res.status, 201);
    assert.equal(res.data.account.cronExpression, '0 9 * * 1-5');
    const cronRow = await testEnv.DB.prepare('SELECT next_run_at FROM accounts WHERE id = ?')
      .bind(res.data.account.id)
      .first();
    assert.equal(cronRow.next_run_at % 60_000, 0);

    // Blank password keeps existing ciphertext.
    res = await c.req(`/api/accounts/${created.id}`, {
      method: 'PATCH',
      body: { account: 'renamed@example.com', password: '', enabled: true },
    });
    assert.equal(res.res.status, 200);
    assert.equal(res.data.account.account, 'renamed@example.com');
    const rowAfterRename = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?')
      .bind(created.id)
      .first();
    assert.equal(rowAfterRename.password_enc, row.password_enc);
    assert.equal(rowAfterRename.next_run_at, row.next_run_at, 'schedule unchanged keeps next_run_at');

    // New password re-encrypts; new schedule recomputes next run.
    res = await c.req(`/api/accounts/${created.id}`, {
      method: 'PATCH',
      body: {
        password: 'NewSecret!42',
        scheduleType: 'interval',
        intervalValue: 30,
        intervalUnit: 'minutes',
        timezone: 'Asia/Shanghai',
      },
    });
    assert.equal(res.res.status, 200);
    const rowAfterEdit = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?')
      .bind(created.id)
      .first();
    assert.notEqual(rowAfterEdit.password_enc, row.password_enc);
    assert.equal(await cryptoMod.decryptCredential(rowAfterEdit.password_enc, testEnv), 'NewSecret!42');
    assert.ok(rowAfterEdit.next_run_at > Date.now() + 29 * 60_000);

    res = await c.req(`/api/accounts/${created.id}`, {
      method: 'PATCH',
      body: { enabled: false },
    });
    assert.equal(res.data.account.enabled, false);
    assert.equal(res.data.account.nextRunAt, null);
    const disabledRow = await testEnv.DB.prepare('SELECT next_run_at FROM accounts WHERE id = ?')
      .bind(created.id)
      .first();
    assert.equal(disabledRow.next_run_at, null);

    res = await c.req(`/api/accounts/${created.id}`, {
      method: 'PATCH',
      body: { enabled: true },
    });
    assert.equal(res.data.account.enabled, true);
    assert.ok(res.data.account.nextRunAt > Date.now());

    res = await c.req('/api/accounts');
    assert.equal(res.data.items.length, 2);
    assert.ok(res.data.items.every((item) => !('password' in item) && !('passwordEnc' in item)));

    res = await c.req(`/api/accounts/${created.id}`, { method: 'DELETE' });
    assert.equal(res.res.status, 200);
    res = await c.req(`/api/accounts/${created.id}`, { method: 'DELETE' });
    assert.equal(res.res.status, 404);

    // Emails are normalized to lowercase because the target login is case-sensitive.
    res = await createAccount(c, 'Upper.Case@Example.COM', 'pw');
    assert.equal(res.res.status, 201);
    assert.equal(res.data.account.account, 'upper.case@example.com');
  });

  it('未配置加密密钥时拒绝保存凭据', async () => {
    const c = await setupAdmin();
    const envWithoutKey = { ...testEnv, CREDENTIALS_KEY: '' };
    let res = await c.req('/api/accounts', {
      method: 'POST',
      env: envWithoutKey,
      body: { account: 'nokey@example.com', password: 'pw', ...DEFAULT_SCHEDULE },
    });
    assert.equal(res.res.status, 503);
    assert.equal(res.data.error.code, 'encryption_key_missing');
    const count = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM accounts').first();
    assert.equal(count.n, 0);

    res = await c.req('/api/auth/status', { env: envWithoutKey });
    assert.equal(res.data.configured, false);
  });
});

describe('批量导入', () => {
  it('支持多种分隔符、保留密码中的分隔符并报告跳过原因', async () => {
    const c = await setupAdmin();
    await createAccount(c, 'existing@example.com', 'original-pass');

    const text = [
      'existing@example.com----new-pass',
      '# comment line',
      '',
      'a@example.com----p,a----ss',
      'b@example.com\tpass2',
      'c@example.com,pass3',
      'd@example.com，pass4',
      'badline',
      'x----',
      'A@example.com----dup',
    ].join('\n');
    const res = await c.req('/api/accounts/batch', {
      method: 'POST',
      body: { ...DEFAULT_SCHEDULE, text },
    });
    assert.equal(res.res.status, 201);
    assert.equal(res.data.total, 8);
    assert.equal(res.data.added, 4);
    assert.equal(res.data.skippedCount, 4);
    const reasons = res.data.skipped.map((item) => `${item.line}:${item.reason}`);
    assert.ok(reasons.some((r) => r.startsWith('1:') && r.includes('已存在')));
    assert.ok(reasons.some((r) => r.startsWith('8:') && r.includes('缺少分隔符')));
    assert.ok(reasons.some((r) => r.startsWith('9:') && r.includes('账号长度')));
    assert.ok(reasons.some((r) => r.startsWith('10:') && r.includes('重复')));

    const rowA = await testEnv.DB.prepare('SELECT * FROM accounts WHERE account = ?')
      .bind('a@example.com')
      .first();
    assert.equal(await cryptoMod.decryptCredential(rowA.password_enc, testEnv), 'p,a----ss');
    const rowB = await testEnv.DB.prepare('SELECT * FROM accounts WHERE account = ?')
      .bind('b@example.com')
      .first();
    assert.equal(await cryptoMod.decryptCredential(rowB.password_enc, testEnv), 'pass2');
    const rowExisting = await testEnv.DB.prepare('SELECT * FROM accounts WHERE account = ?')
      .bind('existing@example.com')
      .first();
    assert.equal(
      await cryptoMod.decryptCredential(rowExisting.password_enc, testEnv),
      'original-pass',
      'existing credentials must not be overwritten',
    );

    // Empty batch and oversized batch
    let bad = await c.req('/api/accounts/batch', {
      method: 'POST',
      body: { ...DEFAULT_SCHEDULE, text: '\n# only comments\n' },
    });
    assert.equal(bad.res.status, 400);
    assert.equal(bad.data.error.code, 'empty_batch');

    const many = Array.from({ length: 201 }, (_, i) => `u${i}@example.com----pw`).join('\n');
    bad = await c.req('/api/accounts/batch', {
      method: 'POST',
      body: { ...DEFAULT_SCHEDULE, text: many },
    });
    assert.equal(bad.res.status, 400);
    assert.equal(bad.data.error.code, 'batch_too_large');

    // Missing key writes nothing
    const before = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM accounts').first();
    bad = await c.req('/api/accounts/batch', {
      method: 'POST',
      env: { ...testEnv, CREDENTIALS_KEY: '' },
      body: { ...DEFAULT_SCHEDULE, text: 'z@example.com----pw' },
    });
    assert.equal(bad.res.status, 503);
    const afterCount = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM accounts').first();
    assert.equal(afterCount.n, before.n);
  });
});

describe('调度表达式', () => {
  it('Cron 按指定时区计算下一次时间并支持预览', () => {
    const base = Date.parse('2026-12-30T12:00:00Z'); // 20:00 in Shanghai
    const runs = scheduleMod.cronMatches('0 9 * * *', 'Asia/Shanghai', base, 3);
    assert.equal(new Date(runs[0]).toISOString(), '2026-12-31T01:00:00.000Z');
    assert.equal(new Date(runs[1]).toISOString(), '2027-01-01T01:00:00.000Z');
    assert.equal(new Date(runs[2]).toISOString(), '2027-01-02T01:00:00.000Z');

    const preview = scheduleMod.previewSchedule(
      { scheduleType: 'cron', cronExpression: '*/15 9-18 * * 1-5', timezone: 'Asia/Shanghai' },
      base,
      5,
    );
    assert.equal(preview.nextRuns.length, 5);
    assert.ok(preview.nextRuns.every((ms, i) => i === 0 || ms > preview.nextRuns[i - 1]));

    // America/New_York DST: 09:00 local is 14:00Z before 2026-03-08, 13:00Z after.
    const dstBase = Date.parse('2026-03-07T00:00:00Z');
    const nyRuns = scheduleMod.cronMatches('0 9 * * *', 'America/New_York', dstBase, 3);
    assert.equal(new Date(nyRuns[0]).toISOString(), '2026-03-07T14:00:00.000Z');
    assert.equal(new Date(nyRuns[1]).toISOString(), '2026-03-08T13:00:00.000Z');

    assert.throws(
      () => scheduleMod.normalizeSchedule({ scheduleType: 'cron', cronExpression: '* * * * * *', timezone: 'UTC' }),
      (err) => err.code === 'invalid_schedule',
    );
    assert.throws(
      () => scheduleMod.validateTimeZone('Not/AZone'),
      (err) => err.code === 'invalid_schedule',
    );
  });

  it('固定间隔保持节奏并跳过已错过的时间点', () => {
    const schedule = { schedule_type: 'interval', interval_value: 5, interval_unit: 'minutes' };
    const due = 1_000_000;
    const now = due + 10_000;
    assert.equal(scheduleMod.computeFollowingRun(schedule, due, now), due + 300_000);
    assert.equal(
      scheduleMod.computeFollowingRun(schedule, due, due + 900_000),
      due + 900_000 + 300_000,
    );
    const preview = scheduleMod.previewSchedule(
      { scheduleType: 'interval', intervalValue: 2, intervalUnit: 'hours' },
      0,
      3,
    );
    assert.deepEqual(preview.nextRuns, [7_200_000, 14_400_000, 21_600_000]);
    assert.throws(
      () =>
        scheduleMod.normalizeSchedule({
          scheduleType: 'interval',
          intervalValue: 500,
          intervalUnit: 'days',
        }),
      (err) => err.code === 'invalid_schedule',
    );
  });
});

describe('目标站点登录客户端', () => {
  it('登录成功后校验用户信息，且不泄露令牌', async () => {
    const target = makeTarget();
    const result = await targetMod.performLogin({
      env: testEnv,
      account: 'alice@example.com',
      password: 'secret',
      fetchImpl: target.fetchImpl,
    });
    assert.equal(result.ok, true);
    assert.equal(result.httpStatus, 200);
    assert.equal(result.targetUser, 'Alice');
    assert.equal(result.redeemableScore, 8);
    assert.equal(result.balanceCredits, 264);
    assert.match(result.message, /登录成功/);
    assert.match(result.message, /可兑换贡献值 8/);
    assert.match(result.message, /可用 Credits 264/);
    assert.ok(!result.message.includes('secret-access-token'));
    assert.equal(target.calls.length, 3);
    assert.equal(target.calls[0].url, 'https://platform.agentscope.io/api/v1/auth/login');
    assert.equal(target.calls[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(target.calls[0].init.body), {
      account: 'alice@example.com',
      password: 'secret',
    });
    assert.equal(target.calls[1].url, 'https://platform.agentscope.io/api/v1/auth/userinfo');
    assert.equal(target.calls[1].init.headers.Authorization, 'Bearer secret-access-token');
    assert.equal(target.calls[2].url, 'https://platform.agentscope.io/api/v1/users/me/credits');
    assert.equal(target.calls[2].init.headers.Authorization, 'Bearer secret-access-token');
    assert.match(target.calls[0].init.headers['User-Agent'], /^Mozilla\/5\.0 /);
    assert.equal(target.calls[0].init.headers.Referer, 'https://platform.agentscope.io/login');
    assert.match(target.calls[0].init.headers.Accept, /text\/plain/);
  });

  it('正确映射 401、429、5xx、异常响应与网络错误', async () => {
    const cases = [
      {
        name: 'invalid credentials',
        target: makeTarget({
          login: () =>
            jsonResponse(
              {
                error: { code: 'ASP.AUTH.UNAUTHORIZED', message: 'invalid credentials' },
                request_id: 'req-test-401',
              },
              401,
            ),
        }),
        errorCode: 'INVALID_CREDENTIALS',
        httpStatus: 401,
        messageIncludes: ['ASP.AUTH.UNAUTHORIZED', 'req-test-401'],
      },
      {
        name: 'rate limited',
        target: makeTarget({ login: () => jsonResponse({ message: 'too many' }, 429) }),
        errorCode: 'RATE_LIMITED',
        httpStatus: 429,
      },
      {
        name: 'target 5xx',
        target: makeTarget({ login: () => new Response('bad gateway', { status: 502 }) }),
        errorCode: 'TARGET_ERROR',
        httpStatus: 502,
      },
      {
        name: 'unexpected 200',
        target: makeTarget({ login: () => jsonResponse({ data: { ok: true } }) }),
        errorCode: 'UNEXPECTED_RESPONSE',
        httpStatus: 200,
      },
      {
        name: 'session invalid',
        target: makeTarget({ userinfo: () => jsonResponse({ error: { message: 'nope' } }, 401) }),
        errorCode: 'SESSION_INVALID',
        httpStatus: 401,
      },
      {
        name: 'timeout',
        target: makeTarget({ throwError: Object.assign(new Error('timeout'), { name: 'TimeoutError' }) }),
        errorCode: 'TIMEOUT',
        httpStatus: null,
      },
      {
        name: 'network',
        target: makeTarget({ throwError: new TypeError('fetch failed') }),
        errorCode: 'NETWORK_ERROR',
        httpStatus: null,
      },
    ];
    for (const item of cases) {
      const result = await targetMod.performLogin({
        env: testEnv,
        account: 'user@example.com',
        password: 'pw',
        fetchImpl: item.target.fetchImpl,
      });
      assert.equal(result.ok, false, item.name);
      assert.equal(result.errorCode, item.errorCode, item.name);
      assert.equal(result.httpStatus, item.httpStatus, item.name);
      assert.ok(result.message.length > 0, item.name);
      for (const text of item.messageIncludes || []) {
        assert.ok(result.message.includes(text), `${item.name}: message should include ${text}`);
      }
    }

    const warning = await targetMod.performLogin({
      env: testEnv,
      account: 'user@example.com',
      password: 'pw',
      fetchImpl: makeTarget({ userinfo: () => new Response('oops', { status: 500 }) }).fetchImpl,
    });
    assert.equal(warning.ok, true);
    assert.match(warning.message, /会话校验返回 HTTP 500/);

    const creditsFail = await targetMod.performLogin({
      env: testEnv,
      account: 'user@example.com',
      password: 'pw',
      fetchImpl: makeTarget({ credits: () => new Response('oops', { status: 500 }) }).fetchImpl,
    });
    assert.equal(creditsFail.ok, true, 'credits failure must not fail the login');
    assert.equal(creditsFail.redeemableScore, null);
    assert.equal(creditsFail.balanceCredits, null);
    assert.match(creditsFail.message, /登录成功/);
    assert.match(creditsFail.message, /贡献值接口返回 HTTP 500/);

    const creditsBad = await targetMod.performLogin({
      env: testEnv,
      account: 'user@example.com',
      password: 'pw',
      fetchImpl: makeTarget({
        credits: () => jsonResponse({ data: { redeemable_score: 'not-a-number' } }),
      }).fetchImpl,
    });
    assert.equal(creditsBad.ok, true);
    assert.equal(creditsBad.redeemableScore, null);
    assert.match(creditsBad.message, /贡献值数据解析失败/);
  });
});

describe('手动执行、日志与总览', () => {
  it('手动执行登录成功与失败都会写入日志并更新账号状态', async () => {
    const c = await setupAdmin();
    const created = (await createAccount(c, 'alice@example.com', 'secret')).data.account;
    const target = makeTarget();
    const ok = await serviceMod.runAccountNow(testEnv, created.id, { fetchImpl: target.fetchImpl });
    assert.equal(ok.log.status, 'success');
    assert.equal(ok.log.triggerType, 'manual');
    assert.equal(ok.log.httpStatus, 200);
    assert.equal(ok.log.targetUser, 'Alice');
    assert.equal(ok.log.errorCode, null);
    assert.equal(ok.log.redeemableScore, 8);
    assert.equal(ok.log.balanceCredits, 264);
    assert.ok(ok.log.durationMs >= 0);
    assert.equal(ok.account.lastStatus, 'success');
    assert.equal(ok.account.lastRedeemableScore, 8);
    assert.equal(ok.account.lastBalanceCredits, 264);
    assert.match(ok.account.lastMessage, /登录成功/);
    assert.match(ok.account.lastMessage, /可兑换贡献值 8/);
    assert.ok(ok.account.lastRunAt > 0);
    assert.equal(ok.account.nextRunAt, created.nextRunAt, 'manual run must not move schedule');

    const failTarget = makeTarget({ login: () => jsonResponse({ message: 'invalid' }, 401) });
    const failed = await serviceMod.runAccountNow(testEnv, created.id, {
      fetchImpl: failTarget.fetchImpl,
    });
    assert.equal(failed.log.status, 'failed');
    assert.equal(failed.log.errorCode, 'INVALID_CREDENTIALS');
    assert.equal(failed.log.redeemableScore, null);
    assert.equal(failed.account.lastStatus, 'failed');
    assert.equal(failed.account.lastRedeemableScore, null);
    assert.equal(failed.account.lastBalanceCredits, null);

    const rawLogs = await testEnv.DB.prepare('SELECT * FROM login_logs ORDER BY id').all();
    assert.equal(rawLogs.results.length, 2);
    assert.ok(rawLogs.results.every((row) => !JSON.stringify(row).includes('secret-access-token')));

    let res = await c.req('/api/logs');
    assert.equal(res.data.total, 2);
    assert.equal(res.data.items[0].status, 'failed');
    assert.equal(res.data.items[0].account, 'alice@example.com');

    res = await c.req('/api/logs?status=success&triggerType=manual&search=alice');
    assert.equal(res.data.total, 1);
    assert.equal(res.data.items[0].status, 'success');
    assert.equal(res.data.items[0].redeemableScore, 8);
    assert.equal(res.data.items[0].balanceCredits, 264);

    res = await c.req('/api/logs?page=1&pageSize=1');
    assert.equal(res.data.items.length, 1);
    assert.equal(res.data.totalPages, 2);

    res = await c.req(`/api/accounts/${created.id}/logs?limit=1`);
    assert.equal(res.data.items.length, 1);

    res = await c.req('/api/overview');
    assert.equal(res.data.accounts.total, 1);
    assert.equal(res.data.today.success, 1);
    assert.equal(res.data.today.failed, 1);
    assert.equal(res.data.week.total, 2);
    assert.equal(res.data.chart.length, 7);
    assert.equal(res.data.chart[6].success, 1);
    assert.equal(res.data.chart[6].failed, 1);
    assert.equal(res.data.recentLogs.length, 2);
    assert.equal(res.data.upcoming.length, 1);
    assert.equal(res.data.scheduler.mode, 'alarm');
    assert.equal(res.data.scheduler.lastRunAt, null);
    assert.equal(res.data.scheduler.nextAlarmAt, created.nextRunAt);
  });

  it('CSV 导出包含 BOM、转义引号并防止公式注入', async () => {
    const c = await setupAdmin();
    const now = Date.now();
    const insert = testEnv.DB.prepare(
      `INSERT INTO login_logs
        (account_id, account, trigger_type, status, message, error_code, http_status, duration_ms,
         started_at, finished_at, target_user)
       VALUES (NULL, ?, 'manual', 'failed', ?, 'INVALID_CREDENTIALS', 401, 123, ?, ?, ?)`,
    );
    await insert.bind('=evil@example.com', '=HYPERLINK("http://x","click")', now, now + 123, 'Bob').run();
    await testEnv.DB.prepare(
      `INSERT INTO login_logs
        (account_id, account, trigger_type, status, message, http_status, duration_ms, started_at, finished_at,
         target_user, redeemable_score, balance_credits)
       VALUES (NULL, 'ok@example.com', 'manual', 'success', '登录成功', 200, 88, ?, ?, 'Alice', 8, 264)`,
    )
      .bind(now + 1, now + 89)
      .run();

    const rawRes = await worker.default.fetch(
      new Request(`${ORIGIN}/api/logs/export`, { headers: { Cookie: c.cookie } }),
      testEnv,
    );
    assert.equal(rawRes.status, 200);
    assert.match(rawRes.headers.get('content-type'), /text\/csv/);
    assert.match(rawRes.headers.get('content-disposition'), /attachment; filename="login-logs.csv"/);
    const bytes = new Uint8Array(await rawRes.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM bytes present');
    const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    assert.ok(csv.startsWith('\uFEFF'));
    assert.match(csv, /时间（UTC\+8）/);
    assert.match(csv, /"可兑换贡献值","可用Credits"/);
    assert.match(csv, /"'=evil@example\.com"/);
    assert.match(csv, /"'=HYPERLINK\(""http:\/\/x"",""click""\)"/);
    assert.match(csv, /"ok@example\.com","手动执行","成功","200","88","登录成功","8","264","Alice"/);
  });
});

describe('定时调度器', () => {
  it('原子认领到期账号、推进计划、写日志与心跳并释放锁', async () => {
    const c = await setupAdmin();
    const a = (await createAccount(c, 'due@example.com', 'pw1', {
      scheduleType: 'interval',
      intervalValue: 5,
      intervalUnit: 'minutes',
    })).data.account;
    const b = (await createAccount(c, 'later@example.com', 'pw2', {
      scheduleType: 'interval',
      intervalValue: 5,
      intervalUnit: 'minutes',
    })).data.account;
    const d = (await createAccount(c, 'disabled@example.com', 'pw3', {
      scheduleType: 'interval',
      intervalValue: 5,
      intervalUnit: 'minutes',
      enabled: false,
    })).data.account;

    const now = Date.now();
    const dueAt = now - 10_000;
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ? WHERE id = ?').bind(dueAt, a.id).run();
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ? WHERE id = ?').bind(now + 60_000, b.id).run();

    const target = makeTarget();
    const summary = await serviceMod.runScheduler(testEnv, { now, fetchImpl: target.fetchImpl });
    assert.equal(summary.locked, false);
    assert.equal(summary.due, 1);
    assert.equal(summary.executed, 1);
    assert.equal(summary.succeeded, 1);
    assert.equal(summary.failed, 0);
    assert.equal(summary.errors.length, 0);
    assert.equal(target.calls.length, 3);

    const rowA = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(a.id).first();
    const rowB = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(b.id).first();
    const rowD = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(d.id).first();
    assert.equal(rowA.next_run_at, dueAt + 5 * 60_000, 'fixed interval cadence preserved');
    assert.ok(rowA.next_run_at > now);
    assert.equal(rowA.last_status, 'success');
    assert.equal(rowB.next_run_at, now + 60_000);
    assert.equal(rowD.next_run_at, null);
    assert.equal(rowD.last_status, null);

    const logs = await testEnv.DB.prepare('SELECT * FROM login_logs').all();
    assert.equal(logs.results.length, 1);
    assert.equal(logs.results[0].trigger_type, 'scheduled');
    assert.equal(logs.results[0].status, 'success');

    const state = await testEnv.DB.prepare('SELECT * FROM scheduler_state WHERE id = 1').first();
    assert.equal(state.last_tick_at, now);
    assert.equal(state.last_due_count, 1);
    assert.equal(state.last_run_count, 1);
    assert.equal(state.last_error, null);
    const locks = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM scheduler_locks').first();
    assert.equal(locks.n, 0);

    // Second tick immediately: nothing due.
    const second = await serviceMod.runScheduler(testEnv, { now, fetchImpl: target.fetchImpl });
    assert.equal(second.due, 0);
    assert.equal(second.executed, 0);

    const overview = (await c.req('/api/overview')).data;
    assert.equal(overview.scheduler.lastRunAt, now);
    assert.equal(overview.scheduler.lastRunCount, 0);
    assert.equal(overview.scheduler.dueNow, 0);
    assert.equal(overview.scheduler.nextAlarmAt, now + 60_000);
    assert.equal(overview.scheduler.nextRunAt, now + 60_000);
  });

  it('并发触发时只有一个调度器获得锁，过期锁可被接管', async () => {
    const c = await setupAdmin();
    const a = (await createAccount(c, 'due@example.com', 'pw')).data.account;
    const now = Date.now();
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ? WHERE id = ?')
      .bind(now - 1000, a.id)
      .run();
    const target = makeTarget({ delayMs: 80 });
    const [one, two] = await Promise.all([
      serviceMod.runScheduler(testEnv, { now, fetchImpl: target.fetchImpl }),
      serviceMod.runScheduler(testEnv, { now, fetchImpl: target.fetchImpl }),
    ]);
    const summaries = [one, two];
    assert.equal(summaries.filter((s) => s.locked).length, 1);
    assert.equal(summaries.filter((s) => !s.locked && s.executed === 1).length, 1);
    assert.equal(target.calls.length, 3, 'only one login should be performed');

    // An active lock blocks ticks.
    const future = Date.now() + 60_000;
    await testEnv.DB.prepare(
      "INSERT INTO scheduler_locks (name, owner, expires_at) VALUES ('scheduler', 'other', ?) ON CONFLICT(name) DO UPDATE SET owner='other', expires_at=excluded.expires_at",
    )
      .bind(future)
      .run();
    const blocked = await serviceMod.runScheduler(testEnv, { now: Date.now() });
    assert.equal(blocked.locked, true);
    assert.equal(blocked.executed, 0);

    // Expired lock can be taken over.
    await testEnv.DB.prepare("UPDATE scheduler_locks SET expires_at = ? WHERE name = 'scheduler'")
      .bind(Date.now() - 1)
      .run();
    const takeover = await serviceMod.runScheduler(testEnv, { now: Date.now() });
    assert.equal(takeover.locked, false);
  });

  it('目标登录失败会记录失败日志并继续推进计划', async () => {
    const c = await setupAdmin();
    const a = (await createAccount(c, 'fail@example.com', 'bad')).data.account;
    const now = Date.now();
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ? WHERE id = ?')
      .bind(now - 1000, a.id)
      .run();
    const target = makeTarget({ login: () => jsonResponse({ message: 'invalid' }, 401) });
    const summary = await serviceMod.runScheduler(testEnv, { now, fetchImpl: target.fetchImpl });
    assert.equal(summary.executed, 1);
    assert.equal(summary.failed, 1);
    assert.equal(summary.succeeded, 0);
    const row = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(a.id).first();
    assert.ok(row.next_run_at > now);
    assert.equal(row.last_status, 'failed');
    const log = await testEnv.DB.prepare('SELECT * FROM login_logs').first();
    assert.equal(log.status, 'failed');
    assert.equal(log.trigger_type, 'scheduled');
    assert.equal(log.error_code, 'INVALID_CREDENTIALS');
  });

  it('损坏的调度配置会停止重排并记录 SCHEDULE_ERROR', async () => {
    const c = await setupAdmin();
    const a = (await createAccount(c, 'broken@example.com', 'pw')).data.account;
    const now = Date.now();
    await testEnv.DB.prepare(
      'UPDATE accounts SET cron_expression = ?, next_run_at = ? WHERE id = ?',
    )
      .bind('bad cron', now - 1000, a.id)
      .run();
    const target = makeTarget();
    const summary = await serviceMod.runScheduler(testEnv, { now, fetchImpl: target.fetchImpl });
    assert.equal(summary.executed, 1);
    assert.equal(summary.failed, 1);
    assert.equal(target.calls.length, 0, 'must not attempt login with broken schedule');
    const row = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(a.id).first();
    assert.equal(row.next_run_at, null);
    assert.equal(row.last_status, 'failed');
    const log = await testEnv.DB.prepare('SELECT * FROM login_logs').first();
    assert.equal(log.error_code, 'SCHEDULE_ERROR');
  });

  it('Cron 到期后按账号时区推进到下一次，并清理过期日志', async () => {
    const c = await setupAdmin();
    const a = (await createAccount(c, 'cron@example.com', 'pw', {
      cronExpression: '0 9 * * *',
      timezone: 'Asia/Shanghai',
    })).data.account;
    const now = Date.parse('2026-12-31T01:00:20Z'); // 09:00:20 Shanghai
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ? WHERE id = ?')
      .bind(Date.parse('2026-12-31T01:00:00Z'), a.id)
      .run();
    const old = now - 2 * 86_400_000;
    await testEnv.DB.prepare(
      `INSERT INTO login_logs (account_id, account, trigger_type, status, message, duration_ms, started_at, finished_at)
       VALUES (?, 'cron@example.com', 'scheduled', 'success', 'old', 10, ?, ?)`,
    )
      .bind(a.id, old, old + 10)
      .run();

    const target = makeTarget();
    const retentionEnv = { ...testEnv, LOG_RETENTION_DAYS: '1' };
    const summary = await serviceMod.runScheduler(retentionEnv, { now, fetchImpl: target.fetchImpl });
    assert.equal(summary.executed, 1);
    const row = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(a.id).first();
    assert.equal(row.next_run_at, Date.parse('2027-01-01T01:00:00Z'));
    const logs = await testEnv.DB.prepare('SELECT * FROM login_logs').all();
    assert.equal(logs.results.length, 1, 'old log pruned, new log kept');
    assert.equal(logs.results[0].status, 'success');
  });

  it('账号增删改会同步 Durable Object，手动到期检查经由调度器执行', async () => {
    const fake = makeFakeSchedulerBinding();
    const envWithScheduler = { ...testEnv, SCHEDULER: fake.binding };
    const c = await setupAdmin();
    assert.equal(worker.default.scheduled, undefined, 'no native Cron Trigger handler');

    let res = await c.req('/api/accounts', {
      method: 'POST',
      env: envWithScheduler,
      body: { account: 'sync@example.com', password: 'pw', ...DEFAULT_SCHEDULE },
    });
    assert.equal(res.res.status, 201);
    const id = res.data.account.id;
    assert.equal(fake.calls.filter((call) => call.path === '/sync').length, 1);
    assert.ok(fake.calls.some((call) => call.path === '/idFromName' && call.name === 'global'));

    res = await c.req(`/api/accounts/${id}`, {
      method: 'PATCH',
      env: envWithScheduler,
      body: { enabled: false },
    });
    assert.equal(res.res.status, 200);
    assert.equal(fake.calls.filter((call) => call.path === '/sync').length, 2);

    res = await c.req('/api/tasks/run-due', { method: 'POST', env: envWithScheduler });
    assert.equal(res.res.status, 200);
    assert.equal(res.data.executed, 2);
    assert.equal(fake.calls.at(-1).path, '/run-due');

    res = await c.req('/api/accounts/batch', {
      method: 'POST',
      env: envWithScheduler,
      body: { ...DEFAULT_SCHEDULE, text: 'batch-sync@example.com----pw' },
    });
    assert.equal(res.res.status, 201);
    assert.equal(fake.calls.filter((call) => call.path === '/sync').length, 3);

    res = await c.req(`/api/accounts/${id}`, { method: 'DELETE', env: envWithScheduler });
    assert.equal(res.res.status, 200);
    assert.equal(fake.calls.filter((call) => call.path === '/sync').length, 4);

    // Without the Durable Object binding the manual trigger reports a clear error.
    res = await c.req('/api/tasks/run-due', { method: 'POST' });
    assert.equal(res.res.status, 503);
    assert.equal(res.data.error.code, 'scheduler_unavailable');
  });

  it('Scheduler DO 按最早到期时间设置、移动并清除 Alarm', async () => {
    const c = await setupAdmin();
    const a = (await createAccount(c, 'later@example.com', 'pw', {
      scheduleType: 'interval',
      intervalValue: 6,
      intervalUnit: 'hours',
    })).data.account;
    const b = (await createAccount(c, 'sooner@example.com', 'pw', {
      scheduleType: 'interval',
      intervalValue: 2,
      intervalUnit: 'hours',
    })).data.account;
    assert.ok(b.nextRunAt < a.nextRunAt);

    const doState = makeDoState();
    const instance = new worker.Scheduler(doState.state, testEnv);

    let res = await instance.fetch(new Request('https://scheduler.internal/sync', { method: 'POST' }));
    assert.equal(res.status, 200);
    let data = await res.json();
    assert.equal(data.alarmAt, b.nextRunAt);
    assert.equal(data.nextRunAt, b.nextRunAt);
    assert.equal(doState.alarm, b.nextRunAt);

    // Disabling the earliest account moves the Alarm to the next account.
    await c.req(`/api/accounts/${b.id}`, { method: 'PATCH', body: { enabled: false } });
    res = await instance.fetch(new Request('https://scheduler.internal/sync', { method: 'POST' }));
    data = await res.json();
    assert.equal(data.alarmAt, a.nextRunAt);
    assert.equal(doState.alarm, a.nextRunAt);

    // /status self-heals if D1 changed without a sync.
    const manuallyMoved = a.nextRunAt + 3_600_000;
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ? WHERE id = ?')
      .bind(manuallyMoved, a.id)
      .run();
    res = await instance.fetch(new Request('https://scheduler.internal/status', { method: 'GET' }));
    data = await res.json();
    assert.equal(data.alarmAt, manuallyMoved);
    assert.equal(doState.alarm, manuallyMoved);

    // No enabled accounts left -> Alarm is cleared.
    await c.req(`/api/accounts/${a.id}`, { method: 'PATCH', body: { enabled: false } });
    res = await instance.fetch(new Request('https://scheduler.internal/sync', { method: 'POST' }));
    data = await res.json();
    assert.equal(data.alarmAt, null);
    assert.equal(data.nextRunAt, null);
    assert.equal(doState.alarm, null);
    assert.ok(doState.operations.some((entry) => entry.op === 'delete'));
  });

  it('Alarm 自动处理到期账号、推进计划并排程下一次', async () => {
    const c = await setupAdmin();
    const due = (await createAccount(c, 'alarm-due@example.com', 'pw', {
      scheduleType: 'interval',
      intervalValue: 5,
      intervalUnit: 'minutes',
    })).data.account;
    const later = (await createAccount(c, 'alarm-later@example.com', 'pw', {
      scheduleType: 'interval',
      intervalValue: 5,
      intervalUnit: 'minutes',
    })).data.account;
    const now = Date.now();
    const dueAt = now - 10_000;
    const laterAt = now + 120_000;
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ? WHERE id = ?').bind(dueAt, due.id).run();
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ? WHERE id = ?')
      .bind(laterAt, later.id)
      .run();

    const target = makeTarget();
    const { instance, doState } = makeSchedulerDo(target.fetchImpl);
    await instance.alarm();

    assert.equal(target.calls.length, 3);
    const dueRow = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(due.id).first();
    const laterRow = await testEnv.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(later.id).first();
    assert.equal(dueRow.next_run_at, dueAt + 5 * 60_000, 'interval cadence preserved');
    assert.equal(dueRow.last_status, 'success');
    assert.equal(laterRow.next_run_at, laterAt);
    assert.equal(doState.alarm, laterAt, 'next Alarm points at the next enabled account');

    const logs = await testEnv.DB.prepare('SELECT * FROM login_logs').all();
    assert.equal(logs.results.length, 1);
    assert.equal(logs.results[0].trigger_type, 'scheduled');
    assert.equal(logs.results[0].status, 'success');

    const state = await testEnv.DB.prepare('SELECT * FROM scheduler_state WHERE id = 1').first();
    assert.equal(state.last_due_count, 1);
    assert.equal(state.last_run_count, 1);
    assert.equal(state.last_error, null);
    const locks = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM scheduler_locks').first();
    assert.equal(locks.n, 0);

    // The next alarm fires when nothing is due yet: no login, alarm stays put.
    const nextTarget = makeTarget();
    instance.fetchImpl = nextTarget.fetchImpl;
    await instance.alarm();
    assert.equal(nextTarget.calls.length, 0);
    assert.equal(doState.alarm, laterAt);
  });

  it('调度锁被占用时 DO 返回 locked 并延后重试，避免立即空转', async () => {
    const c = await setupAdmin();
    const a = (await createAccount(c, 'locked@example.com', 'pw')).data.account;
    const now = Date.now();
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ? WHERE id = ?')
      .bind(now - 5_000, a.id)
      .run();
    await testEnv.DB.prepare(
      "INSERT INTO scheduler_locks (name, owner, expires_at) VALUES ('scheduler', 'other', ?) ON CONFLICT(name) DO UPDATE SET owner='other', expires_at=excluded.expires_at",
    )
      .bind(now + 60_000)
      .run();

    const target = makeTarget();
    const { instance, doState } = makeSchedulerDo(target.fetchImpl);
    const before = Date.now();
    const summary = await instance.runDue();
    assert.equal(summary.locked, true);
    assert.equal(summary.executed, 0);
    assert.equal(target.calls.length, 0);
    assert.ok(doState.alarm >= before + 14_000, 'retry alarm is delayed');
    assert.ok(doState.alarm <= Date.now() + 16_000, 'retry alarm is about 15 seconds out');
  });

  it('单次唤醒会分批处理超过 25 个到期账号并重排 Alarm', async () => {
    const c = await setupAdmin();
    const lines = Array.from({ length: 27 }, (_, i) => `bulk${i}@example.com----pw`).join('\n');
    const imported = await c.req('/api/accounts/batch', {
      method: 'POST',
      body: {
        scheduleType: 'interval',
        intervalValue: 5,
        intervalUnit: 'minutes',
        timezone: 'Asia/Shanghai',
        enabled: true,
        text: lines,
      },
    });
    assert.equal(imported.res.status, 201, JSON.stringify(imported.data));
    assert.equal(imported.data.added, 27);

    const now = Date.now();
    await testEnv.DB.prepare('UPDATE accounts SET next_run_at = ?').bind(now - 5_000).run();

    const target = makeTarget();
    const { instance, doState } = makeSchedulerDo(target.fetchImpl);
    const res = await instance.fetch(new Request('https://scheduler.internal/run-due', { method: 'POST' }));
    assert.equal(res.status, 200);
    const summary = await res.json();
    assert.equal(summary.batches, 2);
    assert.equal(summary.due, 27);
    assert.equal(summary.executed, 27);
    assert.equal(summary.succeeded, 27);
    assert.equal(summary.failed, 0);
    assert.equal(target.calls.length, 81);

    const logs = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM login_logs').first();
    assert.equal(logs.n, 27);
    const remaining = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM accounts WHERE next_run_at IS NULL OR next_run_at <= ?',
    )
      .bind(Date.now())
      .first();
    assert.equal(remaining.n, 0, 'all due accounts were rescheduled into the future');
    assert.ok(doState.alarm > Date.now(), 'next Alarm is scheduled for the next future run');
    assert.ok(summary.nextAlarmAt > Date.now());
  });
});
