import { createReadStream, createWriteStream } from 'node:fs';
import { cp, mkdir, readdir, rename, rm, stat, unlink, copyFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { hashPassword, verifyPassword, rateLimit, sha256 } from './security.js';
import { safePath } from './files.js';

const DUMMY_HASH = hashPassword('lynnas-webdav-dummy');
const authCache = new Map();

const TYPES = {
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  json: 'application/json',
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  pdf: 'application/pdf',
  zip: 'application/zip',
};

const escapeXml = (value) =>
  String(value).replace(/[<>&'"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[ch]));

const hrefOf = (relPath, isDir) => {
  const encoded = relPath
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
  return encoded.endsWith('/') && !isDir ? encoded.slice(0, -1) : encoded || '/';
};

function basicUser(req, db) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return null;
  let decoded = '';
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return null;
  }
  const index = decoded.indexOf(':');
  if (index < 0) return null;
  const email = decoded.slice(0, index).trim().toLowerCase();
  const password = decoded.slice(index + 1);
  // 浏览器/资源管理器一次浏览会发几十个请求，验证成功的结果缓存 10 分钟，避免反复 scrypt
  const cacheKey = `${email}:${sha256(password).slice(0, 24)}`;
  const cached = authCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.user;
  const row = db.prepare('SELECT id, email, name, role, password_hash FROM users WHERE email = ?').get(email);
  if (!row) {
    verifyPassword(password, DUMMY_HASH); // 拉平不存在账号的耗时
    return null;
  }
  if (!verifyPassword(password, row.password_hash)) return null;
  if (authCache.size > 200) authCache.clear();
  authCache.set(cacheKey, { user: row, expires: Date.now() + 10 * 60 * 1000 });
  return row;
}

async function propfindBody(root, relPath, depth) {
  const abs = safePath(root, relPath);
  let info;
  try {
    info = await stat(abs);
  } catch {
    return null;
  }
  const nodes = [];
  const push = (rel, st) => {
    const isDir = st.isDirectory();
    const href = hrefOf(rel, isDir);
    const type = isDir ? '' : `<D:getcontenttype>${escapeXml(TYPES[basename(rel).split('.').pop().toLowerCase()] || 'application/octet-stream')}</D:getcontenttype>`;
    nodes.push(
      `<D:response><D:href>${escapeXml(href)}</D:href><D:propstat><D:prop>` +
        `<D:displayname>${escapeXml(basename(rel) || 'LynNAS')}</D:displayname>` +
        (isDir ? '<D:resourcetype><D:collection/></D:resourcetype>' : `<D:resourcetype/><D:getcontentlength>${st.size}</D:getcontentlength>${type}`) +
        `<D:getlastmodified>${new Date(st.mtimeMs).toUTCString()}</D:getlastmodified>` +
        `<D:creationdate>${new Date(st.birthtimeMs || st.ctimeMs).toISOString()}</D:creationdate>` +
        `<D:getetag>"${Math.round(st.mtimeMs)}-${st.size}"</D:getetag>` +
        `</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
    );
  };
  push(relPath, info);
  if (depth !== '0' && info.isDirectory()) {
    const entries = await readdir(abs, { withFileTypes: true });
    for (const entry of entries.slice(0, 500)) {
      if (entry.isSymbolicLink()) continue;
      const childRel = `${relPath.replace(/\/$/, '')}/${entry.name}`;
      try {
        push(childRel, await stat(join(abs, entry.name)));
      } catch {
        /* 跳过坏链接 */
      }
    }
  }
  return `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${nodes.join('')}</D:multistatus>`;
}

function send(res, status, body = '', headers = {}) {
  const buffer = Buffer.from(String(body));
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': String(buffer.length),
    ...headers,
  });
  res.end(buffer);
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!match) return null;
  let start = match[1] === '' ? null : Number(match[1]);
  let end = match[2] === '' ? null : Number(match[2]);
  if (start === null && end === null) return null;
  if (start === null) {
    start = Math.max(0, size - end);
    end = size - 1;
  } else if (end === null || end >= size) {
    end = size - 1;
  }
  if (start > end || start >= size) return { invalid: true };
  return { start, end };
}

/**
 * 内置 WebDAV：让 Windows 资源管理器、macOS Finder、电视/播放器直接挂载，
 * 不依赖 Samba/NFS 或内核模块。账号密码与网页登录同一套。
 */
export function startWebDAV({ config, db, log = console.log }) {
  if (!config.webdavPort) return null;
  const server = createServer(async (req, res) => {
    const ip = req.socket.remoteAddress || 'unknown';
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let relPath = '/';
    try {
      relPath = decodeURIComponent(url.pathname) || '/';
    } catch {
      return send(res, 400, 'Bad path');
    }
    if (!relPath.startsWith('/')) relPath = `/${relPath}`;

    const user = basicUser(req, db);
    if (!user) {
      const limit = rateLimit(`dav:${ip}`, { limit: 20, windowMs: 10 * 60 * 1000 });
      return send(res, limit.allowed ? 401 : 429, 'Authentication required', {
        'www-authenticate': 'Basic realm="LynNAS WebDAV", charset="UTF-8"',
      });
    }

    let abs;
    try {
      abs = safePath(config.volumeDir, relPath);
    } catch {
      return send(res, 403, 'Forbidden');
    }
    if (abs === config.volumeDir && ['PUT', 'MKCOL', 'DELETE', 'MOVE', 'COPY'].includes(req.method)) {
      return send(res, 403, 'Root is read-only');
    }

    try {
      if (req.method === 'OPTIONS') {
        return send(res, 200, '', {
          DAV: '1, 2',
          'MS-Author-Via': 'DAV',
          Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, COPY, MOVE, LOCK, UNLOCK',
        });
      }

      if (req.method === 'PROPFIND') {
        const depth = req.headers.depth === '0' ? '0' : '1';
        const xml = await propfindBody(config.volumeDir, relPath, depth);
        if (!xml) return send(res, 404, 'Not found');
        return send(res, 207, xml, { 'content-type': 'application/xml; charset=utf-8' });
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        let info;
        try {
          info = await stat(abs);
        } catch {
          return send(res, 404, 'Not found');
        }
        if (info.isDirectory()) return send(res, 405, 'Is a directory');
        const headers = {
          'content-type': TYPES[basename(abs).split('.').pop().toLowerCase()] || 'application/octet-stream',
          'accept-ranges': 'bytes',
          'last-modified': new Date(info.mtimeMs).toUTCString(),
          etag: `"${Math.round(info.mtimeMs)}-${info.size}"`,
        };
        const range = parseRange(req.headers.range, info.size);
        if (range?.invalid) return send(res, 416, '', { 'content-range': `bytes */${info.size}` });
        const start = range ? range.start : 0;
        const end = range ? range.end : info.size - 1;
        headers['content-length'] = String(end - start + 1);
        if (range) headers['content-range'] = `bytes ${start}-${end}/${info.size}`;
        res.writeHead(range ? 206 : 200, headers);
        if (req.method === 'HEAD' || info.size === 0) return res.end();
        await pipeline(createReadStream(abs, { start, end }), res);
        return undefined;
      }

      if (req.method === 'PUT') {
        const limit = (config.maxUploadMb || 1024) * 1024 * 1024;
        const declared = Number(req.headers['content-length'] || 0);
        if (declared > limit) return send(res, 413, 'File too large');
        const existed = await stat(abs).then(() => true).catch(() => false);
        await mkdir(dirname(abs), { recursive: true });
        const temp = `${abs}.dav-${process.pid}-${Date.now()}.part`;
        let written = 0;
        req.on('data', (chunk) => {
          written += chunk.length;
          if (written > limit) req.destroy();
        });
        try {
          await pipeline(req, createWriteStream(temp));
        } catch {
          await unlink(temp).catch(() => {});
          return send(res, 413, 'File too large or transfer aborted');
        }
        await rename(temp, abs);
        return send(res, existed ? 204 : 201);
      }

      if (req.method === 'MKCOL') {
        const existed = await stat(abs).then(() => true).catch(() => false);
        if (existed) return send(res, 405, 'Already exists');
        try {
          await mkdir(abs, { recursive: false });
        } catch (error) {
          if (error?.code === 'ENOENT') return send(res, 409, 'Parent collection missing');
          throw error;
        }
        return send(res, 201);
      }

      if (req.method === 'DELETE') {
        await rm(abs, { recursive: true, force: false });
        return send(res, 204);
      }

      if (req.method === 'MOVE' || req.method === 'COPY') {
        const destHeader = req.headers.destination || '';
        if (!destHeader) return send(res, 400, 'Missing Destination');
        let destPath = '/';
        try {
          destPath = decodeURIComponent(new URL(destHeader, `http://${req.headers.host || 'localhost'}`).pathname);
        } catch {
          return send(res, 400, 'Bad Destination');
        }
        if (destPath === relPath) return send(res, 403, 'Same path');
        const destAbs = safePath(config.volumeDir, destPath);
        if (destAbs === config.volumeDir) return send(res, 403, 'Root is read-only');
        const destExists = await stat(destAbs).then(() => true).catch(() => false);
        if (destExists && String(req.headers.overwrite || '').toUpperCase() === 'F') return send(res, 412, 'Destination exists');
        await mkdir(dirname(destAbs), { recursive: true });
        if (destExists) await rm(destAbs, { recursive: true, force: true });
        if (req.method === 'MOVE') await rename(abs, destAbs);
        else if ((await stat(abs)).isDirectory()) {
          await mkdir(destAbs, { recursive: false });
          const entries = await readdir(abs, { withFileTypes: true });
          for (const entry of entries) {
            const from = join(abs, entry.name);
            const to = join(destAbs, entry.name);
            if (entry.isDirectory()) await cp(from, to, { recursive: true });
            else await copyFile(from, to);
          }
        } else await copyFile(abs, destAbs);
        return send(res, destExists ? 204 : 201);
      }

      if (req.method === 'LOCK') {
        const token = `opaquelocktoken:${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
        const body =
          `<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock>` +
          `<D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>infinity</D:depth>` +
          `<D:timeout>Second-3600</D:timeout><D:locktoken><D:href>${token}</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>`;
        return send(res, 200, body, { 'content-type': 'application/xml; charset=utf-8', 'lock-token': `<${token}>` });
      }

      if (req.method === 'UNLOCK') return send(res, 204);
      if (req.method === 'PROPPATCH') {
        return send(res, 207, '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>' + escapeXml(hrefOf(relPath, false)) + '</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>', {
          'content-type': 'application/xml; charset=utf-8',
        });
      }

      return send(res, 405, 'Method not allowed', { allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, COPY, MOVE, LOCK, UNLOCK' });
    } catch (error) {
      if (error?.code === 'ENOENT') return send(res, 404, 'Not found');
      if (error?.code === 'EACCES') return send(res, 403, 'Forbidden');
      if (error?.code === 'ENOTEMPTY' || error?.code === 'EEXIST') return send(res, 409, 'Conflict');
      log(`[webdav] ${req.method} ${relPath} 失败：${error.message}`);
      if (!res.headersSent) send(res, 500, 'Internal error');
      return undefined;
    }
  });
  server.listen(config.webdavPort, config.webdavHost, () => {
    log(`WebDAV 已启动：http://${config.webdavHost}:${config.webdavPort}（账号同网页登录）`);
  });
  server.on('error', (error) => log(`WebDAV 启动失败：${error.message}`));
  return server;
}
