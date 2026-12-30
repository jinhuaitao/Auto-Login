import { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  Pencil,
  Play,
  Plus,
  Search,
  TimerReset,
  Trash2,
  Upload,
  UsersRound,
  X,
} from 'lucide-react';
import { api } from '../api.js';
import {
  fmtDateTime,
  fmtFuture,
  fmtPast,
  formatScore,
  scheduleMain,
  scheduleSummary,
} from '../utils.js';
import {
  AccountAvatar,
  EmptyState,
  ErrorState,
  Spinner,
  StatusBadge,
  Switch,
} from '../components/ui.jsx';
import AccountModal from '../components/AccountModal.jsx';
import BatchModal from '../components/BatchModal.jsx';
import AccountDrawer from '../components/AccountDrawer.jsx';

export default function AccountsPage({ refreshKey, notify, confirm, navigate }) {
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [localKey, setLocalKey] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [scheduleFilter, setScheduleFilter] = useState('all');
  const [modal, setModal] = useState({ open: false, mode: 'create', account: null });
  const [batchOpen, setBatchOpen] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [drawerRefresh, setDrawerRefresh] = useState(0);
  const [runningId, setRunningId] = useState(null);
  const [togglingId, setTogglingId] = useState(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    api('/api/accounts')
      .then((data) => {
        if (alive) setAccounts(data.items || []);
      })
      .catch((err) => {
        if (alive) setError(err.message || '加载账号列表失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [refreshKey, localKey]);

  const counts = useMemo(() => {
    return {
      total: accounts.length,
      enabled: accounts.filter((a) => a.enabled).length,
      disabled: accounts.filter((a) => !a.enabled).length,
      cron: accounts.filter((a) => a.scheduleType === 'cron').length,
      interval: accounts.filter((a) => a.scheduleType === 'interval').length,
    };
  }, [accounts]);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return accounts.filter((account) => {
      if (keyword && !account.account.toLowerCase().includes(keyword)) return false;
      if (statusFilter === 'enabled' && !account.enabled) return false;
      if (statusFilter === 'disabled' && account.enabled) return false;
      if (scheduleFilter !== 'all' && account.scheduleType !== scheduleFilter) return false;
      return true;
    });
  }, [accounts, search, statusFilter, scheduleFilter]);

  const hasFilters = Boolean(search.trim()) || statusFilter !== 'all' || scheduleFilter !== 'all';
  const selectedAccount = accounts.find((a) => a.id === selectedId) || null;

  const clearFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setScheduleFilter('all');
  };

  const openCreate = () => setModal({ open: true, mode: 'create', account: null });
  const openEdit = (account) => setModal({ open: true, mode: 'edit', account });

  const handleSaved = (saved, mode) => {
    setAccounts((prev) => {
      if (mode === 'edit') return prev.map((item) => (item.id === saved.id ? saved : item));
      return [saved, ...prev];
    });
  };

  const handleImported = () => {
    setLocalKey((k) => k + 1);
  };

  const toggleEnabled = async (account) => {
    if (togglingId) return;
    setTogglingId(account.id);
    try {
      const data = await api(`/api/accounts/${account.id}`, {
        method: 'PATCH',
        body: { enabled: !account.enabled },
      });
      setAccounts((prev) => prev.map((item) => (item.id === data.account.id ? data.account : item)));
      notify('success', data.account.enabled ? `已启用 ${account.account} 的自动登录` : `已停用 ${account.account} 的自动登录`);
    } catch (err) {
      notify('error', err.message || '更新账号状态失败');
    } finally {
      setTogglingId(null);
    }
  };

  const runNow = async (account) => {
    if (runningId) return;
    setRunningId(account.id);
    try {
      const data = await api(`/api/accounts/${account.id}/run`, { method: 'POST' });
      setAccounts((prev) => prev.map((item) => (item.id === data.account.id ? data.account : item)));
      setDrawerRefresh((k) => k + 1);
      if (data.log.status === 'success') {
        const scoreText =
          data.log.redeemableScore !== null && data.log.redeemableScore !== undefined
            ? `可兑换贡献值 ${formatScore(data.log.redeemableScore)}`
            : '贡献值未返回';
        notify('success', `${account.account} 登录成功 · ${scoreText} · 耗时 ${data.log.durationMs} ms`);
      } else {
        notify('error', `${account.account} 登录失败：${data.log.message}`);
      }
    } catch (err) {
      notify('error', err.message || '执行登录失败');
    } finally {
      setRunningId(null);
    }
  };

  const deleteAccount = async (account) => {
    const ok = await confirm({
      title: '删除账号',
      message: `确定删除账号「${account.account}」吗？删除后无法恢复，该账号的调度计划会立即停止，已产生的登录日志将继续保留。`,
      confirmLabel: '确认删除',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api(`/api/accounts/${account.id}`, { method: 'DELETE' });
      setAccounts((prev) => prev.filter((item) => item.id !== account.id));
      if (selectedId === account.id) setSelectedId(null);
      notify('success', `账号 ${account.account} 已删除`);
    } catch (err) {
      notify('error', err.message || '删除账号失败');
    }
  };

  const handleViewLogs = (account) => {
    setSelectedId(null);
    navigate('logs', { accountId: account.id });
  };

  return (
    <div className="page-stack page-enter">
      <div className="card toolbar-card">
        <div className="toolbar-filters">
          <div className="search-box">
            <Search size={17} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索账号…"
              aria-label="搜索账号"
            />
            {search ? (
              <button type="button" onClick={() => setSearch('')} aria-label="清空搜索">
                <X size={15} />
              </button>
            ) : null}
          </div>
          <select
            className="input select toolbar-select"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            aria-label="按状态筛选"
          >
            <option value="all">全部状态</option>
            <option value="enabled">已启用</option>
            <option value="disabled">已停用</option>
          </select>
          <select
            className="input select toolbar-select"
            value={scheduleFilter}
            onChange={(event) => setScheduleFilter(event.target.value)}
            aria-label="按调度方式筛选"
          >
            <option value="all">全部调度方式</option>
            <option value="cron">Cron 表达式</option>
            <option value="interval">固定间隔</option>
          </select>
        </div>
        <div className="toolbar-actions">
          <button type="button" className="btn btn-secondary" onClick={() => setBatchOpen(true)}>
            <Upload size={16} /> 批量添加
          </button>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Plus size={17} /> 添加账号
          </button>
        </div>
      </div>

      <div className="list-meta">
        <span>
          共 <strong>{counts.total}</strong> 个账号 · 已启用 <strong>{counts.enabled}</strong> · 已停用{' '}
          <strong>{counts.disabled}</strong> · Cron <strong>{counts.cron}</strong> · 固定间隔{' '}
          <strong>{counts.interval}</strong>
        </span>
        {hasFilters ? (
          <span className="filter-result">
            筛选出 <strong>{filtered.length}</strong> 个
            <button type="button" className="text-btn" onClick={clearFilters}>
              清除筛选
            </button>
          </span>
        ) : null}
      </div>

      {loading && accounts.length === 0 ? (
        <div className="card table-card">
          <div className="table-skeleton">
            {[0, 1, 2, 3].map((i) => (
              <div className="table-skeleton-row" key={i}>
                <div className="skeleton-line short" />
                <div className="skeleton-line" />
                <div className="skeleton-line" />
                <div className="skeleton-line short" />
              </div>
            ))}
          </div>
        </div>
      ) : error && accounts.length === 0 ? (
        <ErrorState message={error} onRetry={() => setLocalKey((k) => k + 1)} />
      ) : accounts.length === 0 ? (
        <div className="card empty-card">
          <EmptyState
            icon={<UsersRound size={26} />}
            title="还没有添加任何账号"
            description="添加需要自动登录的 AgentScope Platform 账号，并为每个账号设置独立的 Cron 表达式或固定间隔。"
          >
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={16} /> 添加第一个账号
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setBatchOpen(true)}>
              <Upload size={16} /> 批量添加
            </button>
          </EmptyState>
        </div>
      ) : filtered.length === 0 ? (
        <div className="card empty-card">
          <EmptyState
            icon={<Search size={24} />}
            title="没有符合条件的账号"
            description="试试更换关键词，或清除当前筛选条件。"
          >
            <button type="button" className="btn btn-secondary" onClick={clearFilters}>
              清除筛选
            </button>
          </EmptyState>
        </div>
      ) : (
        <div className="card table-card">
          <div className="mobile-scroll-hint">← 左右滑动表格，查看全部列与操作 →</div>
          <div className="table-wrap accounts-table-wrap">
            <table className="data-table accounts-table">
              <thead>
                <tr>
                  <th>账号</th>
                  <th>状态</th>
                  <th>调度计划</th>
                  <th>下次执行</th>
                  <th>最近结果</th>
                  <th className="align-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((account) => {
                  const isRunning = runningId === account.id;
                  return (
                    <tr key={account.id} className={selectedId === account.id ? 'is-selected' : ''}>
                      <td>
                        <button
                          type="button"
                          className="account-cell"
                          onClick={() => setSelectedId(account.id)}
                          title="查看账号详情"
                        >
                          <AccountAvatar account={account.account} size={38} />
                          <span>
                            <strong>{account.account}</strong>
                            <small>添加于 {fmtDateTime(account.createdAt, { seconds: false })}</small>
                          </span>
                        </button>
                      </td>
                      <td>
                        <div className="toggle-cell">
                          <Switch
                            checked={account.enabled}
                            onChange={() => toggleEnabled(account)}
                            disabled={togglingId === account.id}
                            label={account.enabled ? `停用 ${account.account}` : `启用 ${account.account}`}
                          />
                          <span className={account.enabled ? 'text-success' : 'muted'}>
                            {account.enabled ? '已启用' : '已停用'}
                          </span>
                        </div>
                      </td>
                      <td>
                        <div className="schedule-cell">
                          <span className={`schedule-pill ${account.scheduleType}`}>
                            {account.scheduleType === 'cron' ? <CalendarClock size={13} /> : <TimerReset size={13} />}
                            <span className="mono">{scheduleMain(account)}</span>
                          </span>
                          <small title={scheduleSummary(account)}>{scheduleSummary(account)}</small>
                        </div>
                      </td>
                      <td>
                        {account.enabled && account.nextRunAt ? (
                          <div className="next-cell">
                            <strong>{fmtFuture(account.nextRunAt)}</strong>
                            <small>{fmtDateTime(account.nextRunAt, { seconds: false })}</small>
                          </div>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        {account.lastStatus ? (
                          <div className="result-cell">
                            <div>
                              <StatusBadge status={account.lastStatus} />
                              <small className="result-time">{fmtPast(account.lastRunAt)}</small>
                            </div>
                            <small className="result-msg" title={account.lastMessage}>
                              {account.lastMessage}
                            </small>
                          </div>
                        ) : (
                          <span className="muted">尚未执行</span>
                        )}
                      </td>
                      <td>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-run btn-sm"
                            onClick={() => runNow(account)}
                            disabled={isRunning || Boolean(runningId)}
                          >
                            {isRunning ? <Spinner size={14} /> : <Play size={14} />}
                            <span>{isRunning ? '执行中' : '立即执行'}</span>
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => openEdit(account)}
                            aria-label={`编辑 ${account.account}`}
                            title="编辑"
                          >
                            <Pencil size={16} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn danger"
                            onClick={() => deleteAccount(account)}
                            aria-label={`删除 ${account.account}`}
                            title="删除"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <AccountModal
        open={modal.open}
        mode={modal.mode}
        account={modal.account}
        onClose={() => setModal({ open: false, mode: 'create', account: null })}
        onSaved={handleSaved}
        notify={notify}
      />
      <BatchModal
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        onImported={handleImported}
        notify={notify}
      />
      <AccountDrawer
        account={selectedAccount}
        onClose={() => setSelectedId(null)}
        onEdit={openEdit}
        onRun={runNow}
        onDelete={deleteAccount}
        onViewLogs={handleViewLogs}
        running={selectedAccount ? runningId === selectedAccount.id : false}
        refreshKey={drawerRefresh}
      />
    </div>
  );
}
