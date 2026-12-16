import { HttpError, readJson, sendJson } from '../http.js';
import {
  clearSession,
  currentUser,
  issueSession,
  listSessions,
  requireUser,
  revokeOtherSessions,
  revokeSession,
  sessionHash,
  sweepSessions,
} from '../auth.js';
import { logAudit } from '../audit.js';
import { hashPassword, rateLimit, verifyPassword } from '../security.js';
import { email as emailRule, password as passwordRule, text } from '../validate.js';
import { publicUser } from '../db.js';

// 固定假哈希：登录时账号不存在也走一次 scrypt，拉平响应时间
const DUMMY_HASH = hashPassword('lynnas-dummy-password');

export function registerAuthRoutes(router) {
  router.post('/api/auth/login', async (req, res, ctx) => {
    const body = await readJson(req);
    const email = emailRule(body.email);
    const password = String(body.password || '');
    const ip = req.socket.remoteAddress || 'unknown';
    // 第一道：同一 IP 整体限流，防止换邮箱刷接口；第二道：同一 IP + 邮箱
    const ipLimit = rateLimit(`login-ip:${ip}`, { limit: 40, windowMs: 10 * 60 * 1000 });
    if (!ipLimit.allowed) {
      throw new HttpError(429, 'TOO_MANY_ATTEMPTS', `尝试太频繁，请 ${ipLimit.retryAfter} 秒后再试`);
    }
    const key = `login:${ip}:${email}`;
    const limit = rateLimit(key, { limit: 8, windowMs: 10 * 60 * 1000 });
    if (!limit.allowed) {
      throw new HttpError(429, 'TOO_MANY_ATTEMPTS', `尝试太频繁，请 ${limit.retryAfter} 秒后再试`);
    }
    const row = ctx.db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    // 账号不存在也跑一次 scrypt，避免用响应时间探测邮箱是否注册
    if (!row) {
      verifyPassword(password, DUMMY_HASH);
      logAudit(ctx.db, req, { email }, 'login.fail', '', '账号不存在');
      throw new HttpError(401, 'BAD_CREDENTIALS', '账号或密码不正确');
    }
    if (!verifyPassword(password, row.password_hash)) {
      logAudit(ctx.db, req, { id: row.id, email }, 'login.fail', '', '密码错误');
      throw new HttpError(401, 'BAD_CREDENTIALS', '账号或密码不正确');
    }
    sweepSessions(ctx.db);
    issueSession(req, res, ctx, row.id);
    logAudit(ctx.db, req, publicUser(row), 'login.ok', '', '');
    sendJson(res, 200, { user: publicUser(row) });
  });

  router.post('/api/auth/logout', async (req, res, ctx) => {
    const user = currentUser(req, ctx);
    if (user) logAudit(ctx.db, req, user, 'logout', '', '');
    clearSession(req, res, ctx);
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/sessions', async (req, res, ctx) => {
    const user = requireUser(req, ctx);
    const items = listSessions(ctx.db, user.id, sessionHash(req));
    sendJson(res, 200, { items, count: items.length });
  });

  router.delete('/api/sessions', async (req, res, ctx) => {
    const user = requireUser(req, ctx);
    if (req.query.get('others') === '1') {
      const removed = revokeOtherSessions(ctx.db, user.id, sessionHash(req));
      logAudit(ctx.db, req, user, 'session.revoke_others', '', `${removed} 台设备`);
      return sendJson(res, 200, { ok: true, removed });
    }
    const id = req.query.get('id') || '';
    if (!id) throw new HttpError(422, 'BAD_ID', '缺少会话编号');
    revokeSession(ctx.db, user.id, id, sessionHash(req));
    logAudit(ctx.db, req, user, 'session.revoke', id, '');
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/auth/me', async (req, res, ctx) => {
    const user = currentUser(req, ctx);
    // 设备信息只给已登录用户，未登录不泄露设备名
    sendJson(res, 200, { user, device: user ? ctx.settings?.() || null : null });
  });

  router.patch('/api/auth/profile', async (req, res, ctx) => {
    const user = requireUser(req, ctx);
    const body = await readJson(req);
    const name = text(body.name, 'name', { min: 1, max: 40 });
    ctx.db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, user.id);
    logAudit(ctx.db, req, user, 'profile.update', user.email, `改名 ${user.name} → ${name}`);
    sendJson(res, 200, { user: { ...user, name } });
  });

  router.post('/api/auth/password', async (req, res, ctx) => {
    const user = requireUser(req, ctx);
    const body = await readJson(req);
    const current = String(body.currentPassword || '');
    const next = passwordRule(body.newPassword, 'newPassword');
    const row = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (!row || !verifyPassword(current, row.password_hash)) {
      throw new HttpError(422, 'BAD_PASSWORD', '当前密码不正确', { currentPassword: '当前密码不正确' });
    }
    ctx.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), user.id);
    ctx.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    issueSession(req, res, ctx, user.id);
    logAudit(ctx.db, req, user, 'password.change', user.email, '其他设备已下线');
    sendJson(res, 200, { ok: true });
  });
}
