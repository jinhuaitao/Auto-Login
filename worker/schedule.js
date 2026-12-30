import { CronExpressionParser } from 'cron-parser';
import { HttpError } from './http.js';

export const TIMEZONE_OPTIONS = [
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Tokyo',
  'Asia/Singapore',
  'UTC',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Australia/Sydney',
];

export const INTERVAL_UNITS = ['minutes', 'hours', 'days'];
const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
const MIN_INTERVAL_MS = 60_000;
const MAX_INTERVAL_MS = 366 * 86_400_000;

function invalid(message) {
  return new HttpError(400, 'invalid_schedule', message);
}

export function validateTimeZone(value) {
  const tz = typeof value === 'string' ? value.trim() : '';
  if (!tz || tz.length > 64) throw invalid('请选择有效的时区');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
  } catch {
    throw invalid('时区无效，请使用 IANA 时区名称（例如 Asia/Shanghai）');
  }
  return tz;
}

export function normalizeCronExpression(value) {
  const expression = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!expression) throw invalid('请输入 Cron 表达式');
  if (expression.length > 100) throw invalid('Cron 表达式过长');
  const fields = expression.split(' ');
  if (fields.length !== 5) {
    throw invalid('Cron 表达式需要 5 个字段：分 时 日 月 周（例如 0 9 * * *）');
  }
  return expression;
}

export function cronMatches(expression, timezone, fromMs, count = 1) {
  try {
    const interval = CronExpressionParser.parse(expression, {
      currentDate: new Date(fromMs),
      tz: timezone,
    });
    const out = [];
    for (let i = 0; i < count; i += 1) out.push(interval.next().getTime());
    return out;
  } catch (err) {
    throw invalid(`Cron 表达式无效：${String(err?.message || '无法解析').slice(0, 120)}`);
  }
}

export function validateInterval(value, unit) {
  const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 10000) {
    throw invalid('间隔数值需为 1–10000 的整数');
  }
  if (!INTERVAL_UNITS.includes(unit)) {
    throw invalid('间隔单位仅支持分钟、小时或天');
  }
  const ms = numeric * UNIT_MS[unit];
  if (ms < MIN_INTERVAL_MS) throw invalid('执行间隔不能小于 1 分钟');
  if (ms > MAX_INTERVAL_MS) throw invalid('执行间隔不能超过 366 天');
  return { interval_value: numeric, interval_unit: unit };
}

/**
 * Validate API input and return snake_case schedule fields for persistence.
 */
export function normalizeSchedule(input, defaults = {}) {
  const scheduleType = input.scheduleType ?? input.schedule_type ?? defaults.schedule_type;
  if (scheduleType !== 'cron' && scheduleType !== 'interval') {
    throw invalid('请选择调度方式：Cron 表达式或固定间隔');
  }
  const timezone = validateTimeZone(
    input.timezone ?? defaults.timezone ?? 'Asia/Shanghai',
  );

  if (scheduleType === 'cron') {
    const cronExpression = normalizeCronExpression(
      input.cronExpression ?? input.cron_expression ?? defaults.cron_expression,
    );
    // Ensure there is at least one future occurrence (rejects e.g. 0 0 31 2 *).
    cronMatches(cronExpression, timezone, Date.now(), 1);
    return {
      schedule_type: 'cron',
      cron_expression: cronExpression,
      timezone,
      interval_value: null,
      interval_unit: null,
    };
  }

  const { interval_value, interval_unit } = validateInterval(
    input.intervalValue ?? input.interval_value ?? defaults.interval_value,
    input.intervalUnit ?? input.interval_unit ?? defaults.interval_unit,
  );
  return {
    schedule_type: 'interval',
    cron_expression: null,
    timezone,
    interval_value,
    interval_unit,
  };
}

export function intervalToMs(value, unit) {
  return Number(value) * UNIT_MS[unit];
}

/**
 * Compute the next run timestamp strictly after `fromMs`.
 */
export function computeNextRun(schedule, fromMs = Date.now()) {
  if (schedule.schedule_type === 'cron') {
    const [next] = cronMatches(schedule.cron_expression, schedule.timezone || 'Asia/Shanghai', fromMs, 1);
    return next;
  }
  return fromMs + intervalToMs(schedule.interval_value, schedule.interval_unit);
}

/**
 * Compute the next run after a due run, preserving fixed-interval cadence when
 * possible and skipping missed slots instead of firing a burst.
 */
export function computeFollowingRun(schedule, dueAt, now = Date.now()) {
  if (schedule.schedule_type === 'cron') return computeNextRun(schedule, now);
  const step = intervalToMs(schedule.interval_value, schedule.interval_unit);
  const anchored = dueAt + step;
  return anchored > now ? anchored : now + step;
}

export function previewSchedule(input, fromMs = Date.now(), count = 5) {
  const schedule = normalizeSchedule(input);
  let nextRuns;
  if (schedule.schedule_type === 'cron') {
    nextRuns = cronMatches(schedule.cron_expression, schedule.timezone, fromMs, count);
  } else {
    const step = intervalToMs(schedule.interval_value, schedule.interval_unit);
    nextRuns = Array.from({ length: count }, (_, i) => fromMs + step * (i + 1));
  }
  return { schedule, nextRuns };
}

export function scheduleFromRow(row) {
  return {
    schedule_type: row.schedule_type,
    cron_expression: row.cron_expression,
    timezone: row.timezone,
    interval_value: row.interval_value,
    interval_unit: row.interval_unit,
  };
}
