import { useEffect, useState } from 'react';
import { AlertTriangle, Eye, EyeOff, KeyRound, UserRound } from 'lucide-react';
import { api } from '../api.js';
import { scheduleFromAccount, schedulePayload } from '../utils.js';
import ScheduleForm from './ScheduleForm.jsx';
import { Modal, Spinner, Switch } from './ui.jsx';

export default function AccountModal({ open, mode, account, onClose, onSaved, notify }) {
  const isEdit = mode === 'edit';
  const [form, setForm] = useState({
    account: '',
    password: '',
    enabled: true,
    schedule: scheduleFromAccount(null),
  });
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setForm({
      account: account?.account || '',
      password: '',
      enabled: account ? account.enabled : true,
      schedule: scheduleFromAccount(account),
    });
    setShowPassword(false);
    setError('');
    setSaving(false);
  }, [open, account]);

  const close = () => {
    if (saving) return;
    onClose();
  };

  const submit = async (event) => {
    event.preventDefault();
    if (saving) return;
    setError('');
    const accountName = form.account.trim();
    if (accountName.length < 2) {
      setError('请输入至少 2 个字符的账号');
      return;
    }
    if (!isEdit && !form.password) {
      setError('请输入账号密码');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        account: accountName,
        enabled: form.enabled,
        ...schedulePayload(form.schedule),
      };
      if (form.password) payload.password = form.password;
      const data = await api(
        isEdit ? `/api/accounts/${account.id}` : '/api/accounts',
        { method: isEdit ? 'PATCH' : 'POST', body: payload },
      );
      notify('success', isEdit ? '账号信息已更新' : `账号 ${data.account.account} 已添加`);
      onSaved(data.account, mode);
      onClose();
    } catch (err) {
      setError(err.message || '保存失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={isEdit ? '编辑账号' : '添加账号'}
      subtitle={
        isEdit
          ? '修改登录凭据或执行计划，留空密码则保持原密码不变。'
          : '添加后调度器会按设定的计划自动执行登录。'
      }
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close} disabled={saving}>
            取消
          </button>
          <button type="submit" form="account-form" className="btn btn-primary" disabled={saving}>
            {saving ? <Spinner size={16} /> : null}
            {saving ? '保存中…' : isEdit ? '保存修改' : '添加账号'}
          </button>
        </>
      }
    >
      <form id="account-form" className="form-stack" onSubmit={submit}>
        {error ? (
          <div className="form-error" role="alert">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="form-grid">
          <div className="field">
            <label htmlFor="account-name">
              <UserRound size={14} /> 账号（用户名 / 邮箱 / 手机号）
            </label>
            <input
              id="account-name"
              className="input"
              value={form.account}
              onChange={(event) => setForm({ ...form, account: event.target.value })}
              placeholder="例如 user@example.com"
              autoComplete="off"
              autoFocus
              disabled={saving}
              maxLength={128}
            />
          </div>
          <div className="field">
            <label htmlFor="account-password">
              <KeyRound size={14} /> 登录密码
            </label>
            <div className="password-wrap">
              <input
                id="account-password"
                className="input"
                type={showPassword ? 'text' : 'password'}
                value={form.password}
                onChange={(event) => setForm({ ...form, password: event.target.value })}
                placeholder={isEdit ? '留空则不修改密码' : '输入 AgentScope Platform 登录密码'}
                autoComplete="new-password"
                disabled={saving}
                maxLength={512}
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
        </div>

        <div className="enabled-row">
          <div>
            <strong>启用自动登录</strong>
            <small>停用后不再参与定时调度，但仍可手动执行测试登录。</small>
          </div>
          <Switch
            checked={form.enabled}
            onChange={(next) => setForm({ ...form, enabled: next })}
            disabled={saving}
            label="启用自动登录"
          />
        </div>

        <div className="divider" />

        <ScheduleForm
          value={form.schedule}
          onChange={(schedule) => setForm({ ...form, schedule })}
          disabled={saving}
        />

        <p className="secure-note">
          密码使用 AES-256-GCM 加密后存入 Cloudflare D1，管理界面和接口均不会回显明文密码。
        </p>
      </form>
    </Modal>
  );
}
