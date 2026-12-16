import { HttpError, sendJson } from './http.js';
import { requireAdmin } from './auth.js';

const KEEP_DAYS = 90;

/** 只保留最近 90 天，避免日志表无限膨胀。 */
export function sweepAudit(db, days = KEEP_DAYS) {
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(cutoff);
}

/**
 * 记录一条审计日志。日志失败不能影响主流程，所以全部吞掉异常。
 * user 传 publicUser 结果或 { id, email }，未登录场景传 null。
 */
export function logAudit(db, req, user, action, target = '', detail = '') {
  try {
    const ip = req?.socket?.remoteAddress || '';
    const ua = String(req?.headers?.['user-agent'] || '').slice(0, 240);
    db.prepare(
      'INSERT INTO audit_logs (user_id, email, action, target, detail, ip, ua, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(user?.id ?? null, user?.email ?? null, String(action).slice(0, 60), String(target).slice(0, 500), String(detail).slice(0, 500), ip, ua, new Date().toISOString());
  } catch {
    /* 审计失败不阻塞业务 */
  }
}

const view = (row) => ({
  id: row.id,
  action: row.action,
  target: row.target,
  detail: row.detail,
  email: row.email,
  ip: row.ip,
  ua: row.ua,
  createdAt: row.created_at,
});

export function registerAuditRoutes(router) {
  router.get('/api/audit', async (req, res, ctx) => {
    requireAdmin(req, ctx);
    const limit = Math.min(500, Math.max(1, Number(req.query.get('limit') || 100)));
    const action = String(req.query.get('action') || '').trim();
    const rows = action
      ? ctx.db.prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT ?').all(action, limit)
      : ctx.db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
    const actions = ctx.db.prepare('SELECT action, COUNT(*) AS count FROM audit_logs GROUP BY action ORDER BY count DESC').all();
    sendJson(res, 200, { items: rows.map(view), count: rows.length, actions });
  });

  router.delete('/api/audit', async (req, res, ctx) => {
    requireAdmin(req, ctx);
    const before = String(req.query.get('before') || '').trim();
    if (!before) throw new HttpError(422, 'BAD_DATE', '缺少截止时间');
    const result = ctx.db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(before);
    ctx.db.prepare(
      'INSERT INTO audit_logs (user_id, email, action, target, detail, ip, ua, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(null, null, 'audit.clear', before, `清理 ${result.changes} 条`, '', '', new Date().toISOString());
    sendJson(res, 200, { ok: true, removed: Number(result.changes) });
  });
}
