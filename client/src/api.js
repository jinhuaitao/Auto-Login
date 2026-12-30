export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function parseResponse(res) {
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      return await res.json();
    } catch {
      return null;
    }
  }
  const text = await res.text();
  return text || null;
}

export async function api(path, options = {}) {
  const { method = 'GET', body, signal, auth = true } = options;
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, 'network_error', '网络连接失败，请检查网络后重试');
  }

  const data = await parseResponse(res);
  if (!res.ok) {
    if (res.status === 401 && auth) {
      window.dispatchEvent(new Event('asl:unauthorized'));
    }
    const info = data && typeof data === 'object' ? data.error : null;
    throw new ApiError(
      res.status,
      info?.code || 'request_failed',
      info?.message || `请求失败（HTTP ${res.status}）`,
      info?.details,
    );
  }
  if (data === null || typeof data !== 'object') {
    throw new ApiError(res.status, 'invalid_response', '服务端返回了无法解析的内容');
  }
  return data;
}

export async function downloadLogsCsv(params = {}) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  });
  const qs = search.toString();
  const res = await fetch(`/api/logs/export${qs ? `?${qs}` : ''}`, {
    credentials: 'same-origin',
  });
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event('asl:unauthorized'));
    let message = `导出失败（HTTP ${res.status}）`;
    try {
      const data = await res.json();
      if (data?.error?.message) message = data.error.message;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, 'export_failed', message);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `login-logs-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
