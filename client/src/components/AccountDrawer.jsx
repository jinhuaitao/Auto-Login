import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock3,
  KeyRound,
  Pencil,
  Play,
  ShieldCheck,
  TimerReset,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../api.js';
import {
  fmtDateTime,
  fmtDuration,
  fmtFuture,
  fmtPast,
  formatScore,
  scheduleMain,
  scheduleSummary,
  tzShort,
} from '../utils.js';
import { AccountAvatar, Spinner, StatusBadge, TriggerBadge } from './ui.jsx';

export default function AccountDrawer({
  account,
  onClose,
  onEdit,
  onRun,
  onDelete,
  onViewLogs,
  running = false,
  refreshKey = 0,
}) {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!account) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [account, onClose]);

  useEffect(() => {
    if (!account) return undefined;
    let cancelled = false;
    setLoading(true);
    setError('');
    api(`/api/accounts/${account.id}/logs?limit=8`)
      .then((data) => {
        if (!cancelled) setLogs(data.items || []);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || '加载执行记录失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [account?.id, refreshKey]);

  if (!account) return null;

  return createPortal(
    <div
      className="drawer-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="账号详情">
        <div className="drawer-head">
          <span>账号详情</span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭详情">
            <X size={18} />
          </button>
        </div>

        <div className="drawer-body">
          <div className="drawer-account">
            <AccountAvatar account={account.account} size={48} />
            <div className="drawer-account-main">
              <h2 title={account.account}>{account.account}</h2>
              <div className="drawer-account-tags">
                <span className={`badge ${account.enabled ? 'badge-success' : 'badge-neutral'}`}>
                  <span className={`dot ${account.enabled ? 'dot-live' : ''}`} />
                  {account.enabled ? '调度已启用' : '调度已停用'}
                </span>
                <StatusBadge status={account.lastStatus} size="sm" />
              </div>
            </div>
          </div>

          <div className="drawer-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onRun?.(account)}
              disabled={running}
            >
              {running ? <Spinner size={15} /> : <Play size={15} />}
              {running ? '正在登录…' : '立即执行登录'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onEdit?.(account)}>
              <Pencil size={15} /> 编辑
            </button>
            <button
              type="button"
              className="btn btn-danger-ghost btn-sm"
              onClick={() => onDelete?.(account)}
              aria-label="删除账号"
            >
              <Trash2 size={15} />
            </button>
          </div>

          <section className="drawer-section">
            <h3>调度计划</h3>
            <div className="info-card schedule-card">
              <div className="schedule-card-top">
                <span className="schedule-icon">
                  {account.scheduleType === 'cron' ? <CalendarClock size={18} /> : <TimerReset size={18} />}
                </span>
                <div>
                  <strong className="mono">{scheduleMain(account)}</strong>
                  <p>{scheduleSummary(account)}</p>
                </div>
              </div>
              <dl className="kv-grid">
                <div>
                  <dt>时区</dt>
                  <dd>{tzShort(account.timezone)}</dd>
                </div>
                <div>
                  <dt>下次执行</dt>
                  <dd>
                    {account.enabled && account.nextRunAt ? (
                      <>
                        {fmtDateTime(account.nextRunAt, { seconds: false })}
                        <small>{fmtFuture(account.nextRunAt)}</small>
                      </>
                    ) : (
                      '—'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>上次执行</dt>
                  <dd>
                    {account.lastRunAt ? (
                      <>
                        {fmtDateTime(account.lastRunAt)}
                        <small>{fmtPast(account.lastRunAt)}</small>
                      </>
                    ) : (
                      '尚未执行'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>上次耗时</dt>
                  <dd>{fmtDuration(account.lastDurationMs)}</dd>
                </div>
              </dl>
              {account.lastMessage ? (
                <div className={`last-message ${account.lastStatus === 'failed' ? 'is-failed' : ''}`}>
                  {account.lastStatus === 'success' ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                  <span>{account.lastMessage}</span>
                </div>
              ) : null}
            </div>
          </section>

          <section className="drawer-section">
            <h3>可兑换贡献值</h3>
            <div className="info-card credits-card">
              {account.lastRedeemableScore !== null && account.lastRedeemableScore !== undefined ? (
                <>
                  <div className="credits-main">
                    <div>
                      <span>可兑换贡献值</span>
                      <strong>{formatScore(account.lastRedeemableScore)}</strong>
                    </div>
                    <div className="credits-side">
                      <span>可用 Credits</span>
                      <strong>{formatScore(account.lastBalanceCredits)}</strong>
                    </div>
                  </div>
                  <p className="credits-note">
                    来自最近一次成功登录时目标站点返回的数据（{fmtDateTime(account.lastRunAt)}）。
                  </p>
                </>
              ) : (
                <p className="credits-empty">
                  {account.lastStatus === 'failed'
                    ? '最近一次执行未获取到贡献值，登录成功后会自动显示。'
                    : '执行一次成功登录后，这里会显示目标站点返回的可兑换贡献值。'}
                </p>
              )}
            </div>
          </section>

          <section className="drawer-section">
            <h3>登录凭据</h3>
            <div className="info-card credential-card">
              <div className="credential-row">
                <span className="credential-icon">
                  <KeyRound size={16} />
                </span>
                <div>
                  <strong>密码已加密保存</strong>
                  <p>••••••••••••</p>
                </div>
                <ShieldCheck size={18} className="shield-ok" />
              </div>
              <p className="credential-note">AES-256-GCM 加密存储，仅在执行登录时于服务端内存中解密，不回显给浏览器。</p>
            </div>
          </section>

          <section className="drawer-section">
            <div className="drawer-section-head">
              <h3>最近执行记录</h3>
              <button type="button" className="text-btn" onClick={() => onViewLogs?.(account)}>
                查看全部 <ArrowRight size={14} />
              </button>
            </div>
            {loading ? (
              <div className="mini-log-skeleton">
                <div className="skeleton-line" />
                <div className="skeleton-line" />
                <div className="skeleton-line short" />
              </div>
            ) : error ? (
              <div className="inline-error">{error}</div>
            ) : logs.length === 0 ? (
              <div className="mini-empty">
                <Clock3 size={18} />
                <span>还没有执行记录，点击「立即执行登录」测试一次。</span>
              </div>
            ) : (
              <ul className="mini-log-list">
                {logs.map((log) => (
                  <li key={log.id} className={`mini-log ${log.status === 'failed' ? 'is-failed' : ''}`}>
                    <span className={`mini-log-dot ${log.status}`}>
                      {log.status === 'success' ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                    </span>
                    <div className="mini-log-main">
                      <div className="mini-log-top">
                        <TriggerBadge type={log.triggerType} />
                        <time>{fmtDateTime(log.startedAt)}</time>
                      </div>
                      <p title={log.message}>{log.message}</p>
                      <small>{fmtDuration(log.durationMs)}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
