import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  ScrollText,
  TimerReset,
  UsersRound,
  X,
} from 'lucide-react';
import { api } from './api.js';
import AuthPage from './pages/AuthPage.jsx';
import OverviewPage from './pages/OverviewPage.jsx';
import AccountsPage from './pages/AccountsPage.jsx';
import LogsPage from './pages/LogsPage.jsx';
import {
  BrandMark,
  ConfirmDialog,
  Spinner,
  Toast,
} from './components/ui.jsx';
import PasswordModal from './components/PasswordModal.jsx';

const PAGES = ['overview', 'accounts', 'logs'];
const PAGE_META = {
  overview: { title: '总览', subtitle: '账号运行状态与调度器排程一览' },
  accounts: { title: '账号管理', subtitle: '维护登录凭据，为每个账号配置独立的执行计划' },
  logs: { title: '登录日志', subtitle: '查看每次登录的执行状态、耗时与结果' },
};
const NAV_ITEMS = [
  { key: 'overview', label: '总览', icon: LayoutDashboard },
  { key: 'accounts', label: '账号管理', icon: UsersRound },
  { key: 'logs', label: '登录日志', icon: ScrollText },
];

function readHashPage() {
  const hash = window.location.hash.replace(/^#\/?/, '');
  return PAGES.includes(hash) ? hash : 'overview';
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState('');
  const [auth, setAuth] = useState(null);
  const [page, setPage] = useState(readHashPage);
  const [refreshKey, setRefreshKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [logAccountId, setLogAccountId] = useState(null);
  const [toast, setToast] = useState(null);
  const [confirmState, setConfirmState] = useState(null);
  const toastTimer = useRef(null);
  const confirmResolver = useRef(null);
  const refreshTimer = useRef(null);
  const authRef = useRef(null);

  useEffect(() => {
    authRef.current = auth;
  }, [auth]);

  const notify = useCallback((type, message) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ type, message });
    toastTimer.current = setTimeout(() => setToast(null), 4600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);

  const loadStatus = useCallback(async () => {
    setBooting(true);
    setBootError('');
    try {
      const data = await api('/api/auth/status', { auth: false });
      setAuth(data);
    } catch (err) {
      setBootError(err.message || '无法连接服务端');
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    const onUnauthorized = () => {
      if (!authRef.current?.authenticated) return;
      setAuth((prev) => (prev ? { ...prev, authenticated: false, admin: null } : prev));
      notify('info', '登录已过期，请重新登录');
    };
    window.addEventListener('asl:unauthorized', onUnauthorized);
    return () => window.removeEventListener('asl:unauthorized', onUnauthorized);
  }, [notify]);

  useEffect(() => {
    const onHash = () => setPage(readHashPage());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = useCallback((next, params = {}) => {
    if (!PAGES.includes(next)) return;
    if (params.accountId) setLogAccountId(params.accountId);
    else if (next === 'logs') setLogAccountId(null);
    setPage(next);
    setSidebarOpen(false);
    if (window.location.hash !== `#${next}`) {
      window.history.replaceState(null, '', `#${next}`);
    }
  }, []);

  const confirm = useCallback((options) => {
    return new Promise((resolve) => {
      confirmResolver.current = resolve;
      setConfirmState(options);
    });
  }, []);

  const resolveConfirm = useCallback((result) => {
    confirmResolver.current?.(result);
    confirmResolver.current = null;
    setConfirmState(null);
  }, []);

  const refresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshKey((k) => k + 1);
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => setRefreshing(false), 700);
  };

  const handleAuthed = (data) => {
    setAuth({
      initialized: true,
      authenticated: true,
      admin: data.admin,
      configured: data.configured,
    });
    if (window.location.hash === '#accounts' || window.location.hash === '#logs') {
      setPage(readHashPage());
    }
  };

  const logout = async () => {
    try {
      await api('/api/auth/logout', { method: 'POST', auth: false });
    } catch {
      /* clear local state regardless */
    }
    setAuth((prev) => (prev ? { ...prev, authenticated: false, admin: null } : prev));
    setSidebarOpen(false);
    notify('info', '已安全退出登录');
  };

  if (booting) {
    return (
      <div className="boot-screen">
        <BrandMark size={52} />
        <div className="boot-title">AgentScope 登录调度台</div>
        <div className="boot-sub">
          <Spinner size={16} /> 正在加载调度台…
        </div>
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="boot-screen">
        <div className="boot-error-icon">
          <AlertTriangle size={26} />
        </div>
        <div className="boot-title">无法加载调度台</div>
        <div className="boot-sub">{bootError}</div>
        <button type="button" className="btn btn-primary" onClick={loadStatus}>
          重新加载
        </button>
      </div>
    );
  }

  if (!auth?.initialized || !auth?.authenticated || !auth?.admin) {
    return (
      <>
        <AuthPage
          status={{ initialized: Boolean(auth?.initialized), configured: Boolean(auth?.configured) }}
          onAuthed={handleAuthed}
          notify={notify}
        />
        <Toast toast={toast} onClose={() => setToast(null)} />
      </>
    );
  }

  const meta = PAGE_META[page];
  const admin = auth.admin;

  return (
    <div className="app-shell">
      <div
        className={`sidebar-backdrop ${sidebarOpen ? 'is-open' : ''}`}
        onClick={() => setSidebarOpen(false)}
      />
      <aside className={`sidebar ${sidebarOpen ? 'is-open' : ''}`}>
        <div className="sidebar-glow" aria-hidden="true" />
        <div className="sidebar-brand">
          <BrandMark size={38} />
          <div>
            <strong>登录调度台</strong>
            <span>AgentScope Platform</span>
          </div>
          <button
            type="button"
            className="sidebar-close"
            onClick={() => setSidebarOpen(false)}
            aria-label="关闭导航"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="主导航">
          <span className="nav-label">工作台</span>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                className={`nav-item ${page === item.key ? 'is-active' : ''}`}
                onClick={() => navigate(item.key)}
                aria-current={page === item.key ? 'page' : undefined}
              >
                <Icon size={18} />
                <span>{item.label}</span>
                {page === item.key ? <i className="nav-indicator" /> : null}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-spacer" />

        <div className="sidebar-status-card">
          <div className="ssc-head">
            <span className="ssc-icon">
              <TimerReset size={15} />
            </span>
            <span>Alarm 调度</span>
            <span className="ssc-tag">按计划</span>
          </div>
          <p>Durable Object Alarm 在最早到期时自动唤醒，按账号计划执行并重排下一次，无需原生 Cron Trigger。</p>
          <a href="https://platform.agentscope.io" target="_blank" rel="noopener noreferrer">
            platform.agentscope.io <ArrowUpRight size={13} />
          </a>
        </div>

        <div className="sidebar-user">
          <span className="user-avatar">{admin.username.slice(0, 1).toUpperCase()}</span>
          <div className="user-main">
            <strong title={admin.username}>{admin.username}</strong>
            <small>管理员</small>
          </div>
          <button
            type="button"
            className="sidebar-icon-btn"
            onClick={() => setPasswordOpen(true)}
            title="修改密码"
            aria-label="修改管理员密码"
          >
            <KeyRound size={16} />
          </button>
          <button
            type="button"
            className="sidebar-icon-btn"
            onClick={logout}
            title="退出登录"
            aria-label="退出登录"
          >
            <LogOut size={16} />
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-btn menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="打开导航"
            >
              <Menu size={19} />
            </button>
            <div>
              <h1>{meta.title}</h1>
              <p>{meta.subtitle}</p>
            </div>
          </div>
          <div className="topbar-right">
            <span className="topbar-target">
              <span className="target-dot" /> 目标 · platform.agentscope.io
            </span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={refresh} disabled={refreshing}>
              <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
              刷新数据
            </button>
          </div>
        </header>

        <div className="content">
          {!auth.configured ? (
            <div className="config-banner" role="alert">
              <AlertTriangle size={18} />
              <div>
                <strong>尚未配置凭据加密密钥 CREDENTIALS_KEY</strong>
                <p>
                  账号密码目前无法保存或解密。请在 Cloudflare 项目中执行
                  <code>npx wrangler secret put CREDENTIALS_KEY</code>
                  配置 32 字节密钥后重新访问；管理员登录与已有日志不受影响。
                </p>
              </div>
            </div>
          ) : null}

          {page === 'overview' ? (
            <OverviewPage refreshKey={refreshKey} navigate={navigate} notify={notify} />
          ) : null}
          {page === 'accounts' ? (
            <AccountsPage
              refreshKey={refreshKey}
              notify={notify}
              confirm={confirm}
              navigate={navigate}
            />
          ) : null}
          {page === 'logs' ? (
            <LogsPage
              refreshKey={refreshKey}
              notify={notify}
              navigate={navigate}
              initialAccountId={logAccountId}
            />
          ) : null}
        </div>
      </div>

      <PasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} notify={notify} />
      <ConfirmDialog state={confirmState} onResolve={resolveConfirm} />
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}
