import { useEffect, useState } from 'react';
import { AlertTriangle, Eye, EyeOff, KeyRound } from 'lucide-react';
import { api } from '../api.js';
import { Modal, Spinner } from './ui.jsx';

export default function PasswordModal({ open, onClose, notify }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShow(false);
    setSaving(false);
    setError('');
  }, [open]);

  const close = () => {
    if (saving) return;
    onClose();
  };

  const submit = async (event) => {
    event.preventDefault();
    if (saving) return;
    setError('');
    if (!currentPassword) {
      setError('请输入当前密码');
      return;
    }
    if (newPassword.length < 10) {
      setError('新密码至少需要 10 位字符');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    setSaving(true);
    try {
      await api('/api/auth/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      notify('success', '管理员密码已更新，其他设备上的会话已失效');
      onClose();
    } catch (err) {
      setError(err.message || '修改密码失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="修改管理员密码"
      subtitle="修改成功后，其他设备上的登录会话将自动失效。"
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close} disabled={saving}>
            取消
          </button>
          <button type="submit" form="password-form" className="btn btn-primary" disabled={saving}>
            {saving ? <Spinner size={16} /> : <KeyRound size={16} />}
            {saving ? '保存中…' : '更新密码'}
          </button>
        </>
      }
    >
      <form id="password-form" className="form-stack" onSubmit={submit}>
        {error ? (
          <div className="form-error" role="alert">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="pwd-current">当前密码</label>
          <input
            id="pwd-current"
            className="input"
            type={show ? 'text' : 'password'}
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            autoComplete="current-password"
            autoFocus
            disabled={saving}
          />
        </div>
        <div className="field">
          <label htmlFor="pwd-new">新密码（至少 10 位）</label>
          <input
            id="pwd-new"
            className="input"
            type={show ? 'text' : 'password'}
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
            disabled={saving}
          />
        </div>
        <div className="field">
          <label htmlFor="pwd-confirm">确认新密码</label>
          <input
            id="pwd-confirm"
            className="input"
            type={show ? 'text' : 'password'}
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            autoComplete="new-password"
            disabled={saving}
          />
        </div>
        <label className="check-row">
          <input type="checkbox" checked={show} onChange={(event) => setShow(event.target.checked)} />
          <span>{show ? <EyeOff size={14} /> : <Eye size={14} />} 显示密码</span>
        </label>
      </form>
    </Modal>
  );
}
