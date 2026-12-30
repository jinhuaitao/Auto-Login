import { useEffect, useRef, useState } from 'react';
import { CalendarClock, Clock3, Info, TimerReset } from 'lucide-react';
import { api } from '../api.js';
import {
  CRON_PRESETS,
  TIMEZONES,
  UNIT_LABELS,
  fmtDateTime,
  schedulePayload,
} from '../utils.js';
import { Spinner } from './ui.jsx';

export default function ScheduleForm({ value, onChange, disabled = false }) {
  const [preview, setPreview] = useState({ loading: true, runs: [], error: null });
  const requestId = useRef(0);

  useEffect(() => {
    const id = requestId.current + 1;
    requestId.current = id;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      if (value.scheduleType === 'interval' && !String(value.intervalValue ?? '').trim()) {
        setPreview({ loading: false, runs: [], error: '请输入间隔数值' });
        return;
      }
      setPreview((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const data = await api('/api/schedules/preview', {
          method: 'POST',
          body: schedulePayload(value),
          signal: controller.signal,
        });
        if (requestId.current === id) {
          setPreview({ loading: false, runs: data.nextRuns || [], error: null });
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
        if (requestId.current === id) {
          setPreview({ loading: false, runs: [], error: err.message || '调度配置无效' });
        }
      }
    }, 420);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    value.scheduleType,
    value.cronExpression,
    value.timezone,
    value.intervalValue,
    value.intervalUnit,
  ]);

  const set = (patch) => onChange({ ...value, ...patch });

  return (
    <div className="schedule-form">
      <div className="field-label">调度方式</div>
      <div className="schedule-type-grid">
        <button
          type="button"
          className={`schedule-type-card ${value.scheduleType === 'cron' ? 'is-active' : ''}`}
          onClick={() => set({ scheduleType: 'cron' })}
          disabled={disabled}
          aria-pressed={value.scheduleType === 'cron'}
        >
          <span className="stc-icon">
            <CalendarClock size={18} />
          </span>
          <span>
            <strong>Cron 表达式</strong>
            <small>按日历时间执行，例如每天 09:00</small>
          </span>
        </button>
        <button
          type="button"
          className={`schedule-type-card ${value.scheduleType === 'interval' ? 'is-active' : ''}`}
          onClick={() => set({ scheduleType: 'interval' })}
          disabled={disabled}
          aria-pressed={value.scheduleType === 'interval'}
        >
          <span className="stc-icon">
            <TimerReset size={18} />
          </span>
          <span>
            <strong>固定间隔</strong>
            <small>每隔 N 分钟 / 小时 / 天执行一次</small>
          </span>
        </button>
      </div>

      {value.scheduleType === 'cron' ? (
        <div className="form-grid">
          <div className="field span-2">
            <label htmlFor="schedule-cron">Cron 表达式（分 时 日 月 周）</label>
            <input
              id="schedule-cron"
              className="input mono"
              value={value.cronExpression}
              onChange={(event) => set({ cronExpression: event.target.value })}
              placeholder="0 9 * * *"
              disabled={disabled}
              spellCheck={false}
              autoComplete="off"
            />
            <div className="preset-row">
              {CRON_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  className={`chip-btn ${value.cronExpression.trim() === preset.value ? 'is-active' : ''}`}
                  onClick={() => set({ cronExpression: preset.value })}
                  disabled={disabled}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
          <div className="field span-2">
            <label htmlFor="schedule-timezone">时区</label>
            <select
              id="schedule-timezone"
              className="input select"
              value={value.timezone}
              onChange={(event) => set({ timezone: event.target.value })}
              disabled={disabled}
            >
              {TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : (
        <div className="form-grid">
          <div className="field">
            <label htmlFor="schedule-interval">执行间隔</label>
            <div className="interval-row">
              <input
                id="schedule-interval"
                className="input"
                type="number"
                min="1"
                max="10000"
                step="1"
                value={value.intervalValue}
                onChange={(event) => set({ intervalValue: event.target.value })}
                disabled={disabled}
              />
              <select
                className="input select"
                aria-label="间隔单位"
                value={value.intervalUnit}
                onChange={(event) => set({ intervalUnit: event.target.value })}
                disabled={disabled}
              >
                {Object.entries(UNIT_LABELS).map(([unit, label]) => (
                  <option key={unit} value={unit}>
                    每 {label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="schedule-timezone-interval">时区</label>
            <select
              id="schedule-timezone-interval"
              className="input select"
              value={value.timezone}
              onChange={(event) => set({ timezone: event.target.value })}
              disabled={disabled}
            >
              {TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      <div className="preview-box" aria-live="polite">
        <div className="preview-head">
          <span>
            <Clock3 size={15} /> 接下来 5 次执行
          </span>
          <small>按浏览器本地时间显示</small>
        </div>
        {preview.loading ? (
          <div className="preview-loading">
            <Spinner size={15} /> 正在计算执行时间…
          </div>
        ) : preview.error ? (
          <div className="preview-error">{preview.error}</div>
        ) : (
          <ol className="preview-list">
            {preview.runs.map((ms) => {
              const weekday = new Date(ms).toLocaleDateString('zh-CN', { weekday: 'short' });
              return (
                <li key={ms}>
                  <span>{fmtDateTime(ms, { seconds: false })}</span>
                  <em>{weekday}</em>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <p className="field-hint">
        <Info size={14} />
        调度器由 Durable Object Alarm 驱动，会在计划时间点附近自动唤醒；如遇平台延迟，实际执行时间可能略有推迟。时间均为未来时间，不会补跑过去漏掉的计划。
      </p>
    </div>
  );
}
