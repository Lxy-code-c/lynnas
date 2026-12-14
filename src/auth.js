import { HttpError } from './http.js';
import { createToken, sha256 } from './security.js';
import { publicUser } from './db.js';

export const SESSION_COOKIE = 'lynnas_sid';

export function currentUser(req, { db }) {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return null;
  // 库里只存 token 的 sha256，即使数据库泄露也拿不到可用的会话 token
  const row = db
    .prepare(
      `SELECT s.expires_at, u.id, u.email, u.name, u.role, u.created_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(sha256(token));
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(sha256(token));
    return null;
  }
  return publicUser(row);
}

export function requireUser(req, ctx) {
  const user = currentUser(req, ctx);
  if (!user) throw new HttpError(401, 'UNAUTHORIZED', '登录状态已失效，请重新登录');
  return user;
}

export function requireAdmin(req, ctx) {
  const user = requireUser(req, ctx);
  if (user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', '仅管理员可执行此操作');
  return user;
}

/** 清掉过期会话，避免 sessions 表越积越多。 */
export function sweepSessions(db) {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
}

export function issueSession(req, res, ctx, userId) {
  const token = createToken();
  const days = ctx.sessionDays || 7;
  const expires = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  ctx.db
    .prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(sha256(token), userId, expires.toISOString(), new Date().toISOString());
  const secure = (req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure}`
  );
  return token;
}

export function clearSession(req, res, ctx) {
  const token = req.cookies[SESSION_COOKIE];
  if (token) ctx.db.prepare('DELETE FROM sessions WHERE token = ?').run(sha256(token));
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export { publicUser };