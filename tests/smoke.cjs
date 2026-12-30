const { getPlatformProxy } = require('wrangler');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-smoke-'));
  const { env, dispose } = await getPlatformProxy({
    configPath: './wrangler.jsonc',
    persist: { path: dir },
  });
  const mod = await import('../worker/index.js');
  let cookie = '';
  async function api(p, method = 'GET', body) {
    const headers = { Origin: 'https://test.local' };
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await mod.default.fetch(
      new Request('https://test.local' + p, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      env,
    );
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    console.log(method, p, '->', res.status, JSON.stringify(data).slice(0, 420));
    return { res, data };
  }
  await api('/api/auth/status');
  await api('/api/auth/setup', 'POST', { username: 'admin', password: 'supersecret123' });
  await api('/api/accounts', 'POST', {
    account: 'demo@example.com',
    password: 'pw,with----chars',
    scheduleType: 'interval',
    intervalValue: 6,
    intervalUnit: 'hours',
    enabled: true,
  });
  await api('/api/accounts/batch', 'POST', {
    text: 'a@example.com----pass1\nb@example.com,pass2\nbadline\ndemo@example.com----dup\n# comment\n',
    scheduleType: 'cron',
    cronExpression: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    enabled: true,
  });
  await api('/api/accounts');
  await api('/api/accounts/1/run', 'POST');
  await api('/api/logs?page=1&pageSize=10');
  await api('/api/overview');
  await api('/api/accounts/1', 'PATCH', { enabled: false });
  await api('/api/schedules/preview', 'POST', {
    scheduleType: 'cron',
    cronExpression: '*/15 9-18 * * 1-5',
    timezone: 'Asia/Shanghai',
  });
  await api('/api/tasks/run-due', 'POST');
  await dispose();
  fs.rmSync(dir, { recursive: true, force: true });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
