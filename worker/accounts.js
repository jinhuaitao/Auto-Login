import { decryptCredential, encryptCredential, requireCredentialsKey } from './crypto.js';
import { HttpError } from './http.js';
import { computeNextRun, normalizeSchedule, scheduleFromRow } from './schedule.js';

const MAX_BATCH_LINES = 200;
const INSERT_CHUNK = 40;

export function serializeAccount(row) {
  if (!row) return null;
  return {
    id: row.id,
    account: row.account,
    enabled: Boolean(row.enabled),
    hasPassword: Boolean(row.password_enc),
    scheduleType: row.schedule_type,
    cronExpression: row.cron_expression,
    timezone: row.timezone,
    intervalValue: row.interval_value,
    intervalUnit: row.interval_unit,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastStatus: row.last_status,
    lastMessage: row.last_message,
    lastDurationMs: row.last_duration_ms,
    lastRedeemableScore: row.last_redeemable_score ?? null,
    lastBalanceCredits: row.last_balance_credits ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function validateAccount(value) {
  const account = typeof value === 'string' ? value.trim() : '';
  if (account.length < 2 || account.length > 128) {
    throw new HttpError(400, 'invalid_account', '账号长度需为 2–128 个字符');
  }
  if (/[\s\u0000-\u001f\u007f]/.test(account)) {
    throw new HttpError(400, 'invalid_account', '账号不能包含空格或控制字符');
  }
  // The target login is email-based and case-sensitive; its canonical account
  // is lowercase (e.g. StoneJ20@uww.edu must be submitted as stonej20@uww.edu).
  return account.toLowerCase();
}

export function validateAccountPassword(value) {
  const password = typeof value === 'string' ? value : '';
  if (password.length < 1 || password.length > 512) {
    throw new HttpError(400, 'invalid_password', '密码长度需为 1–512 个字符');
  }
  if (/[\u0000\r\n]/.test(password)) {
    throw new HttpError(400, 'invalid_password', '密码不能包含换行或空字符');
  }
  return password;
}

function normalizeKey(account) {
  return account.trim().toLowerCase();
}

export async function listAccounts(env) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM accounts ORDER BY
       CASE WHEN enabled = 1 THEN 0 ELSE 1 END,
       CASE WHEN enabled = 1 AND next_run_at IS NULL THEN 1 ELSE 0 END,
       next_run_at ASC, id DESC`,
  ).all();
  return (results || []).map(serializeAccount);
}

export async function getAccountRow(env, id) {
  return env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first();
}

export async function createAccount(env, input, now = Date.now()) {
  const account = validateAccount(input.account);
  const password = validateAccountPassword(input.password);
  const enabled = input.enabled === undefined ? true : parseEnabled(input.enabled);
  const schedule = normalizeSchedule(input);
  const passwordEnc = await encryptCredential(password, env);
  const nextRunAt = enabled ? computeNextRun(schedule, now) : null;
  try {
    const result = await env.DB.prepare(
      `INSERT INTO accounts
        (account, account_norm, password_enc, enabled, schedule_type, cron_expression, timezone,
         interval_value, interval_unit, next_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        account,
        normalizeKey(account),
        passwordEnc,
        enabled ? 1 : 0,
        schedule.schedule_type,
        schedule.cron_expression,
        schedule.timezone,
        schedule.interval_value,
        schedule.interval_unit,
        nextRunAt,
        now,
        now,
      )
      .run();
    const row = await getAccountRow(env, result.meta.last_row_id);
    return serializeAccount(row);
  } catch (err) {
    if (String(err?.message || '').toLowerCase().includes('unique')) {
      throw new HttpError(409, 'account_exists', `账号 ${account} 已存在`);
    }
    throw err;
  }
}

function parseEnabled(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  throw new HttpError(400, 'invalid_enabled', 'enabled 必须是布尔值');
}

/**
 * Parse batch input. Each non-comment line is "account----password",
 * "account<TAB>password" or "account,password". Passwords containing commas
 * should use "----" or a tab.
 */
export function parseBatchAccounts(text) {
  if (typeof text !== 'string') {
    throw new HttpError(400, 'invalid_batch', '请提供批量账号文本');
  }
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const entries = [];
  const skipped = [];
  let nonEmpty = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    nonEmpty += 1;
    const lineNo = i + 1;

    let separator = null;
    let accountPart = '';
    let passwordPart = '';
    if (line.includes('----')) {
      separator = '----';
      const idx = line.indexOf(separator);
      accountPart = line.slice(0, idx);
      passwordPart = line.slice(idx + separator.length);
    } else if (line.includes('\t')) {
      separator = '\t';
      const idx = line.indexOf(separator);
      accountPart = line.slice(0, idx);
      passwordPart = line.slice(idx + 1);
    } else if (line.includes(',') || line.includes('，')) {
      const idxComma = line.indexOf(',');
      const idxCn = line.indexOf('，');
      const candidates = [idxComma, idxCn].filter((n) => n >= 0);
      const idx = Math.min(...candidates);
      separator = ',';
      accountPart = line.slice(0, idx);
      passwordPart = line.slice(idx + 1);
    }

    if (separator === null) {
      skipped.push({ line: lineNo, account: line.slice(0, 60), reason: '缺少分隔符（请使用 ----、Tab 或英文逗号）' });
      continue;
    }
    const account = accountPart.trim();
    const password = passwordPart.trim();
    try {
      const validAccount = validateAccount(account);
      const validPassword = validateAccountPassword(password);
      entries.push({ line: lineNo, account: validAccount, password: validPassword });
    } catch (err) {
      skipped.push({
        line: lineNo,
        account: account.slice(0, 60),
        reason: err instanceof HttpError ? err.message : '账号或密码格式不正确',
      });
    }
  }

  if (nonEmpty > MAX_BATCH_LINES) {
    throw new HttpError(400, 'batch_too_large', `单次最多批量添加 ${MAX_BATCH_LINES} 个账号`);
  }
  return { entries, skipped, total: nonEmpty };
}

export async function batchCreateAccounts(env, input, now = Date.now()) {
  const enabled = input.enabled === undefined ? true : parseEnabled(input.enabled);
  const schedule = normalizeSchedule(input);
  const { entries, skipped, total } = parseBatchAccounts(input.text);
  if (total === 0) throw new HttpError(400, 'empty_batch', '没有可导入的账号，请至少填写一行');

  // Fail fast before writing anything if the encryption key is missing.
  await requireCredentialsKey(env);

  const seen = new Set();
  const skippedRows = [...skipped];
  const prepared = [];
  for (const entry of entries) {
    const norm = normalizeKey(entry.account);
    if (seen.has(norm)) {
      skippedRows.push({ line: entry.line, account: entry.account, reason: '在本次导入中重复' });
      continue;
    }
    seen.add(norm);
    prepared.push({ ...entry, norm, passwordEnc: await encryptCredential(entry.password, env) });
  }

  let added = 0;
  for (let offset = 0; offset < prepared.length; offset += INSERT_CHUNK) {
    const chunk = prepared.slice(offset, offset + INSERT_CHUNK);
    const statements = chunk.map((entry) => {
      const nextRunAt = enabled ? computeNextRun(schedule, now) : null;
      return env.DB.prepare(
        `INSERT OR IGNORE INTO accounts
          (account, account_norm, password_enc, enabled, schedule_type, cron_expression, timezone,
           interval_value, interval_unit, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        entry.account,
        entry.norm,
        entry.passwordEnc,
        enabled ? 1 : 0,
        schedule.schedule_type,
        schedule.cron_expression,
        schedule.timezone,
        schedule.interval_value,
        schedule.interval_unit,
        nextRunAt,
        now,
        now,
      );
    });
    const results = await env.DB.batch(statements);
    results.forEach((result, index) => {
      if (result.meta?.changes) added += 1;
      else skippedRows.push({ line: chunk[index].line, account: chunk[index].account, reason: '账号已存在' });
    });
  }

  skippedRows.sort((a, b) => a.line - b.line);
  return { total, added, skippedCount: skippedRows.length, skipped: skippedRows };
}

const SCHEDULE_INPUT_KEYS = [
  'scheduleType',
  'schedule_type',
  'cronExpression',
  'cron_expression',
  'timezone',
  'intervalValue',
  'interval_value',
  'intervalUnit',
  'interval_unit',
];

export async function updateAccount(env, id, input, now = Date.now()) {
  const existing = await getAccountRow(env, id);
  if (!existing) throw new HttpError(404, 'account_not_found', '账号不存在');

  let account = existing.account;
  if (input.account !== undefined) {
    account = validateAccount(input.account);
  }

  let passwordEnc = existing.password_enc;
  if (input.password !== undefined && input.password !== null && input.password !== '') {
    passwordEnc = await encryptCredential(validateAccountPassword(input.password), env);
  }

  let enabled = Boolean(existing.enabled);
  if (input.enabled !== undefined) enabled = parseEnabled(input.enabled);

  const scheduleTouched = SCHEDULE_INPUT_KEYS.some((key) =>
    Object.prototype.hasOwnProperty.call(input, key),
  );
  const schedule = scheduleTouched
    ? normalizeSchedule(input, scheduleFromRow(existing))
    : scheduleFromRow(existing);

  let nextRunAt = existing.next_run_at;
  if (!enabled) nextRunAt = null;
  else if (scheduleTouched || !existing.enabled || existing.next_run_at == null) {
    nextRunAt = computeNextRun(schedule, now);
  }

  try {
    await env.DB.prepare(
      `UPDATE accounts SET
         account = ?, account_norm = ?, password_enc = ?, enabled = ?,
         schedule_type = ?, cron_expression = ?, timezone = ?, interval_value = ?, interval_unit = ?,
         next_run_at = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(
        account,
        normalizeKey(account),
        passwordEnc,
        enabled ? 1 : 0,
        schedule.schedule_type,
        schedule.cron_expression,
        schedule.timezone,
        schedule.interval_value,
        schedule.interval_unit,
        nextRunAt,
        now,
        id,
      )
      .run();
  } catch (err) {
    if (String(err?.message || '').toLowerCase().includes('unique')) {
      throw new HttpError(409, 'account_exists', `账号 ${account} 已存在`);
    }
    throw err;
  }

  return serializeAccount(await getAccountRow(env, id));
}

export async function deleteAccount(env, id) {
  const existing = await getAccountRow(env, id);
  if (!existing) throw new HttpError(404, 'account_not_found', '账号不存在');
  await env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(id).run();
}

export async function decryptAccountPassword(env, row) {
  try {
    return await decryptCredential(row.password_enc, env);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(
      500,
      'credential_decrypt_failed',
      '凭据解密失败，可能是 CREDENTIALS_KEY 已变更，请重新保存该账号密码',
    );
  }
}
