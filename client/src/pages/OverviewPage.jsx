import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Info,
  RefreshCw,
  ScrollText,
  TimerReset,
  TriangleAlert,
  UsersRound,
  XCircle,
} from 'lucide-react';
import { api } from '../api.js';
import {
  fmtDateTime,
  fmtDuration,
  fmtFuture,
  fmtPast,
  scheduleSummary,
} from '../utils.js';
import {
  AccountAvatar,
  EmptyState,
  ErrorState,
  Spinner,
  StatusBadge,
  TriggerBadge,
} from '../components/ui.jsx';

function StatCard({ icon, tone, label, value, foot, children }) {
  return (
    <div className={`stat-card tone-${tone}`}>
      <div className="stat-top">
        <span className="stat-label">{label}</span>
        <span className="stat-icon">{icon}</span>
      </div>
      <div className="stat-value">{value}</div>
      <div className="stat-foot">{foot}</div>
      {children}
    </div>
  );
}

export default function OverviewPage({ refreshKey, navigate, notify }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [localKey, setLocalKey] = useState(0);
  const [runningDue, setRunningDue] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    api('/api/overview')
      .then((res) => {
        if (alive) setData(res);
      })
      .catch((err) => {
        if (alive) setError(err.message || '加载总览数据失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [refreshKey, localKey]);

  const runDue = async () => {
    if (runningDue) return;
    setRunningDue(true);
    try {
      const result = await api('/api/tasks/run-due', { method: 'POST' });
      if (result.locked) {
        notify('info', '已有调度任务正在执行，请稍后再试');
      } else if (result.executed === 0) {
        notify('info', result.due > 0 ? '到期账号已被其他任务处理' : '当前没有到期的账号');
      } else if (result.failed > 0) {
        notify('info', `本次执行 ${result.executed} 个账号：成功 ${result.succeeded}，失败 ${result.failed}`);
      } else {
        notify('success', `本次执行 ${result.executed} 个账号，全部登录成功`);
      }
      setLocalKey((k) => k + 1);
    } catch (err) {
      notify('error', err.message || '触发任务失败');
    } finally {
      setRunningDue(false);
    }
  };

  if (loading && !data) return <OverviewSkeleton />;
  if (error && !data) {
    return <ErrorState message={error} onRetry={() => setLocalKey((k) => k + 1)} />;
  }
  if (!data) return null;

  const { accounts, today, week, chart, upcoming, recentLogs, scheduler, serverTime } = data;
  const maxTotal = Math.max(1, ...chart.map((d) => d.success + d.failed));
  const nextAlarmAt = scheduler.nextAlarmAt ?? scheduler.nextRunAt ?? null;
  const schedulerHasPlan = Boolean(nextAlarmAt);
  const schedulerStatus = scheduler.lastError
    ? { cls: 'is-waiting', label: '上次执行异常' }
    : schedulerHasPlan
      ? { cls: 'is-live', label: '已排程' }
      : { cls: 'is-idle', label: '空闲' };
  const successPct = week.successRate === null ? null : Math.round(week.successRate * 100);

  return (
    <div className="page-stack page-enter">
      {error ? (
        <div className="inline-error">
          <TriangleAlert size={15} /> {error}
          <button type="button" className="text-btn" onClick={() => setLocalKey((k) => k + 1)}>
            重试
          </button>
        </div>
      ) : null}

      <div className="stats-grid">
        <StatCard
          icon={<UsersRound size={19} />}
          tone="blue"
          label="账号总数"
          value={accounts.total}
          foot={
            <span>
              启用 <strong>{accounts.enabled}</strong> 个 · 停用 <strong>{accounts.total - accounts.enabled}</strong> 个
            </span>
          }
        >
          <div className="mini-progress">
            <span style={{ width: `${accounts.total ? (accounts.enabled / accounts.total) * 100 : 0}%` }} />
          </div>
        </StatCard>
        <StatCard
          icon={<CheckCircle2 size={19} />}
          tone="green"
          label="今日登录成功"
          value={today.success}
          foot={today.total ? `今日共执行 ${today.total} 次` : '今日还没有执行记录'}
        />
        <StatCard
          icon={<XCircle size={19} />}
          tone="red"
          label="今日登录失败"
          value={today.failed}
          foot={today.failed > 0 ? '建议前往日志查看失败原因' : '今日暂无失败记录'}
        />
        <StatCard
          icon={<Activity size={19} />}
          tone="violet"
          label="近 7 天成功率"
          value={successPct === null ? '—' : `${successPct}%`}
          foot={week.total ? `成功 ${week.success} 次 / 共 ${week.total} 次` : '近 7 天暂无执行记录'}
        >
          <div className="mini-progress violet">
            <span style={{ width: `${successPct === null ? 0 : successPct}%` }} />
          </div>
        </StatCard>
      </div>

      <div className="overview-row row-chart">
        <section className="card chart-card">
          <div className="card-head">
            <div>
              <h2>近 7 天登录趋势</h2>
              <p>按北京时间自然日统计成功与失败次数</p>
            </div>
            <div className="chart-legend">
              <span>
                <i className="legend-dot success" /> 成功
              </span>
              <span>
                <i className="legend-dot failed" /> 失败
              </span>
            </div>
          </div>
          <div className="chart-body">
            <div className="chart-y">
              <span>{maxTotal}</span>
              <span>{maxTotal >= 2 ? Math.round(maxTotal / 2) : ''}</span>
              <span>0</span>
            </div>
            <div className="chart-plot">
              <div className="chart-grid" aria-hidden="true">
                <i />
                <i />
                <i />
              </div>
              {week.total === 0 ? (
                <div className="chart-empty">
                  <ScrollText size={20} />
                  <span>近 7 天暂无执行记录</span>
                </div>
              ) : null}
              <div className="chart-bars">
                {chart.map((day) => {
                  const total = day.success + day.failed;
                  const heightPct = (total / maxTotal) * 100;
                  return (
                    <div className="chart-col" key={day.date}>
                      <div className="chart-bar-area">
                        {total > 0 ? (
                          <span className="bar-total" style={{ bottom: `calc(${heightPct}% + 6px)` }}>
                            {total}
                          </span>
                        ) : null}
                        <div
                          className={`chart-bar-stack ${total === 0 ? 'is-zero' : ''}`}
                          style={{ height: `${heightPct}%` }}
                          title={`${day.date}：成功 ${day.success} 次，失败 ${day.failed} 次`}
                        >
                          {day.failed > 0 ? (
                            <div className="bar-seg failed" style={{ height: `${(day.failed / total) * 100}%` }} />
                          ) : null}
                          {day.success > 0 ? (
                            <div className="bar-seg success" style={{ height: `${(day.success / total) * 100}%` }} />
                          ) : null}
                        </div>
                      </div>
                      <span className="chart-label">{day.label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        <section className="card scheduler-card">
          <div className="card-head">
            <div>
              <h2>调度器</h2>
              <p>Durable Objects Alarm · 无需原生 Cron Trigger</p>
            </div>
            <span className={`live-pill ${schedulerStatus.cls}`}>
              <span className="pulse-dot" /> {schedulerStatus.label}
            </span>
          </div>

          <div className="scheduler-main">
            <div className="scheduler-big">
              <span className="scheduler-big-icon">
                <TimerReset size={21} />
              </span>
              <div>
                <strong>按账号计划精确唤醒</strong>
                <small>最早到期时自动触发，执行后自动排程下一次</small>
              </div>
            </div>
            <dl className="scheduler-facts">
              <div>
                <dt>下次唤醒</dt>
                <dd>
                  {nextAlarmAt ? (
                    <>
                      {fmtFuture(nextAlarmAt, serverTime)}
                      <small>{fmtDateTime(nextAlarmAt, { seconds: false, year: false })}</small>
                    </>
                  ) : (
                    <>
                      暂无计划
                      <small>启用账号后自动排程</small>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>当前到期</dt>
                <dd className={scheduler.dueNow > 0 ? 'text-warning' : ''}>
                  {scheduler.dueNow} 个账号
                  <small>{scheduler.dueNow > 0 ? 'Alarm 将立即处理' : '等待下次唤醒'}</small>
                </dd>
              </div>
              <div>
                <dt>上次执行</dt>
                <dd>
                  {scheduler.lastRunAt ? (
                    <>
                      {scheduler.lastRunCount} 个账号
                      <small>
                        {fmtPast(scheduler.lastRunAt, serverTime)} ·{' '}
                        {fmtDateTime(scheduler.lastRunAt, { seconds: false, year: false })}
                      </small>
                    </>
                  ) : (
                    <>
                      尚未触发
                      <small>到期或手动检查后记录</small>
                    </>
                  )}
                </dd>
              </div>
            </dl>
            {scheduler.lastError ? (
              <div className="scheduler-error">
                <TriangleAlert size={15} />
                <span>{scheduler.lastError}</span>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="btn btn-secondary scheduler-run-btn"
            onClick={runDue}
            disabled={runningDue}
          >
            {runningDue ? <Spinner size={16} /> : <RefreshCw size={16} />}
            {runningDue ? '正在检查并执行…' : '立即检查到期任务'}
          </button>
          <p className="scheduler-hint">
            <Info size={14} />
            {schedulerHasPlan
              ? '新增、修改或删除账号后会自动重排下一次唤醒；Alarm 触发时间可能有少量延迟，属正常现象。'
              : '启用账号后会自动设置下一次 Alarm；也可以点击上方按钮手动检查一次到期任务。'}
          </p>
        </section>
      </div>

      <div className="overview-row row-lists">
        <section className="card upcoming-card">
          <div className="card-head">
            <div>
              <h2>即将执行</h2>
              <p>最近 5 个待执行的启用账号</p>
            </div>
            <button type="button" className="text-btn" onClick={() => navigate('accounts')}>
              账号管理 <ArrowRight size={14} />
            </button>
          </div>
          {upcoming.length === 0 ? (
            <EmptyState
              icon={<CalendarClock size={22} />}
              title="暂无待执行任务"
              description="添加并启用账号后，下一次执行计划会显示在这里。"
            >
              <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate('accounts')}>
                去添加账号
              </button>
            </EmptyState>
          ) : (
            <ul className="upcoming-list">
              {upcoming.map((item) => (
                <li key={item.id}>
                  <AccountAvatar account={item.account} size={36} />
                  <div className="upcoming-main">
                    <strong title={item.account}>{item.account}</strong>
                    <small title={scheduleSummary(item)}>{scheduleSummary(item)}</small>
                  </div>
                  <div className="upcoming-time">
                    <strong>{fmtFuture(item.nextRunAt, serverTime)}</strong>
                    <small>{fmtDateTime(item.nextRunAt, { seconds: false })}</small>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card recent-card">
          <div className="card-head">
            <div>
              <h2>最近执行</h2>
              <p>最新 6 条登录执行结果</p>
            </div>
            <button type="button" className="text-btn" onClick={() => navigate('logs')}>
              全部日志 <ArrowRight size={14} />
            </button>
          </div>
          {recentLogs.length === 0 ? (
            <EmptyState
              icon={<Clock3 size={22} />}
              title="暂无执行记录"
              description="账号按计划自动执行或手动执行后，结果会显示在这里。"
            />
          ) : (
            <div className="table-wrap compact-table">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>状态</th>
                    <th>账号</th>
                    <th>触发方式</th>
                    <th>执行时间</th>
                    <th>耗时</th>
                    <th>结果信息</th>
                  </tr>
                </thead>
                <tbody>
                  {recentLogs.map((log) => (
                    <tr key={log.id}>
                      <td>
                        <StatusBadge status={log.status} />
                      </td>
                      <td>
                        <span className="account-inline" title={log.account}>
                          {log.account}
                        </span>
                      </td>
                      <td>
                        <TriggerBadge type={log.triggerType} />
                      </td>
                      <td className="nowrap" title={fmtDateTime(log.startedAt)}>
                        {fmtPast(log.startedAt, serverTime)}
                      </td>
                      <td className="mono nowrap">{fmtDuration(log.durationMs)}</td>
                      <td>
                        <span className="message-cell" title={log.message}>
                          {log.message}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="page-stack" aria-busy="true">
      <div className="stats-grid">
        {[0, 1, 2, 3].map((i) => (
          <div className="card skeleton-card" key={i}>
            <div className="skeleton-line short" />
            <div className="skeleton-line value" />
            <div className="skeleton-line" />
          </div>
        ))}
      </div>
      <div className="overview-row row-chart">
        <div className="card skeleton-card tall">
          <div className="skeleton-line short" />
          <div className="skeleton-block" />
        </div>
        <div className="card skeleton-card tall">
          <div className="skeleton-line short" />
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <div className="skeleton-block small" />
        </div>
      </div>
    </div>
  );
}
