import { createReadStream } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { SECURITY_HEADERS, HttpError, readJson, sendJson } from './http.js';
import { requireUser } from './auth.js';
import { hashPassword, rateLimit, verifyPassword } from './security.js';
import { safePath } from './files.js';
import { collectZipEntries, streamZip } from './zip.js';
import { logAudit } from './audit.js';

const COOKIE = 'lynnas_share';
const unlocks = new Map(); // cookie 值 → { token, expires }

const esc = (value) =>
  String(value).replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[ch]));

const fmtSize = (bytes) => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[i]}`;
};

const fmtTime = (iso) => {
  if (!iso) return '永久有效';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const shareView = (row) => ({
  id: row.id,
  token: row.token,
  name: basename(row.path) || '存储空间',
  path: row.path,
  kind: row.kind,
  expiresAt: row.expires_at,
  hasPassword: Boolean(row.password_hash),
  visits: row.visits,
  createdAt: row.created_at,
  url: `/s/${row.token}`,
});

const shareErrorPage = (title, message) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · LynNAS</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;
background:linear-gradient(135deg,#6d5ce7 0%,#ff8a3d 42%,#12b76a 100%);padding:24px}
.card{width:min(440px,100%);background:#fff;border-radius:20px;padding:32px;box-shadow:0 24px 60px rgba(17,24,39,.28);text-align:center}
h1{font-size:20px;margin:0 0 10px}p{color:#6b7280;font-size:14px;line-height:1.7;margin:0}
.brand{font-size:12px;letter-spacing:.18em;color:#12b76a;font-weight:700;margin-bottom:14px}
</style></head><body><div class="card"><div class="brand">LYNNAS</div><h1>${esc(title)}</h1><p>${esc(message)}</p></div></body></html>`;

function sendHtml(res, status, html, extra = {}) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(html);
}

function sendFile(req, res, abs, { inline = false, downloadName = '' } = {}) {
  const type =
    {
      txt: 'text/plain; charset=utf-8',
      md: 'text/plain; charset=utf-8',
      json: 'application/json; charset=utf-8',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      gif: 'image/gif',
      webp: 'image/webp',
      svg: 'image/svg+xml',
      mp4: 'video/mp4',
      webm: 'video/webm',
      mp3: 'audio/mpeg',
      pdf: 'application/pdf',
    }[extname(abs).slice(1).toLowerCase()] || 'application/octet-stream';
  const name = downloadName || basename(abs);
  const ascii = name.replace(/[^\x20-\x7e]/g, '_');
  const disposition = `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  // 这些文件允许浏览器内联展示，其余强制下载
  const inlineAllowed = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'mp4', 'webm', 'mp3', 'pdf', 'txt', 'md', 'json'].includes(
    extname(abs).slice(1).toLowerCase()
  );
  return stat(abs).then((info) => {
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': type,
      'Content-Disposition': inline && inlineAllowed ? `inline; filename*=UTF-8''${encodeURIComponent(name)}` : disposition,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=60',
    };
    // 视频/音频拖动进度需要 Range
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
    let start = 0;
    let end = info.size - 1;
    let status = 200;
    if (match && info.size > 0) {
      start = match[1] === '' ? Math.max(0, info.size - Number(match[2])) : Number(match[1]);
      end = match[2] === '' ? info.size - 1 : Math.min(Number(match[2]), info.size - 1);
      if (Number.isNaN(start) || start > end || start >= info.size) {
        res.writeHead(416, { ...SECURITY_HEADERS, 'Content-Range': `bytes */${info.size}` });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
    }
    headers['Content-Length'] = Math.max(0, end - start + 1);
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || info.size === 0) return res.end();
    createReadStream(abs, { start, end }).pipe(res);
    return undefined;
  });
}

function readForm(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求体过大'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

function loadShare(db, token) {
  const row = db.prepare('SELECT * FROM shares WHERE token = ?').get(token);
  if (!row) throw new HttpError(404, 'NOT_FOUND', '分享不存在或已被取消');
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    throw new HttpError(410, 'EXPIRED', '这个分享链接已经过期');
  }
  return row;
}

function hasUnlock(req, row) {
  if (!row.password_hash) return true;
  const value = req.cookies?.[COOKIE];
  const record = value ? unlocks.get(value) : null;
  return Boolean(record && record.token === row.token && record.expires > Date.now());
}

function grantUnlock(res, row) {
  const value = randomBytes(18).toString('hex');
  unlocks.set(value, { token: row.token, expires: Date.now() + 12 * 60 * 60 * 1000 });
  if (unlocks.size > 2000) {
    for (const [key, record] of unlocks) if (record.expires <= Date.now()) unlocks.delete(key);
  }
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/s/${row.token}; HttpOnly; SameSite=Lax; Max-Age=43200`);
}

function passwordPage(row, error = '') {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>输入提取码 · LynNAS</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;
background:linear-gradient(135deg,#6d5ce7 0%,#ff8a3d 42%,#12b76a 100%);padding:24px}
.card{width:min(420px,100%);background:#fff;border-radius:20px;padding:30px;box-shadow:0 24px 60px rgba(17,24,39,.28)}
.brand{font-size:12px;letter-spacing:.18em;color:#12b76a;font-weight:700}
h1{font-size:21px;margin:10px 0 6px}p{color:#6b7280;font-size:13px;margin:0 0 18px}
label{display:block;font-size:12px;color:#6b7280;margin-bottom:6px}
input{width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid #e5e7eb;border-radius:10px;font-size:15px;outline:none}
input:focus{border-color:#12b76a;box-shadow:0 0 0 3px rgba(18,183,106,.12)}
button{margin-top:14px;width:100%;padding:12px;border:0;border-radius:10px;background:#12b76a;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
.err{margin-top:12px;color:#d92d20;font-size:13px;min-height:18px}
</style></head><body><div class="card"><div class="brand">LYNNAS · 分享</div>
<h1>${esc(basename(row.path))}</h1><p>这个分享设置了提取码，输入后即可查看。</p>
<form method="post" action="/s/${esc(row.token)}"><label for="p">提取码</label>
<input id="p" name="password" type="password" inputmode="text" autocomplete="off" required autofocus>
<button type="submit">打开分享</button></form><div class="err">${esc(error)}</div></div></body></html>`;
}

function listRow(href, name, meta, action) {
  return `<a class="row" href="${href}"><span class="row-main"><span class="row-name">${esc(name)}</span><span class="row-meta">${esc(meta)}</span></span><span class="row-action">${action}</span></a>`;
}

function sharePage(row, settings, { dir = null, relPath = '', crumbs = [], size = 0, isImage = false } = {}) {
  const owner = settings.device_name || 'LynNAS';
  const title = basename(row.path) || '存储空间';
  const head = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · LynNAS 分享</title>
<style>
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;background:#f5f7fa;color:#111827}
.hero{background:linear-gradient(135deg,#6d5ce7 0%,#ff8a3d 48%,#12b76a 100%);color:#fff;padding:34px 20px 46px}
.wrap{max-width:860px;margin:0 auto;padding:0 16px}
.brand{font-size:12px;letter-spacing:.2em;opacity:.85;font-weight:700}
h1{font-size:26px;margin:10px 0 6px;word-break:break-all}
.sub{font-size:13px;opacity:.9}
.card{background:#fff;border-radius:18px;box-shadow:0 18px 48px rgba(17,24,39,.12);margin:-26px auto 28px;max-width:860px;padding:18px;position:relative}
.crumbs{display:flex;flex-wrap:wrap;gap:6px;font-size:13px;color:#6b7280;padding:4px 6px 12px}
.crumbs a{color:#12b76a;text-decoration:none}
.zipbtn{margin-left:auto;display:inline-flex;align-items:center;gap:4px;padding:6px 10px;border-radius:8px;background:#e9f9f1;color:#0f9d58!important;font-size:12.5px;text-decoration:none;white-space:nowrap}
.row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 10px;border-top:1px solid #f1f3f6;text-decoration:none;color:inherit}
.row:hover{background:#f8fafb;border-radius:10px}
.row-main{display:flex;flex-direction:column;gap:3px;min-width:0}
.row-name{font-size:14.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row-meta{font-size:12px;color:#9aa3af}
.row-action{font-size:13px;color:#12b76a;white-space:nowrap}
.single{padding:26px 10px;text-align:center}
.single .big{font-size:44px;margin-bottom:8px}
.dl{display:inline-block;margin-top:16px;padding:12px 26px;border-radius:12px;background:#12b76a;color:#fff;text-decoration:none;font-weight:600}
.preview{display:block;max-width:100%;max-height:420px;border-radius:12px;margin:16px auto 0}
.foot{text-align:center;color:#9aa3af;font-size:12px;padding:0 20px 36px}
@media(max-width:520px){h1{font-size:21px}.card{margin:-20px 12px 22px}}
</style></head><body>
<div class="hero"><div class="wrap"><div class="brand">LYNNAS · 分享</div><h1>${esc(title)}</h1>
<div class="sub">由 ${esc(owner)} 分享 · ${row.expires_at ? `有效期至 ${esc(fmtTime(row.expires_at))}` : '永久有效'} · 已访问 ${row.visits} 次</div></div></div>
<div class="card">`;

  let body = '';
  if (dir) {
    const breadcrumb = `<div class="crumbs"><a href="/s/${esc(row.token)}">${esc(title)}</a>${crumbs
      .map((crumb, index) => ` / <a href="/s/${esc(row.token)}?path=${encodeURIComponent(crumbs.slice(0, index + 1).join('/'))}">${esc(crumb)}</a>`)
      .join('')}<a class="zipbtn" href="/s/${esc(row.token)}/zip">⬇ 打包下载</a></div>`;
    const rows = dir
      .map((entry) => {
        const childRel = relPath ? `${relPath}/${entry.name}` : entry.name;
        const href = entry.isDirectory
          ? `/s/${row.token}?path=${encodeURIComponent(childRel)}`
          : `/s/${row.token}/raw?path=${encodeURIComponent(childRel)}`;
        return listRow(
          href,
          `${entry.isDirectory ? '📁 ' : '📄 '}${entry.name}`,
          entry.isDirectory ? '文件夹' : `${fmtSize(entry.size)} · ${fmtTime(new Date(entry.mtimeMs).toISOString())}`,
          entry.isDirectory ? '打开 →' : '下载'
        );
      })
      .join('');
    body = breadcrumb + (rows || '<div class="single"><p>这个文件夹是空的。</p></div>');
  } else {
    body = `<div class="single"><div class="big">${isImage ? '🖼️' : '📄'}</div>
      <div class="row-name" style="font-size:17px">${esc(basename(row.path))}</div>
      <div class="row-meta">${fmtSize(size)}</div>
      ${isImage ? `<img class="preview" src="/s/${esc(row.token)}/raw?inline=1" alt="${esc(basename(row.path))}">` : ''}
      <a class="dl" href="/s/${esc(row.token)}/raw?download=1">下载文件</a></div>`;
  }
  return `${head}${body}</div><div class="foot">由 LynNAS 提供 · 链接由分享者创建，请勿转发给不信任的人</div></body></html>`;
}

export function registerShareRoutes(router) {
  router.post('/api/shares', async (req, res, ctx) => {
    const user = requireUser(req, ctx);
    const body = await readJson(req);
    const path = String(body.path || '');
    if (!path || path === '/') throw new HttpError(400, 'BAD_TARGET', '不能分享整个存储根目录');
    const abs = safePath(ctx.config.volumeDir, path);
    let info;
    try {
      info = await lstat(abs);
    } catch {
      throw new HttpError(404, 'NOT_FOUND', '要分享的文件不存在');
    }
    if (info.isSymbolicLink()) throw new HttpError(403, 'FORBIDDEN', '不支持和符号链接分享');
    const days = Number(body.days ?? 7);
    if (![0, 1, 7, 30].includes(days)) throw new HttpError(422, 'BAD_DAYS', '有效期只能是 1、7、30 天或永久');
    const password = String(body.password || '').trim();
    if (password && (password.length < 4 || password.length > 32)) {
      throw new HttpError(422, 'BAD_PASSWORD', '提取码需要 4–32 个字符', { password: '4–32 个字符' });
    }
    const id = randomBytes(6).toString('hex');
    const token = randomBytes(18).toString('base64url');
    const expires = days ? new Date(Date.now() + days * 86400000).toISOString() : null;
    ctx.db
      .prepare(
        'INSERT INTO shares (id, token, path, kind, password_hash, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(id, token, path, info.isDirectory() ? 'folder' : 'file', password ? hashPassword(password) : null, expires, user.id, new Date().toISOString());
    const row = ctx.db.prepare('SELECT * FROM shares WHERE id = ?').get(id);
    logAudit(ctx.db, req, user, 'share.create', path, `${info.isDirectory() ? '文件夹' : '文件'} · ${days ? `${days} 天` : '永久'}${password ? ' · 带提取码' : ''}`);
    sendJson(res, 201, shareView(row));
  });

  router.get('/api/shares', async (req, res, ctx) => {
    requireUser(req, ctx);
    const rows = ctx.db.prepare('SELECT * FROM shares ORDER BY created_at DESC').all();
    sendJson(res, 200, { items: rows.map(shareView), count: rows.length });
  });

  router.delete('/api/shares', async (req, res, ctx) => {
    requireUser(req, ctx);
    const id = req.query.get('id') || '';
    if (!id) throw new HttpError(422, 'BAD_ID', '缺少分享编号');
    const row = ctx.db.prepare('SELECT path FROM shares WHERE id = ?').get(id);
    const result = ctx.db.prepare('DELETE FROM shares WHERE id = ?').run(id);
    if (result.changes === 0) throw new HttpError(404, 'NOT_FOUND', '分享不存在');
    logAudit(ctx.db, req, requireUser(req, ctx), 'share.delete', row?.path || id, '');
    sendJson(res, 200, { ok: true });
  });

  router.public('GET', '/s/:token', async (req, res, ctx) => {
    let row;
    try {
      row = loadShare(ctx.db, req.params.token);
    } catch (error) {
      return sendHtml(res, error.status, shareErrorPage(error.status === 410 ? '分享已过期' : '分享不存在', error.message));
    }
    if (!hasUnlock(req, row)) return sendHtml(res, 200, passwordPage(row));
    const abs = safePath(ctx.config.volumeDir, row.path);
    if (!(await lstat(abs).catch(() => null))) return sendHtml(res, 404, shareErrorPage('文件已被移除', '分享者删除了这个文件，或它已经被移动。'));
    ctx.db.prepare('UPDATE shares SET visits = visits + 1 WHERE id = ?').run(row.id);
    row.visits += 1;
    const info = await stat(abs);
    if (row.kind === 'file') {
      const ext = extname(abs).slice(1).toLowerCase();
      const page = sharePage(row, ctx.settings(), { size: info.size, isImage: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(ext) });
      return sendHtml(res, 200, page);
    }
    const rel = String(req.query.get('path') || '').replace(/^\/+/, '');
    const target = rel ? safePath(abs, `/${rel}`) : abs;
    const targetInfo = await stat(target);
    if (!targetInfo.isDirectory()) return sendHtml(res, 400, shareErrorPage('路径无效', '这个地址不是一个文件夹。'));
    const entries = (await readdir(target, { withFileTypes: true }))
      .filter((entry) => !entry.isSymbolicLink())
      .map((entry) => {
        const child = stat(`${target}/${entry.name}`).catch(() => null);
        return child.then((st) => (st ? { name: entry.name, isDirectory: st.isDirectory(), size: st.size, mtimeMs: st.mtimeMs } : null));
      });
    const dir = (await Promise.all(entries)).filter(Boolean).sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
    const crumbs = rel ? rel.split('/').filter(Boolean) : [];
    sendHtml(res, 200, sharePage(row, ctx.settings(), { dir, relPath: rel, crumbs }));
  });

  router.public('POST', '/s/:token', async (req, res, ctx) => {
    let row;
    try {
      row = loadShare(ctx.db, req.params.token);
    } catch (error) {
      return sendHtml(res, error.status, shareErrorPage(error.status === 410 ? '分享已过期' : '分享不存在', error.message));
    }
    if (!row.password_hash) return sendHtml(res, 400, shareErrorPage('无需提取码', '这个分享没有设置提取码。'));
    const ip = req.socket.remoteAddress || 'unknown';
    const limit = rateLimit(`share-pw:${ip}`, { limit: 12, windowMs: 10 * 60 * 1000 });
    if (!limit.allowed) return sendHtml(res, 429, passwordPage(row, `尝试太频繁，请 ${limit.retryAfter} 秒后再试。`));
    let form;
    try {
      form = await readForm(req);
    } catch {
      return sendHtml(res, 400, passwordPage(row, '请求格式不正确。'));
    }
    const password = String(form.get('password') || '');
    if (!verifyPassword(password, row.password_hash)) return sendHtml(res, 401, passwordPage(row, '提取码不正确，请重试。'));
    grantUnlock(res, row);
    res.writeHead(302, { location: `/s/${row.token}`, 'Cache-Control': 'no-store' });
    res.end();
    return undefined;
  });

  router.public('GET', '/s/:token/raw', async (req, res, ctx) => {
    let row;
    try {
      row = loadShare(ctx.db, req.params.token);
    } catch (error) {
      return sendHtml(res, error.status, shareErrorPage(error.status === 410 ? '分享已过期' : '分享不存在', error.message));
    }
    if (!hasUnlock(req, row)) return sendHtml(res, 403, shareErrorPage('需要提取码', '请先打开分享页输入提取码。'));
    const base = safePath(ctx.config.volumeDir, row.path);
    let abs;
    if (row.kind === 'file') abs = base;
    else {
      const rel = String(req.query.get('path') || '').replace(/^\/+/, '');
      if (!rel) throw new HttpError(400, 'BAD_PATH', '缺少文件路径');
      abs = safePath(base, `/${rel}`);
    }
    const info = await stat(abs).catch(() => null);
    if (!info || !info.isFile()) throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    const inline = req.query.get('inline') === '1';
    return sendFile(req, res, abs, { inline, downloadName: basename(abs) });
  });

  router.public('GET', '/s/:token/zip', async (req, res, ctx) => {
    let row;
    try {
      row = loadShare(ctx.db, req.params.token);
    } catch (error) {
      return sendHtml(res, error.status, shareErrorPage(error.status === 410 ? '分享已过期' : '分享不存在', error.message));
    }
    if (!hasUnlock(req, row)) return sendHtml(res, 403, shareErrorPage('需要提取码', '请先打开分享页输入提取码。'));
    if (row.kind !== 'folder') throw new HttpError(400, 'NOT_FOLDER', '单个文件的分享不需要打包');
    const entries = await collectZipEntries(ctx.config.volumeDir, [row.path]);
    try {
      await streamZip(res, entries, `${basename(row.path) || '分享'}.zip`);
    } catch (error) {
      if (!res.headersSent) throw error;
      res.destroy(error);
    }
  });
}
