export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const API_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export function json(data, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...API_SECURITY_HEADERS,
    ...extraHeaders,
  });
  return new Response(JSON.stringify(data), { status, headers });
}

export function errorResponse(err) {
  if (err instanceof HttpError) {
    return json(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      err.status,
    );
  }
  console.error('Unhandled API error:', err?.message || err);
  return json(
    { error: { code: 'internal_error', message: '服务器内部错误，请稍后重试' } },
    500,
  );
}

export async function readJson(request, maxBytes = 512 * 1024) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > maxBytes) {
    throw new HttpError(413, 'payload_too_large', '请求内容过大');
  }
  const text = await request.text();
  if (text.length > maxBytes) {
    throw new HttpError(413, 'payload_too_large', '请求内容过大');
  }
  if (!text.trim()) return {};
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json', '请求内容不是合法的 JSON');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(400, 'invalid_body', '请求体必须是 JSON 对象');
  }
  return data;
}

export function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

export function isSecureRequest(request, url) {
  if (url.protocol === 'https:') return true;
  return request.headers.get('X-Forwarded-Proto') === 'https';
}

export function checkSameOrigin(request, url) {
  const origin = request.headers.get('Origin');
  if (!origin) return; // non-browser clients cannot ride a victim's cookie
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    throw new HttpError(403, 'bad_origin', '请求来源不合法');
  }
  if (parsed.origin !== url.origin) {
    throw new HttpError(403, 'bad_origin', '请求来源不合法');
  }
}

export function sanitizeText(value, maxLength = 300) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}
