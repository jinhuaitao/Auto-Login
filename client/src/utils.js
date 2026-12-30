import cronstrue from 'cronstrue/i18n';

export const TIMEZONES = [
  { value: 'Asia/Shanghai', label: '北京时间 · Asia/Shanghai' },
  { value: 'Asia/Hong_Kong', label: '中国香港 · Asia/Hong_Kong' },
  { value: 'Asia/Tokyo', label: '东京 · Asia/Tokyo' },
  { value: 'Asia/Singapore', label: '新加坡 · Asia/Singapore' },
  { value: 'UTC', label: '协调世界时 · UTC' },
  { value: 'Europe/London', label: '伦敦 · Europe/London' },
  { value: 'Europe/Berlin', label: '柏林 · Europe/Berlin' },
  { value: 'America/New_York', label: '纽约 · America/New_York' },
  { value: 'America/Chicago', label: '芝加哥 · America/Chicago' },
  { value: 'America/Los_Angeles', label: '洛杉矶 · America/Los_Angeles' },
  { value: 'Australia/Sydney', label: '悉尼 · Australia/Sydney' },
];

export const CRON_PRESETS = [
  { label: '每天 09:00', value: '0 9 * * *' },
  { label: '每天 00:00', value: '0 0 * * *' },
  { label: '工作日 09:00', value: '0 9 * * 1-5' },
  { label: '每周一 09:00', value: '0 9 * * 1' },
  { label: '每 6 小时', value: '0 */6 * * *' },
  { label: '每小时', value: '0 * * * *' },
];

export const UNIT_LABELS = {
  minutes: '分钟',
  hours: '小时',
  days: '天',
};

function pad(n, len = 2) {
  return String(n).padStart(len, '0');
}

export function fmtDateTime(ms, options = {}) {
  if (!ms) return '—';
  const { seconds = true, year = true } = options;
  const d = new Date(ms);
  const date = `${year ? `${d.getFullYear()}-` : ''}${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? `:${pad(d.getSeconds())}` : ''}`;
  return `${date} ${time}`;
}

export function fmtClock(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function fmtFuture(ms, now = Date.now()) {
  if (!ms) return '—';
  const diff = ms - now;
  if (diff <= 0) return '即将执行';
  if (diff < 60_000) return '不到 1 分钟后';
  if (diff < 3_600_000) return `${Math.ceil(diff / 60_000)} 分钟后`;
  if (diff < 86_400_000) return `${Math.max(1, Math.round(diff / 3_600_000))} 小时后`;
  return `${Math.max(1, Math.round(diff / 86_400_000))} 天后`;
}

export function fmtPast(ms, now = Date.now()) {
  if (!ms) return '—';
  const diff = Math.max(0, now - ms);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

export function formatScore(value) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return number.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

export function fmtDuration(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  return `${seconds < 10 ? seconds.toFixed(2) : seconds.toFixed(1)} s`;
}

export function cronDescription(expression) {
  if (!expression) return '—';
  try {
    return cronstrue.toString(expression, {
      locale: 'zh_CN',
      use24HourTimeFormat: true,
      throwExceptionOnParseError: true,
    });
  } catch {
    return '无效的 Cron 表达式';
  }
}

export function tzShort(timezone) {
  if (!timezone) return '';
  if (timezone === 'Asia/Shanghai') return '北京时间';
  if (timezone === 'Asia/Hong_Kong') return '中国香港时间';
  if (timezone === 'UTC') return 'UTC';
  const item = TIMEZONES.find((t) => t.value === timezone);
  return item ? item.label.split(' · ')[0] : timezone;
}

export function intervalText(value, unit) {
  if (!value) return '—';
  return `每 ${value} ${UNIT_LABELS[unit] || unit}`;
}

export function scheduleMain(account) {
  if (!account) return '—';
  if (account.scheduleType === 'cron') return account.cronExpression || '—';
  return intervalText(account.intervalValue, account.intervalUnit);
}

export function scheduleSummary(account) {
  if (!account) return '—';
  if (account.scheduleType === 'cron') {
    return `${cronDescription(account.cronExpression)} · ${tzShort(account.timezone)}`;
  }
  return `${intervalText(account.intervalValue, account.intervalUnit)}执行一次 · ${tzShort(account.timezone)}`;
}

export function scheduleFromAccount(account) {
  if (!account) {
    return {
      scheduleType: 'cron',
      cronExpression: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      intervalValue: 6,
      intervalUnit: 'hours',
    };
  }
  return {
    scheduleType: account.scheduleType,
    cronExpression: account.cronExpression || '0 9 * * *',
    timezone: account.timezone || 'Asia/Shanghai',
    intervalValue: account.intervalValue || 6,
    intervalUnit: account.intervalUnit || 'hours',
  };
}

export function schedulePayload(schedule) {
  return {
    scheduleType: schedule.scheduleType,
    cronExpression: schedule.scheduleType === 'cron' ? schedule.cronExpression : null,
    timezone: schedule.timezone,
    intervalValue: schedule.scheduleType === 'interval' ? Number(schedule.intervalValue) : null,
    intervalUnit: schedule.scheduleType === 'interval' ? schedule.intervalUnit : null,
  };
}

export function buildQuery(params) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  });
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

export function initialsOf(text) {
  const value = String(text || '?').trim();
  return value.slice(0, 1).toUpperCase();
}

export function accountColor(text) {
  const palette = ['#2563EB', '#0891B2', '#7C3AED', '#DB2777', '#D97706', '#059669', '#4F46E5', '#BE123C'];
  let hash = 0;
  for (let i = 0; i < String(text).length; i += 1) hash = (hash * 31 + String(text).charCodeAt(i)) >>> 0;
  return palette[hash % palette.length];
}
