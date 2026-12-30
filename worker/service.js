import { HttpError, sanitizeText } from './http.js';
import {
  decryptAccountPassword,
  getAccountRow,
  serializeAccount,
} from './accounts.js';
import {
  computeFollowingRun,
  scheduleFromRow,
} from './schedule.js';
import { performLogin } from './target.js';
import { fetchSchedulerStatus } from './scheduler-client.js';

const DAY_MS = 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const SCHEDULER_LOCK_TTL_MS = 3 * 60 * 1000;
export const MAX_DUE_PER_TICK = 25;
const SCHEDULER_CONCURRENCY = 4;

export function serializeLog(row) {
  if (!row) return null;
  return {
    id: row.id,
    accountId: row.account_id,
    account: row.account,
    triggerType: row.trigger_type,
    status: row.status,
    message: row.message,
    errorCode: row.error_code,
    httpStatus: row.http_status,
    durationMs: row.duration_ms,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    targetUser: row.target_user,
    redeemableScore: row.redeemable_score ?? null,
    balanceCredits: row.balance_credits ?? null,
  };
}

function shanghaiDayStart(ms) {
  return Math.floor((ms + SHANGHAI_OFFSET_MS) / DAY_MS) * DAY_MS - SHANGHAI_OFFSET_MS;
}

function dateKeyForDayStart(dayStart) {
  return new Date(dayStart + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

async function recordLoginResult(env, accountRow, triggerType, result, startedAt, finishedAt) {
  const durationMs = Math.max(0, finishedAt - startedAt);
  const message = sanitizeText(result.message || (result.ok ? '登录成功' : '登录失败'), 300);
  const errorCode = result.ok ? null : result.errorCode || 'LOGIN_FAILED';
  const httpStatus = Number.isInteger(result.httpStatus) ? result.httpStatus : null;
  const targetUser = result.targetUser ? sanitizeText(result.targetUser, 80) : null;
  const redeemableScore = Number.isFinite(result.redeemableScore) ? result.redeemableScore : null;
  const balanceCredits = Number.isFinite(result.balanceCredits) ? result.balanceCredits : null;

  const insert = await env.DB.prepare(
    `INSERT INTO login_logs
      (account_id, account, trigger_type, status, message, error_code, http_status, duration_ms,
       started_at, finished_at, target_user, redeemable_score, balance_credits)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      accountRow.id,
      accountRow.account,
      triggerType,
      result.ok ? 'success' : 'failed',
      message,
      errorCode,
      httpStatus,
      durationMs,
      startedAt,
      finishedAt,
      targetUser,
      redeemableScore,
      balanceCredits,
    )
    .run();

  await env.DB.prepare(
    `UPDATE accounts SET
       last_run_at = ?, last_status = ?, last_message = ?, last_duration_ms = ?,
       last_redeemable_score = ?, last_balance_credits = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(
      startedAt,
      result.ok ? 'success' : 'failed',
      message,
      durationMs,
      redeemableScore,
      balanceCredits,
      finishedAt,
      accountRow.id,
    )
    .run();

  return {
    id: insert.meta.last_row_id,
    accountId: accountRow.id,
    account: accountRow.account,
    triggerType,
    status: result.ok ? 'success' : 'failed',
    message,
    errorCode,
    httpStatus,
    durationMs,
    startedAt,
    finishedAt,
    targetUser,
    redeemableScore,
    balanceCredits,
  };
}

export async function executeAccountLogin(env, accountRow, triggerType, options = {}) {
  const startedAt = Date.now();
  let result;
  try {
    const password = await decryptAccountPassword(env, accountRow);
    result = await performLogin({
      env,
      account: accountRow.account,
      password,
      fetchImpl: options.fetchImpl || fetch,
    });
  } catch (err) {
    result = {
      ok: false,
      errorCode: err instanceof HttpError ? err.code : 'INTERNAL_ERROR',
      message:
        err instanceof HttpError
          ? err.message
          : '执行登录时发生内部错误，请稍后重试',
      httpStatus: null,
      targetUser: '',
    };
  }
  const finishedAt = Date.now();
  return recordLoginResult(env, accountRow, triggerType, result, startedAt, finishedAt);
}

export async function runAccountNow(env, id, options = {}) {
  const row = await getAccountRow(env, id);
  if (!row) throw new HttpError(404, 'account_not_found', '账号不存在');
  const log = await executeAccountLogin(env, row, 'manual', options);
  const updated = await getAccountRow(env, id);
  return { log, account: serializeAccount(updated) };
}

function formatError(err) {
  return sanitizeText(String(err?.message || err || 'unknown error'), 200);
}

async function updateSchedulerState(env, fields, now) {
  await env.DB.prepare(
    `INSERT INTO scheduler_state (id, last_tick_at, last_due_count, last_run_count, last_error, updated_at)
     VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       last_tick_at = excluded.last_tick_at,
       last_due_count = excluded.last_due_count,
       last_run_count = excluded.last_run_count,
       last_error = excluded.last_error,
       updated_at = excluded.updated_at`,
  )
    .bind(
      fields.lastTickAt ?? null,
      fields.lastDueCount ?? 0,
      fields.lastRunCount ?? 0,
      fields.lastError ? formatError(fields.lastError) : null,
      now,
    )
    .run();
}

async function acquireSchedulerLock(env, now) {
  const owner = crypto.randomUUID();
  const result = await env.DB.prepare(
    `INSERT INTO scheduler_locks (name, owner, expires_at) VALUES ('scheduler', ?, ?)
     ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
     WHERE scheduler_locks.expires_at <= ?`,
  )
    .bind(owner, now + SCHEDULER_LOCK_TTL_MS, now)
    .run();
  return result.meta?.changes ? owner : null;
}

/**
 * Cron entry point. Claims due accounts atomically, advances their schedules
 * before running, and records a heartbeat for the dashboard.
 */
export async function runScheduler(env, options = {}) {
  const tickNow = Number.isFinite(options.now) ? options.now : Date.now();
  const wallStart = Date.now();
  const lockOwner = await acquireSchedulerLock(env, tickNow);
  if (!lockOwner) {
    return {
      locked: true,
      due: 0,
      executed: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      errors: [],
      durationMs: Date.now() - wallStart,
    };
  }

  const errors = [];
  let dueRows = [];
  let executed = 0;
  let succeeded = 0;
  let failed = 0;

  try {
    const { results } = await env.DB.prepare(
      `SELECT * FROM accounts
        WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
        ORDER BY next_run_at ASC LIMIT ?`,
    )
      .bind(tickNow, MAX_DUE_PER_TICK)
      .all();
    dueRows = results || [];

    let cursor = 0;
    const workerCount = Math.min(SCHEDULER_CONCURRENCY, dueRows.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < dueRows.length) {
        const row = dueRows[cursor];
        cursor += 1;
        try {
          let nextRunAt;
          try {
            nextRunAt = computeFollowingRun(scheduleFromRow(row), row.next_run_at, tickNow);
          } catch (scheduleErr) {
            // Invalid stored schedule: stop rescheduling and surface the failure.
            const claim = await env.DB.prepare(
              `UPDATE accounts SET next_run_at = NULL, updated_at = ?
                WHERE id = ? AND enabled = 1 AND next_run_at = ?`,
            )
              .bind(tickNow, row.id, row.next_run_at)
              .run();
            if (claim.meta?.changes) {
              const startedAt = Date.now();
              await recordLoginResult(
                env,
                row,
                'scheduled',
                {
                  ok: false,
                  errorCode: 'SCHEDULE_ERROR',
                  message: `调度配置无效：${formatError(scheduleErr)}`,
                  httpStatus: null,
                  targetUser: '',
                },
                startedAt,
                Date.now(),
              );
              executed += 1;
              failed += 1;
              errors.push(`账号 ${row.account} 的调度配置无效`);
            }
            continue;
          }

          // Claim the slot before performing any network I/O so overlapping
          // invocations can never run the same slot twice.
          const claim = await env.DB.prepare(
            `UPDATE accounts SET next_run_at = ?, updated_at = ?
              WHERE id = ? AND enabled = 1 AND next_run_at = ?`,
          )
            .bind(nextRunAt, tickNow, row.id, row.next_run_at)
            .run();
          if (!claim.meta?.changes) continue;

          const log = await executeAccountLogin(env, row, 'scheduled', options);
          executed += 1;
          if (log.status === 'success') succeeded += 1;
          else failed += 1;
        } catch (err) {
          errors.push(`账号 ${row.account}：${formatError(err)}`);
          failed += 1;
        }
      }
    });
    await Promise.all(workers);

    const retentionDays = Number(env.LOG_RETENTION_DAYS ?? 90);
    if (Number.isFinite(retentionDays) && retentionDays > 0) {
      await env.DB.prepare('DELETE FROM login_logs WHERE started_at < ?')
        .bind(Date.now() - retentionDays * DAY_MS)
        .run();
    }

    await updateSchedulerState(
      env,
      {
        lastTickAt: tickNow,
        lastDueCount: dueRows.length,
        lastRunCount: executed,
        lastError: errors.length ? errors.slice(0, 3).join('；') : null,
      },
      Date.now(),
    );
  } catch (err) {
    errors.push(formatError(err));
    await updateSchedulerState(
      env,
      {
        lastTickAt: tickNow,
        lastDueCount: dueRows.length,
        lastRunCount: executed,
        lastError: errors.slice(0, 3).join('；'),
      },
      Date.now(),
    ).catch(() => {});
  } finally {
    await env.DB.prepare("DELETE FROM scheduler_locks WHERE name = 'scheduler' AND owner = ?")
      .bind(lockOwner)
      .run()
      .catch(() => {});
  }

  return {
    locked: false,
    due: dueRows.length,
    executed,
    succeeded,
    failed,
    skipped: dueRows.length - executed,
    errors,
    durationMs: Date.now() - wallStart,
  };
}

export async function getOverview(env, now = Date.now()) {
  const todayStart = shanghaiDayStart(now);
  const weekStart = todayStart - 6 * DAY_MS;

  const results = await env.DB.batch([
    env.DB.prepare(
      'SELECT COUNT(*) AS total, COALESCE(SUM(enabled), 0) AS enabled FROM accounts',
    ),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS success,
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
       FROM login_logs WHERE started_at >= ?`,
    ).bind(todayStart),
    env.DB.prepare(
      'SELECT started_at, status FROM login_logs WHERE started_at >= ? ORDER BY started_at ASC',
    ).bind(weekStart),
    env.DB.prepare('SELECT * FROM login_logs ORDER BY started_at DESC, id DESC LIMIT 6'),
    env.DB.prepare(
      `SELECT * FROM accounts WHERE enabled = 1 AND next_run_at IS NOT NULL
        ORDER BY next_run_at ASC LIMIT 5`,
    ),
    env.DB.prepare('SELECT * FROM scheduler_state WHERE id = 1'),
    env.DB.prepare(
      `SELECT COUNT(*) AS due FROM accounts
        WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?`,
    ).bind(now),
    env.DB.prepare(
      `SELECT MIN(next_run_at) AS next_run_at FROM accounts
        WHERE enabled = 1 AND next_run_at IS NOT NULL`,
    ),
  ]);

  const accountStats = results[0].results?.[0] || { total: 0, enabled: 0 };
  const todayStats = results[1].results?.[0] || { success: 0, failed: 0 };
  const weekLogRows = results[2].results || [];
  const recentLogs = (results[3].results || []).map(serializeLog);
  const upcoming = (results[4].results || []).map(serializeAccount);
  const state = results[5].results?.[0] || null;
  const dueRow = results[6].results?.[0] || { due: 0 };
  const minNextRunAt = results[7].results?.[0]?.next_run_at ?? null;
  const schedulerStatus = await fetchSchedulerStatus(env);

  const chart = Array.from({ length: 7 }, (_, index) => {
    const dayStart = weekStart + index * DAY_MS;
    const date = dateKeyForDayStart(dayStart);
    return {
      date,
      label: `${date.slice(5, 7)}/${date.slice(8, 10)}`,
      success: 0,
      failed: 0,
    };
  });
  let weekSuccess = 0;
  let weekTotal = 0;
  for (const row of weekLogRows) {
    const idx = Math.floor((row.started_at - weekStart) / DAY_MS);
    if (idx < 0 || idx > 6) continue;
    weekTotal += 1;
    if (row.status === 'success') {
      chart[idx].success += 1;
      weekSuccess += 1;
    } else {
      chart[idx].failed += 1;
    }
  }

  return {
    serverTime: now,
    accounts: {
      total: Number(accountStats.total || 0),
      enabled: Number(accountStats.enabled || 0),
    },
    today: {
      success: Number(todayStats.success || 0),
      failed: Number(todayStats.failed || 0),
      total: Number(todayStats.success || 0) + Number(todayStats.failed || 0),
    },
    week: {
      success: weekSuccess,
      failed: weekTotal - weekSuccess,
      total: weekTotal,
      successRate: weekTotal ? weekSuccess / weekTotal : null,
    },
    chart,
    upcoming,
    recentLogs,
    scheduler: {
      mode: 'alarm',
      nextAlarmAt: schedulerStatus?.alarmAt ?? minNextRunAt,
      nextRunAt: schedulerStatus?.nextRunAt ?? minNextRunAt,
      lastRunAt: state?.last_tick_at ?? null,
      lastDueCount: Number(state?.last_due_count || 0),
      lastRunCount: Number(state?.last_run_count || 0),
      lastError: state?.last_error ?? null,
      updatedAt: state?.updated_at ?? null,
      dueNow: Number(dueRow.due || 0),
    },
  };
}

function parsePositiveInt(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function buildLogFilters(params = {}) {
  const where = [];
  const binds = [];
  const accountId = Number(params.accountId);
  if (Number.isInteger(accountId) && accountId > 0) {
    where.push('account_id = ?');
    binds.push(accountId);
  }
  if (params.status === 'success' || params.status === 'failed') {
    where.push('status = ?');
    binds.push(params.status);
  }
  if (params.triggerType === 'scheduled' || params.triggerType === 'manual') {
    where.push('trigger_type = ?');
    binds.push(params.triggerType);
  }
  const search = typeof params.search === 'string' ? params.search.trim().slice(0, 80) : '';
  if (search) {
    const escaped = search.replace(/[\\%_]/g, '\\$&');
    const like = `%${escaped}%`;
    where.push(
      "(account LIKE ? ESCAPE '\\' OR message LIKE ? ESCAPE '\\' OR COALESCE(target_user, '') LIKE ? ESCAPE '\\')",
    );
    binds.push(like, like, like);
  }
  const from = Number(params.from);
  if (Number.isFinite(from) && from > 0) {
    where.push('started_at >= ?');
    binds.push(Math.floor(from));
  }
  const to = Number(params.to);
  if (Number.isFinite(to) && to > 0) {
    where.push('started_at <= ?');
    binds.push(Math.floor(to));
  }
  return { where, binds };
}

export async function queryLogs(env, params = {}) {
  const page = Math.max(1, parsePositiveInt(params.page, 1));
  const pageSize = Math.min(100, parsePositiveInt(params.pageSize, 20));
  const { where, binds } = buildLogFilters(params);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [countResult, listResult] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM login_logs ${whereSql}`).bind(...binds),
    env.DB.prepare(
      `SELECT * FROM login_logs ${whereSql} ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?`,
    ).bind(...binds, pageSize, (page - 1) * pageSize),
  ]);
  const total = Number(countResult.results?.[0]?.total || 0);
  return {
    items: (listResult.results || []).map(serializeLog),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function getAccountLogs(env, accountId, limit = 10) {
  const safeLimit = Math.min(50, parsePositiveInt(limit, 10));
  const { results } = await env.DB.prepare(
    'SELECT * FROM login_logs WHERE account_id = ? ORDER BY started_at DESC, id DESC LIMIT ?',
  )
    .bind(accountId, safeLimit)
    .all();
  return (results || []).map(serializeLog);
}

function shanghaiDateTime(ms) {
  return new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  // Guard against spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function exportLogsCsv(env, params = {}) {
  const { where, binds } = buildLogFilters(params);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { results } = await env.DB.prepare(
    `SELECT * FROM login_logs ${whereSql} ORDER BY started_at DESC, id DESC LIMIT 5000`,
  )
    .bind(...binds)
    .all();
  const header = [
    '时间（UTC+8）',
    '账号',
    '触发方式',
    '状态',
    'HTTP状态',
    '耗时(ms)',
    '结果信息',
    '可兑换贡献值',
    '可用Credits',
    '目标用户',
    '错误码',
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const row of results || []) {
    lines.push(
      [
        shanghaiDateTime(row.started_at),
        row.account,
        row.trigger_type === 'scheduled' ? '定时任务' : '手动执行',
        row.status === 'success' ? '成功' : '失败',
        row.http_status ?? '',
        row.duration_ms,
        row.message,
        row.redeemable_score ?? '',
        row.balance_credits ?? '',
        row.target_user || '',
        row.error_code || '',
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
