import {
  hashPassword,
  randomToken,
  sha256Hex,
  verifyPassword,
} from './crypto.js';
import {
  HttpError,
  getClientIp,
  isSecureRequest,
  parseCookies,
} from './http.js';

export const SESSION_COOKIE = 'asl_session';
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

export function validateAdminUsername(value) {
  const username = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) {
    throw new HttpError(400, 'invalid_username', '管理员用户名需为 2–32 位字母、数字、点、下划线或短横线');
  }
  return username;
}

export function validateAdminPassword(value) {
  const password = typeof value === 'string' ? value : '';
  if (password.length < 10) {
    throw new HttpError(400, 'weak_password', '管理员密码至少需要 10 位字符');
  }
  if (password.length > 200) {
    throw new HttpError(400, 'invalid_password', '管理员密码不能超过 200 位字符');
  }
  return password;
}

function sessionCookie(token, maxAge, secure) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(secure) {
  return sessionCookie('', 0, secure);
}

export async function getAdmin(env) {
  return env.DB.prepare('SELECT * FROM admins WHERE id = 1').first();
}

export async function createSession(env, adminId, request, url, now = Date.now()) {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = now + SESSION_TTL_SECONDS * 1000;
  const userAgent = (request.headers.get('User-Agent') || '').slice(0, 200);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    env.DB.prepare(
      'INSERT INTO sessions (token_hash, admin_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
    ).bind(tokenHash, adminId, now, expiresAt, userAgent),
  ]);
  return {
    token,
    expiresAt,
    cookie: sessionCookie(token, SESSION_TTL_SECONDS, isSecureRequest(request, url)),
  };
}

export async function getAuth(request, env, now = Date.now()) {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const token = cookies[SESSION_COOKIE];
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT s.token_hash, s.expires_at, a.id AS admin_id, a.username
       FROM sessions s JOIN admins a ON a.id = s.admin_id
      WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(tokenHash, now)
    .first();
  if (!row) {
    // Opportunistically clean up an expired session token.
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ? AND expires_at <= ?')
      .bind(tokenHash, now)
      .run()
      .catch(() => {});
    return null;
  }
  return {
    admin: { id: row.admin_id, username: row.username },
    tokenHash,
    expiresAt: row.expires_at,
  };
}

export async function destroySession(request, env) {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const token = cookies[SESSION_COOKIE];
  if (token && /^[a-f0-9]{64}$/.test(token)) {
    const tokenHash = await sha256Hex(token);
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  }
}

function rateKey(request, username) {
  return sha256Hex(`${getClientIp(request)}|${String(username || '').trim().toLowerCase()}`);
}

export async function checkLoginRateLimit(env, request, username, now = Date.now()) {
  const key = await rateKey(request, username);
  const row = await env.DB.prepare('SELECT * FROM auth_attempts WHERE key = ?').bind(key).first();
  if (row?.locked_until && row.locked_until > now) {
    return { locked: true, retryAfter: Math.ceil((row.locked_until - now) / 1000) };
  }
  return { locked: false, retryAfter: 0 };
}

export async function recordLoginFailure(env, request, username, now = Date.now()) {
  const key = await rateKey(request, username);
  const row = await env.DB.prepare('SELECT * FROM auth_attempts WHERE key = ?').bind(key).first();
  if (!row || now - row.first_at > RATE_WINDOW_MS) {
    await env.DB.prepare(
      'INSERT INTO auth_attempts (key, failures, first_at, locked_until) VALUES (?, 1, ?, NULL) ON CONFLICT(key) DO UPDATE SET failures = 1, first_at = excluded.first_at, locked_until = NULL',
    )
      .bind(key, now)
      .run();
    return;
  }
  const failures = row.failures + 1;
  const lockedUntil = failures >= MAX_FAILURES ? now + LOCK_MS : null;
  await env.DB.prepare(
    'UPDATE auth_attempts SET failures = ?, locked_until = ? WHERE key = ?',
  )
    .bind(failures, lockedUntil, key)
    .run();
}

export async function clearLoginFailures(env, request, username) {
  const key = await rateKey(request, username);
  await env.DB.prepare('DELETE FROM auth_attempts WHERE key = ?').bind(key).run();
}

export async function setupAdmin(env, input, request, url, now = Date.now()) {
  const username = validateAdminUsername(input.username);
  const password = validateAdminPassword(input.password);
  const existing = await getAdmin(env);
  if (existing) throw new HttpError(409, 'already_initialized', '管理员已初始化，请直接登录');
  const { salt, hash } = await hashPassword(password);
  const result = await env.DB.prepare(
    'INSERT OR IGNORE INTO admins (id, username, password_hash, salt, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)',
  )
    .bind(username, hash, salt, now, now)
    .run();
  if (!result.meta?.changes) {
    throw new HttpError(409, 'already_initialized', '管理员已初始化，请直接登录');
  }
  const session = await createSession(env, 1, request, url, now);
  return { admin: { id: 1, username }, ...session };
}

export async function loginAdmin(env, input, request, url, now = Date.now()) {
  const username = typeof input.username === 'string' ? input.username.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (!username || !password) {
    throw new HttpError(400, 'missing_credentials', '请输入管理员用户名和密码');
  }
  const admin = await getAdmin(env);
  if (!admin) throw new HttpError(409, 'not_initialized', '系统尚未初始化，请先创建管理员');

  const limit = await checkLoginRateLimit(env, request, username, now);
  if (limit.locked) {
    throw new HttpError(
      429,
      'too_many_attempts',
      `登录失败次数过多，请在 ${Math.ceil(limit.retryAfter / 60)} 分钟后重试`,
      { retryAfter: limit.retryAfter },
    );
  }

  const usernameOk = admin.username.toLowerCase() === username.toLowerCase();
  const passwordOk = await verifyPassword(password, admin.salt, admin.password_hash);
  if (!usernameOk || !passwordOk) {
    await recordLoginFailure(env, request, username, now);
    throw new HttpError(401, 'invalid_credentials', '管理员用户名或密码错误');
  }
  await clearLoginFailures(env, request, username);
  const session = await createSession(env, admin.id, request, url, now);
  return { admin: { id: admin.id, username: admin.username }, ...session };
}

export async function changeAdminPassword(env, auth, input, now = Date.now()) {
  const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : '';
  const newPassword = validateAdminPassword(input.newPassword);
  const admin = await getAdmin(env);
  if (!admin) throw new HttpError(409, 'not_initialized', '管理员不存在');
  const ok = await verifyPassword(currentPassword, admin.salt, admin.password_hash);
  if (!ok) throw new HttpError(401, 'invalid_current_password', '当前密码不正确');
  const { salt, hash } = await hashPassword(newPassword);
  await env.DB.batch([
    env.DB.prepare('UPDATE admins SET password_hash = ?, salt = ?, updated_at = ? WHERE id = 1').bind(
      hash,
      salt,
      now,
    ),
    env.DB.prepare('DELETE FROM sessions WHERE admin_id = 1 AND token_hash != ?').bind(auth.tokenHash),
  ]);
}
