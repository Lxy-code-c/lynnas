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
      `SELECT s.expires_at, s.last_seen, u.id, u.email, u.name, u.role, u.created_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(sha256(token));
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(sha256(token));
    return null;
  }
  // 活跃时间 5 分钟更新一次即可，别每个请求都写库
  if (!row.last_seen || Date.now() - new Date(row.last_seen).getTime() > 5 * 60 * 1000) {
    try {
      db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(new Date().toISOString(), sha256(token));
    } catch {
      /* 统计信息，失败不影响请求 */
    }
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
  const ip = req.socket?.remoteAddress || '';
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);
  // 同一浏览器重复登录只保留最新会话，免得设备列表越滚越长
  ctx.db.prepare('DELETE FROM sessions WHERE user_id = ? AND ip = ? AND ua = ?').run(userId, ip, ua);
  ctx.db
    .prepare(
      'INSERT INTO sessions (token, user_id, expires_at, created_at, ip, ua, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      sha256(token),
      userId,
      expires.toISOString(),
      new Date().toISOString(),
      ip,
      ua,
      new Date().toISOString()
    );
  const secure = (req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure}`
  );
  return token;
}

/** 当前请求使用的会话哈希，用来在设备列表里标出「本机」。 */
export function sessionHash(req) {
  const token = req.cookies[SESSION_COOKIE];
  return token ? sha256(token) : '';
}

const deviceName = (ua = '') => {
  const text = String(ua);
  if (/MicroMessenger/i.test(text)) return /iPhone|iPad|iPod/i.test(text) ? '微信 · iPhone' : '微信内置浏览器';
  if (/iPhone|iPad|iPod/i.test(text)) return 'iPhone / iPad';
  if (/Android/i.test(text)) return 'Android 设备';
  if (/Edg\//i.test(text)) return 'Edge 浏览器';
  if (/Chrome\//i.test(text)) return 'Chrome 浏览器';
  if (/Safari\//i.test(text)) return 'Safari 浏览器';
  if (/Firefox\//i.test(text)) return 'Firefox 浏览器';
  if (/curl|Wget|python|node/i.test(text)) return '命令行客户端';
  return text ? '未知浏览器' : '未知设备';
};

export function listSessions(db, userId, currentHash) {
  const rows = db
    .prepare('SELECT rowid AS id, token, ip, ua, created_at, last_seen, expires_at FROM sessions WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId);
  return rows.map((row) => ({
    id: row.id,
    current: row.token === currentHash,
    device: deviceName(row.ua),
    ip: row.ip || '',
    ua: row.ua || '',
    createdAt: row.created_at,
    lastSeen: row.last_seen || row.created_at,
    expiresAt: row.expires_at,
  }));
}

export function revokeSession(db, userId, id, currentHash) {
  const row = db.prepare('SELECT token FROM sessions WHERE rowid = ? AND user_id = ?').get(Number(id), userId);
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这个登录设备已经不存在');
  if (row.token === currentHash) throw new HttpError(400, 'CURRENT_SESSION', '不能踢掉当前正在使用的设备');
  db.prepare('DELETE FROM sessions WHERE rowid = ? AND user_id = ?').run(Number(id), userId);
}

export function revokeOtherSessions(db, userId, currentHash) {
  const result = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, currentHash);
  return Number(result.changes);
}

export function clearSession(req, res, ctx) {
  const token = req.cookies[SESSION_COOKIE];
  if (token) ctx.db.prepare('DELETE FROM sessions WHERE token = ?').run(sha256(token));
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export { publicUser };