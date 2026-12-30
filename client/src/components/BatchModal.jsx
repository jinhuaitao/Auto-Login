import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Info,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../api.js';
import { scheduleFromAccount, schedulePayload } from '../utils.js';
import ScheduleForm from './ScheduleForm.jsx';
import { Modal, Spinner, Switch } from './ui.jsx';

export default function BatchModal({ open, onClose, onImported, notify }) {
  const [text, setText] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [schedule, setSchedule] = useState(scheduleFromAccount(null));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [fileName, setFileName] = useState('');
  const fileRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setText('');
    setEnabled(true);
    setSchedule(scheduleFromAccount(null));
    setSaving(false);
    setError('');
    setResult(null);
    setFileName('');
  }, [open]);

  const close = () => {
    if (saving) return;
    onClose();
  };

  const resetForm = () => {
    setText('');
    setResult(null);
    setError('');
    setFileName('');
  };

  const readFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 512 * 1024) {
      setError('文件过大，请控制在 512 KB 以内（最多 200 个账号）');
      return;
    }
    try {
      const content = await file.text();
      setText(content);
      setFileName(file.name);
      setError('');
    } catch {
      setError('读取文件失败，请确认文件是纯文本格式');
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    if (saving) return;
    setError('');
    if (!text.trim()) {
      setError('请粘贴账号密码列表，或选择一个 TXT / CSV 文件');
      return;
    }
    setSaving(true);
    try {
      const data = await api('/api/accounts/batch', {
        method: 'POST',
        body: { text, enabled, ...schedulePayload(schedule) },
      });
      setResult(data);
      if (data.added > 0) {
        onImported();
        notify('success', `成功导入 ${data.added} 个账号${data.skippedCount ? `，跳过 ${data.skippedCount} 行` : ''}`);
      } else {
        notify('error', '没有新增账号，请查看跳过原因');
      }
    } catch (err) {
      setError(err.message || '批量导入失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  const lines = text.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#')).length;

  return (
    <Modal
      open={open}
      onClose={close}
      title={result ? '导入结果' : '批量添加账号'}
      subtitle={
        result
          ? '以下为本次批量导入的处理结果，重复账号会被自动跳过。'
          : '每行填写一个账号和密码，所有账号先使用同一套调度计划，导入后可单独修改。'
      }
      size="lg"
      footer={
        result ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={resetForm}>
              继续导入
            </button>
            <button type="button" className="btn btn-primary" onClick={onClose}>
              完成
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={close} disabled={saving}>
              取消
            </button>
            <button type="submit" form="batch-form" className="btn btn-primary" disabled={saving}>
              {saving ? <Spinner size={16} /> : <Upload size={16} />}
              {saving ? '正在导入…' : '开始导入'}
            </button>
          </>
        )
      }
    >
      {result ? (
        <div className="batch-result">
          <div className={`result-hero ${result.added > 0 ? 'is-success' : 'is-warning'}`}>
            <div className="result-hero-icon">
              {result.added > 0 ? <CheckCircle2 size={26} /> : <AlertTriangle size={26} />}
            </div>
            <div>
              <h3>{result.added > 0 ? `已导入 ${result.added} 个账号` : '没有新增账号'}</h3>
              <p>
                共识别 {result.total} 行有效输入，跳过 {result.skippedCount} 行
                {result.added > 0 ? '。新账号已按计划加入调度队列。' : '，请根据下方原因调整后重试。'}
              </p>
            </div>
          </div>
          <div className="result-stats">
            <div>
              <span>导入成功</span>
              <strong className="text-success">{result.added}</strong>
            </div>
            <div>
              <span>跳过</span>
              <strong>{result.skippedCount}</strong>
            </div>
            <div>
              <span>识别行数</span>
              <strong>{result.total}</strong>
            </div>
          </div>
          {result.skipped?.length ? (
            <div className="skipped-list">
              <h4>跳过明细</h4>
              <div className="skipped-table-wrap">
                <table className="skipped-table">
                  <thead>
                    <tr>
                      <th>行号</th>
                      <th>账号</th>
                      <th>原因</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.skipped.map((item, index) => (
                      <tr key={`${item.line}-${index}`}>
                        <td className="mono">第 {item.line} 行</td>
                        <td className="mono">{item.account || '—'}</td>
                        <td>{item.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <form id="batch-form" className="form-stack" onSubmit={submit}>
          {error ? (
            <div className="form-error" role="alert">
              <AlertTriangle size={16} />
              <span>{error}</span>
            </div>
          ) : null}

          <div className="field">
            <div className="label-row">
              <label htmlFor="batch-text">账号密码列表</label>
              <button
                type="button"
                className="text-btn"
                onClick={() => fileRef.current?.click()}
                disabled={saving}
              >
                <FileText size={14} /> 从 TXT / CSV 文件读取
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".txt,.csv,text/plain,text/csv"
                hidden
                onChange={readFile}
              />
            </div>
            <textarea
              id="batch-text"
              className="input textarea mono"
              rows={8}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                if (fileName) setFileName('');
              }}
              placeholder={
                'user1@example.com----密码123\nuser2@example.com----密码456\n# 以 # 开头的行会被忽略'
              }
              disabled={saving}
              spellCheck={false}
            />
            <div className="textarea-meta">
              <span>
                推荐格式：<code>账号----密码</code>，也支持 Tab 或英文逗号分隔；每行一个，最多 200 行。
              </span>
              <strong>{lines} 行</strong>
            </div>
            {fileName ? (
              <div className="file-chip">
                <FileText size={14} /> {fileName}
                <button type="button" onClick={() => { setFileName(''); setText(''); }} aria-label="移除文件">
                  <X size={13} />
                </button>
              </div>
            ) : null}
            <p className="field-hint">
              <Info size={14} />
              密码中若包含英文逗号，请使用 <code>----</code> 或 Tab 作为分隔符；首尾空白会被自动去除。
            </p>
          </div>

          <div className="enabled-row">
            <div>
              <strong>导入后立即启用</strong>
              <small>关闭后账号会以停用状态导入，不会参与定时调度。</small>
            </div>
            <Switch checked={enabled} onChange={setEnabled} disabled={saving} label="导入后立即启用" />
          </div>

          <div className="divider" />

          <ScheduleForm value={schedule} onChange={setSchedule} disabled={saving} />
        </form>
      )}
    </Modal>
  );
}
