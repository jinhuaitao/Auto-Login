const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:8787';
const OUT = process.env.E2E_OUT || '/tmp/asl-e2e';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    // The negative login test intentionally triggers one 401 response, which
    // Chrome logs as a failed resource. Everything else is a real error.
    if (/Failed to load resource: the server responded with a status of 401/.test(msg.text())) return;
    errors.push(`console: ${msg.text()}`);
  });

  const shot = async (name) => {
    await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
    console.log('screenshot:', name);
  };
  const nav = async (label) => {
    await page.locator('.nav-item', { hasText: label }).click();
    await page.waitForTimeout(350);
  };

  // 1. First-run setup page
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.locator('.auth-card h2').waitFor();
  assert.equal(await page.locator('.auth-card h2').innerText(), '创建管理员账号');
  await shot('01-setup');

  await page.fill('#auth-username', 'admin');
  await page.fill('#auth-password', 'AdminPass!2026');
  await page.fill('#auth-confirm', 'AdminPass!2026');
  await page.locator('.auth-submit').click();
  await page.locator('.app-shell').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.topbar h1').innerText(), '总览');
  await page.waitForTimeout(500);
  await shot('02-overview-empty');

  // 2. Accounts empty state + add account modal
  await nav('账号管理');
  await page.locator('.empty-card').waitFor();
  await shot('03-accounts-empty');
  await page.getByRole('button', { name: '添加账号', exact: true }).click();
  await page.locator('#account-form').waitFor();
  await page.fill('#account-name', 'demo@example.com');
  await page.fill('#account-password', 'wrong-pass-123');
  await page.locator('.preview-list li').first().waitFor({ timeout: 8000 });
  assert.equal(await page.locator('.preview-list li').count(), 5);
  await shot('04-add-account-modal');
  await page.locator('button[form="account-form"]').click();
  await page.locator('#account-form').waitFor({ state: 'detached' });
  await page.locator('.accounts-table tbody tr').first().waitFor();
  assert.equal(await page.locator('.accounts-table tbody tr').count(), 1);
  assert.match(await page.locator('.accounts-table tbody tr').first().innerText(), /demo@example\.com/);
  await page.waitForTimeout(400);
  await shot('05-account-created');

  // 3. Run now against real target (invalid credentials -> failed log)
  const demoRow = page.locator('.accounts-table tbody tr', { hasText: 'demo@example.com' });
  await demoRow.getByRole('button', { name: /立即执行/ }).click();
  await page.locator('.toast-error').waitFor({ timeout: 25000 });
  const toastText = await page.locator('.toast-error').innerText();
  assert.match(toastText, /登录失败/);
  assert.match(toastText, /账号或密码错误/);
  await page.waitForTimeout(500);
  assert.match(await demoRow.innerText(), /失败/);
  await shot('06-account-failed-run');

  // 4. Account drawer + logs
  await demoRow.locator('.account-cell').click();
  await page.locator('.drawer').waitFor();
  await page.locator('.mini-log').first().waitFor({ timeout: 8000 });
  assert.match(await page.locator('.drawer').innerText(), /账号或密码错误/);
  await shot('07-account-drawer');
  await page.locator('.drawer-head .icon-btn').click();
  await page.locator('.drawer').waitFor({ state: 'detached' });

  // 5. Batch import
  await page.getByRole('button', { name: '批量添加', exact: true }).click();
  await page.locator('#batch-text').waitFor();
  await page.fill(
    '#batch-text',
    'batch1@example.com----pass-one\nbatch2@example.com,pass-two\ninvalidline\ndemo@example.com----dup',
  );
  await page.locator('button[form="batch-form"]').click();
  await page.locator('.batch-result').waitFor({ timeout: 10000 });
  const resultText = await page.locator('.batch-result').innerText();
  assert.match(resultText, /已导入 2 个账号/);
  assert.match(resultText, /跳过 2 行/);
  await shot('08-batch-result');
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await page.locator('.modal').waitFor({ state: 'detached' });
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.accounts-table tbody tr').count(), 3);

  // 6. Edit batch1 -> fixed interval, batch2 disable
  const batch1Row = page.locator('.accounts-table tbody tr', { hasText: 'batch1@example.com' });
  await batch1Row.getByRole('button', { name: /编辑/ }).click();
  await page.locator('#account-form').waitFor();
  await page.locator('.schedule-type-card', { hasText: '固定间隔' }).click();
  await page.fill('#schedule-interval', '6');
  await page.locator('.preview-list li').first().waitFor({ timeout: 8000 });
  await page.locator('button[form="account-form"]').click();
  await page.locator('#account-form').waitFor({ state: 'detached' });
  await page.waitForTimeout(400);
  assert.match(await batch1Row.innerText(), /每 6 小时/);

  const batch2Row = page.locator('.accounts-table tbody tr', { hasText: 'batch2@example.com' });
  await batch2Row.locator('.switch').click();
  await page.waitForTimeout(600);
  assert.match(await batch2Row.innerText(), /已停用/);
  await shot('09-accounts-list');

  // 7. Overview populated + manual due check
  await nav('总览');
  await page.locator('.stats-grid').waitFor();
  await page.waitForTimeout(400);
  assert.match(await page.locator('.stat-card').first().innerText(), /3/);
  await page.getByRole('button', { name: /立即检查到期任务/ }).click();
  await page.locator('.toast', { hasText: '当前没有到期的账号' }).waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  await shot('10-overview-populated');

  // 8. Logs page, expand detail, export CSV
  await nav('登录日志');
  await page.locator('.logs-table tbody tr.log-row').first().waitFor();
  assert.equal(await page.locator('.logs-table tbody tr.log-row').count(), 1);
  await page.locator('.logs-table tbody tr.log-row').first().click();
  await page.locator('.log-detail').waitFor();
  assert.match(await page.locator('.log-detail').innerText(), /INVALID_CREDENTIALS/);
  await shot('11-logs-expanded');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /导出 CSV/ }).click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /login-logs-.*\.csv$/);
  const csvPath = path.join(OUT, 'export.csv');
  await download.saveAs(csvPath);
  const csv = fs.readFileSync(csvPath, 'utf8');
  assert.match(csv, /demo@example\.com/);
  assert.match(csv, /账号或密码错误/);
  console.log('csv export ok:', csv.split('\r\n').length, 'lines');

  // 9. Password modal open + close
  await page.locator('.sidebar-user button[aria-label="修改管理员密码"]').click();
  await page.locator('#password-form').waitFor();
  await page.locator('.modal-head .icon-btn').click();
  await page.locator('.modal').waitFor({ state: 'detached' });

  // 10. Logout, wrong login, correct login
  await page.locator('.sidebar-user button[aria-label="退出登录"]').click();
  await page.locator('.auth-card h2').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.auth-card h2').innerText(), '欢迎回来');
  await page.fill('#auth-username', 'admin');
  await page.fill('#auth-password', 'wrong-password');
  await page.locator('.auth-submit').click();
  await page.locator('.form-error').waitFor();
  assert.match(await page.locator('.form-error').innerText(), /用户名或密码错误/);
  await shot('12-login-error');
  await page.fill('#auth-password', 'AdminPass!2026');
  await page.locator('.auth-submit').click();
  await page.locator('.app-shell').waitFor({ timeout: 15000 });

  // 11. Delete account with custom confirm
  await nav('账号管理');
  await page.locator('.accounts-table tbody tr').first().waitFor();
  const batch2RowAgain = page.locator('.accounts-table tbody tr', { hasText: 'batch2@example.com' });
  await batch2RowAgain.getByRole('button', { name: /删除/ }).click();
  await page.locator('.confirm-body').waitFor();
  await shot('13-delete-confirm');
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  await page.waitForTimeout(700);
  assert.equal(await page.locator('.accounts-table tbody tr').count(), 2);

  // 12. Mobile responsive checks
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/#overview`, { waitUntil: 'networkidle' });
  await page.locator('.stats-grid').waitFor();
  await page.waitForTimeout(400);
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(overflow.scrollWidth <= overflow.innerWidth + 1, `horizontal overflow: ${JSON.stringify(overflow)}`);
  await shot('14-mobile-overview');
  await page.locator('.menu-btn').click();
  await page.locator('.sidebar.is-open').waitFor();
  await page.waitForTimeout(350);
  await shot('15-mobile-sidebar');
  await nav('账号管理');
  await page.locator('.accounts-table tbody tr').first().waitFor();
  await page.waitForTimeout(300);
  await shot('16-mobile-accounts');

  await browser.close();

  if (errors.length) {
    console.error('Browser console/page errors:\n' + errors.join('\n'));
    process.exit(1);
  }
  console.log('E2E PASSED');
})().catch(async (err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
