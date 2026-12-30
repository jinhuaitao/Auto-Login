import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  RotateCcw,
  ScrollText,
  Search,
  X,
} from 'lucide-react';
import { api, downloadLogsCsv } from '../api.js';
import {
  buildQuery,
  fmtDateTime,
  fmtDuration,
  fmtPast,
  formatScore,
} from '../utils.js';
import {
  EmptyState,
  ErrorState,
  Spinner,
  StatusBadge,
  TriggerBadge,
} from '../components/ui.jsx';

const PAGE_SIZE = 15;
const RANGE_OPTIONS = [
  { value: 'all', label: '全部时间' },
  { value: '24h', label: '近 24 小时' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
];

function rangeToFrom(range) {
  if (range === '24h') return Date.now() - 24 * 3_600_000;
  if (range === '7d') return Date.now() - 7 * 86_400_000;
  if (range === '30d') return Date.now() - 30 * 86_400_000;
  return undefined;
}

function pageWindow(totalPages, page) {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const pages = new Set([1, totalPages, page - 1, page, page + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= totalPages).sort((a, b) => a - b);
  const out = [];
  let prev = 0;
  for (const p of sorted) {
    if (p - prev > 1) out.push('…');
    out.push(p);
    prev = p;
  }
  return out;
}

export default function LogsPage({ refreshKey, notify, navigate, initialAccountId }) {
  const [accounts, setAccounts] = useState([]);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [triggerType, setTriggerType] = useState('all');
  const [accountId, setAccountId] = useState(initialAccountId ? String(initialAccountId) : '');
  const [range, setRange] = useState('all');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [localKey, setLocalKey] = useState(0);
  const [expandedId, setExpandedId] = useState(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (initialAccountId) {
      setAccountId(String(initialAccountId));
      setPage(1);
    }
  }, [initialAccountId]);

  useEffect(() => {
    let alive = true;
    api('/api/accounts')
      .then((res) => {
        if (alive) setAccounts(res.items || []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [refreshKey]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const filterParams = useMemo(
    () => ({
      search: search || undefined,
      status: status === 'all' ? undefined : status,
      triggerType: triggerType === 'all' ? undefined : triggerType,
      accountId: accountId || undefined,
      from: rangeToFrom(range),
    }),
    [search, status, triggerType, accountId, range],
  );

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    api(`/api/logs${buildQuery({ ...filterParams, page, pageSize: PAGE_SIZE })}`, {
      signal: controller.signal,
    })
      .then((res) => {
        if (!alive) return;
        setData(res);
        if (res.totalPages && page > res.totalPages) setPage(res.totalPages);
      })
      .catch((err) => {
        if (!alive || err?.name === 'AbortError') return;
        setError(err.message || '加载登录日志失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [filterParams, page, refreshKey, localKey]);

  const hasFilters = Boolean(
    searchInput.trim() || status !== 'all' || triggerType !== 'all' || accountId || range !== 'all',
  );

  const resetFilters = () => {
    setSearchInput('');
    setSearch('');
    setStatus('all');
    setTriggerType('all');
    setAccountId('');
    setRange('all');
    setPage(1);
    setExpandedId(null);
  };

  const changeFilter = (setter) => (event) => {
    setter(event.target.value);
    setPage(1);
    setExpandedId(null);
  };

  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await downloadLogsCsv({ ...filterParams, from: rangeToFrom(range) });
      notify('success', 'CSV 已开始下载（最多导出 5000 条）');
    } catch (err) {
      notify('error', err.message || '导出 CSV 失败');
    } finally {
      setExporting(false);
    }
  };

  const accountMissing =
    accountId && !accounts.some((a) => String(a.id) === String(accountId));

  const items = data?.items || [];
  const total = data?.total || 0;
  const totalPages = data?.totalPages || 1;

  return (
    <div className="page-stack page-enter">
      <div className="card toolbar-card logs-toolbar">
        <div className="toolbar-filters logs-filters">
          <div className="search-box">
            <Search size={17} />
            <input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="搜索账号、结果信息或目标用户…"
              aria-label="搜索日志"
            />
            {searchInput ? (
              <button type="button" onClick={() => setSearchInput('')} aria-label="清空搜索">
                <X size={15} />
              </button>
            ) : null}
          </div>
          <select className="input select toolbar-select" value={status} onChange={changeFilter(setStatus)} aria-label="按结果筛选">
            <option value="all">全部结果</option>
            <option value="success">成功</option>
            <option value="failed">失败</option>
          </select>
          <select
            className="input select toolbar-select"
            value={triggerType}
            onChange={changeFilter(setTriggerType)}
            aria-label="按触发方式筛选"
          >
            <option value="all">全部触发方式</option>
            <option value="scheduled">定时任务</option>
            <option value="manual">手动执行</option>
          </select>
          <select className="input select toolbar-select" value={accountId} onChange={changeFilter(setAccountId)} aria-label="按账号筛选">
            <option value="">全部账号</option>
            {accountMissing ? <option value={accountId}>账号 #{accountId}</option> : null}
            {accounts.map((account) => (
              <option key={account.id} value={String(account.id)}>
                {account.account}
              </option>
            ))}
          </select>
          <select className="input select toolbar-select" value={range} onChange={changeFilter(setRange)} aria-label="按时间范围筛选">
            {RANGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="toolbar-actions">
          <button type="button" className="btn btn-ghost" onClick={resetFilters} disabled={!hasFilters}>
            <RotateCcw size={15} /> 重置
          </button>
          <button type="button" className="btn btn-secondary" onClick={exportCsv} disabled={exporting}>
            {exporting ? <Spinner size={15} /> : <Download size={16} />}
            {exporting ? '导出中…' : '导出 CSV'}
          </button>
        </div>
      </div>

      <div className="list-meta">
        <span>
          共 <strong>{total}</strong> 条执行记录
          {data ? ` · 第 ${data.page} / ${data.totalPages} 页` : ''}
          {loading && data ? ' · 正在更新…' : ''}
        </span>
        {hasFilters ? (
          <span className="filter-result">
            已应用筛选
            <button type="button" className="text-btn" onClick={resetFilters}>
              清除全部
            </button>
          </span>
        ) : null}
      </div>

      {error ? (
        <div className="inline-error">
          {error}
          <button type="button" className="text-btn" onClick={() => setLocalKey((k) => k + 1)}>
            重试
          </button>
        </div>
      ) : null}

      {loading && !data ? (
        <div className="card table-card">
          <div className="table-skeleton">
            {[0, 1, 2, 3, 4].map((i) => (
              <div className="table-skeleton-row" key={i}>
                <div className="skeleton-line short" />
                <div className="skeleton-line" />
                <div className="skeleton-line" />
                <div className="skeleton-line short" />
              </div>
            ))}
          </div>
        </div>
      ) : !data ? (
        <ErrorState message={error || '加载失败'} onRetry={() => setLocalKey((k) => k + 1)} />
      ) : items.length === 0 ? (
        <div className="card empty-card">
          {hasFilters ? (
            <EmptyState
              icon={<Search size={24} />}
              title="没有符合条件的日志"
              description="当前筛选条件下没有执行记录，试试放宽时间范围或清除筛选。"
            >
              <button type="button" className="btn btn-secondary" onClick={resetFilters}>
                清除全部筛选
              </button>
            </EmptyState>
          ) : (
            <EmptyState
              icon={<ScrollText size={26} />}
              title="暂无登录日志"
              description="账号按计划自动执行或手动执行登录后，每次结果都会记录在这里。"
            >
              <button type="button" className="btn btn-primary" onClick={() => navigate('accounts')}>
                去账号管理
              </button>
            </EmptyState>
          )}
        </div>
      ) : (
        <div className={`card table-card ${loading ? 'is-refreshing' : ''}`}>
          <div className="mobile-scroll-hint">← 左右滑动表格，查看全部列与详情 →</div>
          <div className="table-wrap logs-table-wrap">
            <table className="data-table logs-table">
              <thead>
                <tr>
                  <th>执行时间</th>
                  <th>账号</th>
                  <th>触发方式</th>
                  <th>状态</th>
                  <th>耗时</th>
                  <th>HTTP</th>
                  <th>结果信息</th>
                  <th aria-label="展开详情" />
                </tr>
              </thead>
              <tbody>
                {items.map((log) => {
                  const expanded = expandedId === log.id;
                  return (
                    <FragmentRow
                      key={log.id}
                      log={log}
                      expanded={expanded}
                      onToggle={() => setExpandedId(expanded ? null : log.id)}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="table-pagination">
            <span className="pagination-info">
              第 <strong>{data.page}</strong> / {data.totalPages} 页 · 每页 {PAGE_SIZE} 条
            </span>
            <div className="pagination-controls">
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPage(1)}
                disabled={page <= 1 || loading}
                aria-label="第一页"
              >
                <ChevronsLeft size={17} />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || loading}
                aria-label="上一页"
              >
                <ChevronLeft size={17} />
              </button>
              {pageWindow(totalPages, page).map((item, index) =>
                item === '…' ? (
                  <span className="page-ellipsis" key={`e-${index}`}>
                    …
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    className={`page-btn ${item === page ? 'is-active' : ''}`}
                    onClick={() => setPage(item)}
                    disabled={loading}
                    aria-current={item === page ? 'page' : undefined}
                  >
                    {item}
                  </button>
                ),
              )}
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages || loading}
                aria-label="下一页"
              >
                <ChevronRight size={17} />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPage(totalPages)}
                disabled={page >= totalPages || loading}
                aria-label="最后一页"
              >
                <ChevronsRight size={17} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function FragmentRow({ log, expanded, onToggle }) {
  return (
    <>
      <tr className={`log-row ${expanded ? 'is-expanded' : ''}`} onClick={onToggle} aria-expanded={expanded}>
        <td className="nowrap">
          <div className="log-time">
            <strong>{fmtDateTime(log.startedAt)}</strong>
            <small>{fmtPast(log.startedAt)}</small>
          </div>
        </td>
        <td>
          <span className="account-inline" title={log.account}>
            {log.account}
          </span>
        </td>
        <td>
          <TriggerBadge type={log.triggerType} />
        </td>
        <td>
          <StatusBadge status={log.status} />
        </td>
        <td className="mono nowrap">{fmtDuration(log.durationMs)}</td>
        <td className="mono nowrap">{log.httpStatus ?? '—'}</td>
        <td>
          <span className="message-cell wide" title={log.message}>
            {log.message}
          </span>
        </td>
        <td className="align-right">
          <button
            type="button"
            className="icon-btn expand-btn"
            onClick={(event) => {
              event.stopPropagation();
              onToggle();
            }}
            aria-label={expanded ? '收起详情' : '展开详情'}
            aria-expanded={expanded}
          >
            <ChevronDown size={17} />
          </button>
        </td>
      </tr>
      {expanded ? (
        <tr className="log-detail-row">
          <td colSpan={8}>
            <div className="log-detail">
              <div className="log-detail-message">
                <span className={`detail-status ${log.status}`} />
                <div>
                  <strong>{log.status === 'success' ? '执行成功' : '执行失败'}</strong>
                  <p>{log.message}</p>
                </div>
              </div>
              <dl className="log-detail-grid">
                <div>
                  <dt>错误码</dt>
                  <dd className="mono">{log.errorCode || '—'}</dd>
                </div>
                <div>
                  <dt>目标用户</dt>
                  <dd>{log.targetUser || '—'}</dd>
                </div>
                <div>
                  <dt>开始时间</dt>
                  <dd>{fmtDateTime(log.startedAt)}</dd>
                </div>
                <div>
                  <dt>完成时间</dt>
                  <dd>{fmtDateTime(log.finishedAt)}</dd>
                </div>
                <div>
                  <dt>耗时</dt>
                  <dd>{fmtDuration(log.durationMs)}</dd>
                </div>
                <div>
                  <dt>HTTP 状态</dt>
                  <dd className="mono">{log.httpStatus ?? '—'}</dd>
                </div>
                <div>
                  <dt>可兑换贡献值</dt>
                  <dd>{formatScore(log.redeemableScore)}</dd>
                </div>
                <div>
                  <dt>可用 Credits</dt>
                  <dd>{formatScore(log.balanceCredits)}</dd>
                </div>
                <div>
                  <dt>触发方式</dt>
                  <dd>{log.triggerType === 'scheduled' ? '定时任务' : '手动执行'}</dd>
                </div>
                <div>
                  <dt>日志 ID</dt>
                  <dd className="mono">#{log.id}</dd>
                </div>
              </dl>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}
