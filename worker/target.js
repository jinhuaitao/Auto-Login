import { sanitizeText } from './http.js';

export const DEFAULT_TARGET_BASE_URL = 'https://platform.agentscope.io';
const LOGIN_TIMEOUT_MS = 15_000;
const USERINFO_TIMEOUT_MS = 10_000;
const CREDITS_TIMEOUT_MS = 10_000;
// Use the same browser-style headers as the official web client. Some WAF /
// risk-control rules reject non-browser User-Agents with a generic 401.
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

export function resolveTargetBaseUrl(env) {
  const raw = String(env?.TARGET_BASE_URL || DEFAULT_TARGET_BASE_URL).trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('TARGET_BASE_URL 不是合法 URL');
  }
  if (url.protocol !== 'https:') throw new Error('TARGET_BASE_URL 必须使用 HTTPS');
  if (url.username || url.password) throw new Error('TARGET_BASE_URL 不能包含账号信息');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

function timeoutSignal(ms) {
  return typeof AbortSignal?.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
}

function isTimeout(err) {
  return err?.name === 'TimeoutError' || err?.name === 'AbortError';
}

function parseJsonSafe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function unwrapData(body) {
  if (!body || typeof body !== 'object') return null;
  const first = body.data ?? body;
  if (first && typeof first === 'object' && first.data && typeof first.data === 'object') {
    return first.data;
  }
  return first;
}

function extractLoginPayload(body) {
  const data = unwrapData(body);
  if (!data || typeof data !== 'object') return null;
  const accessToken = data.accessToken ?? data.access_token ?? data.token;
  if (typeof accessToken !== 'string' || !accessToken) return null;
  const expiresRaw = data.expiresIn ?? data.expires_in;
  const expiresIn = Number.isFinite(Number(expiresRaw)) ? Number(expiresRaw) : null;
  return { accessToken, expiresIn, user: data.user ?? null };
}

function extractTargetUser(body) {
  const data = unwrapData(body);
  if (!data || typeof data !== 'object') return '';
  const user = data.user && typeof data.user === 'object' ? data.user : data;
  const candidate =
    user.nickname || user.displayName || user.username || user.name || user.email || user.id;
  return candidate ? sanitizeText(String(candidate), 80) : '';
}

function extractErrorMessage(body) {
  if (!body || typeof body !== 'object') return '';
  const err = body.error;
  if (typeof err === 'string') return sanitizeText(err, 160);
  if (err && typeof err === 'object' && err.message) return sanitizeText(String(err.message), 160);
  if (body.message) return sanitizeText(String(body.message), 160);
  return '';
}

function extractErrorInfo(body) {
  const err = body && typeof body === 'object' ? body.error : null;
  const code =
    err && typeof err === 'object' && err.code ? sanitizeText(String(err.code), 80) : '';
  const requestId =
    body && typeof body === 'object' && body.request_id
      ? sanitizeText(String(body.request_id), 80)
      : '';
  return { code, requestId };
}

function errorTrace(info) {
  const parts = [];
  if (info.code) parts.push(info.code);
  if (info.requestId) parts.push(`request_id ${info.requestId}`);
  return parts.length ? `（${parts.join(' · ')}）` : '';
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return '';
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function baseHeaders(baseUrl) {
  return {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Origin: baseUrl,
    Referer: `${baseUrl}/login`,
    'User-Agent': BROWSER_USER_AGENT,
  };
}

/**
 * Perform a real login against AgentScope Platform and verify the issued session.
 * Never returns or logs token values.
 */
export async function performLogin({ env, account, password, fetchImpl = fetch }) {
  let baseUrl;
  try {
    baseUrl = resolveTargetBaseUrl(env);
  } catch (err) {
    return {
      ok: false,
      errorCode: 'CONFIG_ERROR',
      message: `目标站点配置错误：${sanitizeText(String(err?.message || err), 160)}`,
      httpStatus: null,
      targetUser: '',
    };
  }

  let loginRes;
  let loginText;
  try {
    loginRes = await fetchImpl(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { ...baseHeaders(baseUrl), 'Content-Type': 'application/json' },
      body: JSON.stringify({ account, password }),
      redirect: 'manual',
      signal: timeoutSignal(LOGIN_TIMEOUT_MS),
    });
    loginText = await loginRes.text();
  } catch (err) {
    return {
      ok: false,
      errorCode: isTimeout(err) ? 'TIMEOUT' : 'NETWORK_ERROR',
      message: isTimeout(err)
        ? '请求目标站点超时（15 秒），请稍后重试'
        : '无法连接目标站点，请检查网络后重试',
      httpStatus: null,
      targetUser: '',
    };
  }

  const loginBody = parseJsonSafe(loginText);
  const status = loginRes.status;

  if (!loginRes.ok) {
    const detail = extractErrorMessage(loginBody);
    const trace = errorTrace(extractErrorInfo(loginBody));
    let errorCode = 'LOGIN_FAILED';
    let message = `登录失败（HTTP ${status}）${detail ? `：${detail}` : ''}${trace}`;
    if (status === 401) {
      errorCode = 'INVALID_CREDENTIALS';
      message = `账号或密码错误，目标站点拒绝了本次登录${trace}`;
    } else if (status === 403) {
      errorCode = 'FORBIDDEN';
      message = `账号被禁止登录或需要额外验证${detail ? `：${detail}` : ''}${trace}`;
    } else if (status === 429) {
      errorCode = 'RATE_LIMITED';
      message = `目标站点限流（HTTP 429），请降低登录频率后重试${trace}`;
    } else if (status >= 500) {
      errorCode = 'TARGET_ERROR';
      message = `目标站点服务异常（HTTP ${status}），请稍后重试${trace}`;
    } else if (status >= 300 && status < 400) {
      errorCode = 'UNEXPECTED_REDIRECT';
      message = `目标站点返回了意外重定向（HTTP ${status}）${trace}`;
    }
    return { ok: false, errorCode, message, httpStatus: status, targetUser: '' };
  }

  const payload = extractLoginPayload(loginBody);
  if (!payload) {
    return {
      ok: false,
      errorCode: 'UNEXPECTED_RESPONSE',
      message: `目标站点返回了无法识别的登录响应（未包含会话令牌）${errorTrace(extractErrorInfo(loginBody))}`,
      httpStatus: status,
      targetUser: '',
    };
  }

  // Verify the issued access token by reading the current user profile.
  const warnings = [];
  let targetUser = payload.user ? extractTargetUser({ data: payload.user }) : '';
  const authHeaders = {
    ...baseHeaders(baseUrl),
    Authorization: `Bearer ${payload.accessToken}`,
  };
  try {
    const infoRes = await fetchImpl(`${baseUrl}/api/v1/auth/userinfo`, {
      method: 'GET',
      headers: authHeaders,
      redirect: 'manual',
      signal: timeoutSignal(USERINFO_TIMEOUT_MS),
    });
    const infoText = await infoRes.text();
    if (infoRes.status === 401 || infoRes.status === 403) {
      return {
        ok: false,
        errorCode: 'SESSION_INVALID',
        message: '登录接口返回了令牌，但会话校验未通过，请检查账号状态',
        httpStatus: infoRes.status,
        targetUser: '',
      };
    }
    if (infoRes.ok) {
      const infoBody = parseJsonSafe(infoText);
      const name = extractTargetUser(infoBody);
      if (name) targetUser = name;
    } else {
      warnings.push(`会话校验返回 HTTP ${infoRes.status}`);
    }
  } catch (err) {
    warnings.push(isTimeout(err) ? '会话校验超时' : '会话校验暂时不可用');
  }

  // Read the redeemable contribution value (and Credits balance) with the
  // same session token. A failure here does not turn a successful login into
  // a failed one, but it is surfaced in the message.
  let redeemableScore = null;
  let balanceCredits = null;
  try {
    const creditsRes = await fetchImpl(`${baseUrl}/api/v1/users/me/credits`, {
      method: 'GET',
      headers: authHeaders,
      redirect: 'manual',
      signal: timeoutSignal(CREDITS_TIMEOUT_MS),
    });
    const creditsText = await creditsRes.text();
    if (creditsRes.ok) {
      const creditsBody = parseJsonSafe(creditsText);
      const credits = unwrapData(creditsBody);
      if (credits && typeof credits === 'object') {
        const redeemable = Number(credits.redeemable_score);
        const balance = Number(credits.balance_credits);
        if (Number.isFinite(redeemable)) redeemableScore = redeemable;
        if (Number.isFinite(balance)) balanceCredits = balance;
      }
      if (redeemableScore === null) warnings.push('贡献值数据解析失败');
    } else {
      warnings.push(`贡献值接口返回 HTTP ${creditsRes.status}`);
    }
  } catch (err) {
    warnings.push(isTimeout(err) ? '贡献值获取超时' : '贡献值暂时无法获取');
  }

  const scoreHint =
    redeemableScore !== null
      ? ` · 可兑换贡献值 ${formatNumber(redeemableScore)}${
          balanceCredits !== null ? `（可用 Credits ${formatNumber(balanceCredits)}）` : ''
        }`
      : '';
  const warning = warnings.length ? `（${warnings.join('；')}）` : '';
  const expiresHint = payload.expiresIn
    ? `，令牌有效期约 ${Math.max(1, Math.round(payload.expiresIn / 60))} 分钟`
    : '';
  return {
    ok: true,
    errorCode: null,
    message: `登录成功${targetUser ? ` · ${targetUser}` : ''}${scoreHint}${expiresHint}${warning}`,
    httpStatus: status,
    targetUser,
    redeemableScore,
    balanceCredits,
    tokenExpiresIn: payload.expiresIn,
  };
}
