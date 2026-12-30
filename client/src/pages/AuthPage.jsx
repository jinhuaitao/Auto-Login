import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  Eye,
  EyeOff,
  LockKeyhole,
  ScrollText,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { api } from '../api.js';
import { BrandMark, Spinner } from '../components/ui.jsx';

export default function AuthPage({ status, onAuthed, notify }) {
  const setup = !status.initialized;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    if (loading) return;
    setError('');
    const name = username.trim();
    if (!name) {
      setError('请输入管理员用户名');
      return;
    }
    if (!password) {
      setError('请输入密码');
      return;
    }
    if (setup) {
      if (!/^[A-Za-z0-9_.-]{2,32}$/.test(name)) {
        setError('用户名需为 2–32 位字母、数字、点、下划线或短横线');
        return;
      }
      if (password.length < 10) {
        setError('管理员密码至少需要 10 位字符');
        return;
      }
      if (password !== confirm) {
        setError('两次输入的密码不一致');
        return;
      }
    }
    setLoading(true);
    try {
      const data = await api(setup ? '/api/auth/setup' : '/api/auth/login', {
        method: 'POST',
        body: { username: name, password },
        auth: false,
      });
      notify('success', setup ? '管理员已创建，欢迎使用' : `欢迎回来，${data.admin.username}`);
      onAuthed({ admin: data.admin, configured: data.configured });
    } catch (err) {
      setError(err.message || (setup ? '初始化失败，请稍后重试' : '登录失败，请稍后重试'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page">
      <section className="auth-hero">
        <div className="auth-hero-glow" aria-hidden="true" />
        <div className="auth-hero-top">
          <BrandMark size={40} />
          <div>
            <strong>AgentScope 登录调度台</strong>
            <span>AUTO LOGIN SCHEDULER</span>
          </div>
        </div>

        <div className="auth-hero-copy">
          <span className="eyebrow-pill">
            <span className="pulse-dot" /> Cloudflare Workers · Durable Objects 调度
          </span>
          <h1>
            让每一次登录，
            <br />
            <em>都按计划发生。</em>
          </h1>
          <p>
            集中管理多个 AgentScope Platform 账号，按 Cron 表达式或固定间隔自动执行登录，并完整记录每一次执行结果。
          </p>
          <ul className="auth-features">
            <li>
              <span className="feature-icon">
                <CalendarClock size={19} />
              </span>
              <div>
                <strong>每个账号独立调度</strong>
                <small>支持 Cron 表达式与固定间隔，由 Alarm 精确唤醒</small>
              </div>
            </li>
            <li>
              <span className="feature-icon">
                <ShieldCheck size={19} />
              </span>
              <div>
                <strong>凭据加密存储</strong>
                <small>AES-256-GCM 加密，密码永不回显</small>
              </div>
            </li>
            <li>
              <span className="feature-icon">
                <ScrollText size={19} />
              </span>
              <div>
                <strong>执行全程留痕</strong>
                <small>成功、失败、耗时与下次唤醒时间一目了然</small>
              </div>
            </li>
          </ul>
        </div>

        <div className="auth-hero-foot">
          <span>目标站点</span>
          <a href="https://platform.agentscope.io" target="_blank" rel="noopener noreferrer">
            platform.agentscope.io <ArrowUpRight size={14} />
          </a>
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-card">
          <div className="auth-mobile-brand">
            <BrandMark size={34} />
            <span>AgentScope 登录调度台</span>
          </div>
          <span className="auth-kicker">{setup ? '首次使用 · 初始化' : '管理员登录'}</span>
          <h2>{setup ? '创建管理员账号' : '欢迎回来'}</h2>
          <p className="auth-sub">
            {setup
              ? '系统尚未初始化。请创建唯一的管理员账号，用于保护账号凭据与调度配置。'
              : '登录后即可管理账号、调度计划与执行日志。'}
          </p>

          {!status.configured ? (
            <div className="auth-notice">
              <AlertTriangle size={17} />
              <span>
                尚未配置凭据加密密钥 <code>CREDENTIALS_KEY</code>。可先创建管理员，但在配置密钥前无法保存账号凭据。
              </span>
            </div>
          ) : null}

          {error ? (
            <div className="form-error" role="alert">
              <AlertTriangle size={16} />
              <span>{error}</span>
            </div>
          ) : null}

          <form className="auth-form" onSubmit={submit}>
            <div className="field">
              <label htmlFor="auth-username">管理员用户名</label>
              <div className="input-icon-wrap">
                <UserRound size={17} />
                <input
                  id="auth-username"
                  className="input"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder={setup ? '例如 admin' : '输入管理员用户名'}
                  autoComplete="username"
                  autoFocus
                  disabled={loading}
                  maxLength={32}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="auth-password">{setup ? '管理员密码（至少 10 位）' : '密码'}</label>
              <div className="input-icon-wrap has-trailing">
                <LockKeyhole size={17} />
                <input
                  id="auth-password"
                  className="input"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={setup ? '设置一个强密码' : '输入管理员密码'}
                  autoComplete={setup ? 'new-password' : 'current-password'}
                  disabled={loading}
                  maxLength={200}
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>

            {setup ? (
              <div className="field">
                <label htmlFor="auth-confirm">确认密码</label>
                <div className="input-icon-wrap">
                  <ShieldCheck size={17} />
                  <input
                    id="auth-confirm"
                    className="input"
                    type={showPassword ? 'text' : 'password'}
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    placeholder="再次输入管理员密码"
                    autoComplete="new-password"
                    disabled={loading}
                    maxLength={200}
                  />
                </div>
              </div>
            ) : null}

            <button type="submit" className="btn btn-primary btn-lg auth-submit" disabled={loading}>
              {loading ? <Spinner size={18} /> : null}
              {loading ? (setup ? '正在创建…' : '正在登录…') : setup ? '创建管理员并进入' : '登录调度台'}
              {!loading ? <ArrowRight size={17} /> : null}
            </button>
          </form>

          <div className="auth-foot-note">
            <ShieldCheck size={15} />
            <span>管理员密码使用 PBKDF2-SHA256 加盐哈希存储，会话 Cookie 仅限 HttpOnly 访问。</span>
          </div>
        </div>
        <p className="auth-copyright">AgentScope Auto Login · 部署于 Cloudflare Workers</p>
      </section>
    </div>
  );
}
