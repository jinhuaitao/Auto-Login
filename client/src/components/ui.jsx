import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Info,
  Loader2,
  Play,
  X,
  XCircle,
} from 'lucide-react';
import { accountColor, initialsOf } from '../utils.js';

export function BrandMark({ size = 36 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="brand-mark">
      <defs>
        <linearGradient id="brand-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3B82F6" />
          <stop offset="1" stopColor="#22D3EE" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="17" fill="#0F1B33" />
      <circle cx="32" cy="32" r="12.5" fill="none" stroke="url(#brand-g)" strokeWidth="4" />
      <ellipse
        cx="32"
        cy="32"
        rx="25"
        ry="9.5"
        fill="none"
        stroke="#A3E635"
        strokeWidth="3"
        transform="rotate(-28 32 32)"
      />
      <circle cx="50" cy="21" r="4.5" fill="#A3E635" />
    </svg>
  );
}

export function Spinner({ size = 18, className = '' }) {
  return <Loader2 size={size} className={`spin ${className}`} aria-hidden="true" />;
}

export function Modal({ open, onClose, title, subtitle, children, footer, size = 'md' }) {
  useEffect(() => {
    if (!open) return undefined;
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
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <div className={`modal modal-${size}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭弹窗">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({ state, onResolve }) {
  if (!state) return null;
  const { title, message, confirmLabel = '确认', cancelLabel = '取消', tone = 'primary', icon } = state;
  return (
    <Modal
      open
      onClose={() => onResolve(false)}
      title={title}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => onResolve(false)}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`}
            onClick={() => onResolve(true)}
            autoFocus
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className={`confirm-body tone-${tone}`}>
        <div className="confirm-icon">
          {icon || (tone === 'danger' ? <AlertTriangle size={22} /> : <Info size={22} />)}
        </div>
        <p>{message}</p>
      </div>
    </Modal>
  );
}

export function Toast({ toast, onClose }) {
  if (!toast) return null;
  const Icon = toast.type === 'success' ? CheckCircle2 : toast.type === 'error' ? XCircle : Info;
  return (
    <div className={`toast toast-${toast.type || 'info'}`} role="status" aria-live="polite">
      <Icon size={19} className="toast-icon" />
      <span className="toast-text">{toast.message}</span>
      <button type="button" className="toast-close" onClick={onClose} aria-label="关闭提示">
        <X size={15} />
      </button>
    </div>
  );
}

export function StatusBadge({ status, size = 'md' }) {
  if (status === 'success') {
    return (
      <span className={`badge badge-success badge-${size}`}>
        <CheckCircle2 size={13} /> 成功
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className={`badge badge-danger badge-${size}`}>
        <XCircle size={13} /> 失败
      </span>
    );
  }
  return (
    <span className={`badge badge-neutral badge-${size}`}>
      <Clock3 size={13} /> 未执行
    </span>
  );
}

export function TriggerBadge({ type }) {
  if (type === 'manual') {
    return (
      <span className="badge badge-violet">
        <Play size={12} /> 手动执行
      </span>
    );
  }
  return (
    <span className="badge badge-blue">
      <CalendarClock size={12} /> 定时任务
    </span>
  );
}

export function AccountAvatar({ account, size = 36 }) {
  return (
    <span
      className="account-avatar"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.4),
        background: `linear-gradient(140deg, ${accountColor(account)}, ${accountColor(`${account}-b`)})`,
      }}
      aria-hidden="true"
    >
      {initialsOf(account)}
    </span>
  );
}

export function Switch({ checked, onChange, disabled, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label || (checked ? '停用账号' : '启用账号')}
      className={`switch ${checked ? 'is-on' : ''}`}
      onClick={() => onChange?.(!checked)}
      disabled={disabled}
    >
      <span className="switch-thumb" />
    </button>
  );
}

export function EmptyState({ icon, title, description, children, tone = 'default' }) {
  return (
    <div className={`empty-state tone-${tone}`}>
      {icon ? <div className="empty-icon">{icon}</div> : null}
      <h3>{title}</h3>
      {description ? <p>{description}</p> : null}
      {children ? <div className="empty-actions">{children}</div> : null}
    </div>
  );
}

export function ErrorState({ message, onRetry }) {
  return (
    <div className="error-state" role="alert">
      <div className="error-icon">
        <AlertTriangle size={22} />
      </div>
      <div>
        <h3>数据加载失败</h3>
        <p>{message || '请稍后重试'}</p>
      </div>
      {onRetry ? (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          重新加载
        </button>
      ) : null}
    </div>
  );
}
