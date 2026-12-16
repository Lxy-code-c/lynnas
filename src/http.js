import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { extname, resolve, sep } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export class HttpError extends Error {
  constructor(status, code, message, fields = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    const raw = part.slice(index + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      // 手工改坏 cookie 不应该让整个请求 500，按原样保留
      out[key] = raw;
    }
  }
  return out;
}

export async function readJson(req, limit = 1_000_000) {
  const type = req.headers['content-type'] || '';
  if (!type.includes('application/json')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求体必须是 application/json');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求体过大');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'JSON 格式错误');
  }
}

/** 解析 application/x-www-form-urlencoded，给表单下载这类不能拼长 URL 的场景用。 */
export async function readForm(req, limit = 2_000_000) {
  const type = req.headers['content-type'] || '';
  if (!type.includes('application/x-www-form-urlencoded')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求体必须是表单格式');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求体过大');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

// 文件系统错误 → 合适的 HTTP 状态，别一律 500
const FS_ERRORS = {
  ENOENT: [404, 'NOT_FOUND', '文件或目录不存在'],
  EACCES: [403, 'FORBIDDEN', '没有权限操作这个文件'],
  EPERM: [403, 'FORBIDDEN', '没有权限操作这个文件'],
  ENOTDIR: [400, 'NOT_A_DIR', '路径中有文件不是文件夹'],
  EISDIR: [400, 'IS_DIR', '这是一文件夹'],
  ENOTEMPTY: [409, 'NOT_EMPTY', '文件夹里还有内容'],
  EEXIST: [409, 'ALREADY_EXISTS', '同名的文件或文件夹已存在'],
  ENOSPC: [507, 'NO_SPACE', '存储空间不足'],
  EMFILE: [503, 'TOO_MANY_FILES', '打开的文件太多，请稍后再试'],
  ENAMETOOLONG: [422, 'NAME_TOO_LONG', '文件名太长'],
};

export function sendError(res, err) {
  let isHttp = err instanceof HttpError;
  let status = isHttp ? err.status : 500;
  let code = isHttp ? err.code : 'INTERNAL_ERROR';
  let message = isHttp ? err.message : '服务器开小差了，请稍后再试';
  if (!isHttp && err && FS_ERRORS[err.code]) {
    [status, code, message] = FS_ERRORS[err.code];
    isHttp = true;
  }
  if (!isHttp) console.error('[error]', err);
  sendJson(res, status, {
    error: {
      code,
      message,
      ...(isHttp && err.fields ? { fields: err.fields } : {}),
    },
  });
}

// 静态文本的 gzip 结果缓存：key 是 ETag，进程重启后自动重建
const gzipCache = new Map();
const GZIP_CACHE_MAX = 24;

function gzipCached(key, file) {
  const hit = gzipCache.get(key);
  if (hit) return hit;
  const gz = gzipSync(readFileSync(file), { level: 6 });
  gzipCache.set(key, gz);
  if (gzipCache.size > GZIP_CACHE_MAX) {
    const oldest = gzipCache.keys().next().value;
    gzipCache.delete(oldest);
  }
  return gz;
}

export function createRouter({ publicDir, appName }) {
  const routes = [];
  const publicRoutes = [];

  const build = (method, path, handler) => {
    const keys = [];
    const pattern = path.replace(/\/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, key) => {
      keys.push(key);
      return '/([^/]+)';
    });
    return { method, regex: new RegExp(`^${pattern}$`), keys, handler };
  };
  const register = (method, path, handler) => {
    routes.push(build(method, path, handler));
  };
  const registerPublic = (method, path, handler) => {
    publicRoutes.push(build(method, path, handler));
  };

  const match = (list, method, pathname) => {
    let pathMatched = false;
    for (const route of list) {
      if (!route.regex.test(pathname)) continue;
      pathMatched = true;
      if (route.method !== method) continue;
      const found = route.regex.exec(pathname);
      const params = {};
      try {
        route.keys.forEach((key, i) => {
          params[key] = decodeURIComponent(found[i + 1]);
        });
      } catch {
        // /s/%E0%A4%A 这种半截百分号编码：路径参数解不开就按 400 拒绝，
        // 别让 decodeURIComponent 抛出去变成 500。
        return 'badparam';
      }
      return { route, params };
    }
    return pathMatched ? 'method' : null;
  };

  async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方法');
    }
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      throw new HttpError(400, 'BAD_PATH', '路径无效');
    }
    if (rel.endsWith('/')) rel += 'index.html';
    let file = resolve(publicDir, `.${rel}`);
    const root = resolve(publicDir);
    if (file !== root && !file.startsWith(root + sep)) {
      throw new HttpError(403, 'FORBIDDEN', '禁止访问');
    }
    let info = null;
    try {
      info = await stat(file);
    } catch {
      info = null;
    }
    if (info && info.isDirectory()) {
      file = resolve(file, 'index.html');
      try {
        info = await stat(file);
      } catch {
        info = null;
      }
    }
    if (!info || !info.isFile()) {
      if (extname(rel)) throw new HttpError(404, 'NOT_FOUND', '文件不存在');
      file = resolve(publicDir, 'index.html');
      info = await stat(file);
    }
    const ext = extname(file).toLowerCase();
    const cacheable = ['.html', '.js', '.css', '.json'].includes(ext);
    const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const textLike = ['.html', '.css', '.js', '.mjs', '.json', '.svg', '.txt'].includes(ext);
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      ETag: etag,
      ...(textLike ? { Vary: 'Accept-Encoding' } : {}),
      // 代码类资源每次回源校验，命中 ETag 直接 304；图片字体可以放心缓存
      'Cache-Control': cacheable ? 'no-cache' : 'public, max-age=86400',
    };
    if (cacheable && (req.headers['if-none-match'] || '').split(',').some((tag) => tag.trim() === etag)) {
      res.writeHead(304, headers);
      return res.end();
    }

    const acceptsGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
    if (textLike && acceptsGzip && info.size > 1024) {
      const gz = gzipCached(etag, file);
      res.writeHead(200, {
        ...headers,
        'Content-Encoding': 'gzip',
        'Content-Length': gz.length,
      });
      if (req.method === 'HEAD') return res.end();
      return res.end(gz);
    }

    res.writeHead(200, { ...headers, 'Content-Length': info.size });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  }

  async function handler(req, res, ctx) {
    const started = Date.now();
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    req.cookies = parseCookies(req.headers.cookie || '');
    req.query = url.searchParams;

    res.on('finish', () => {
      if (url.pathname.startsWith('/api/')) {
        console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
      }
    });

    if (!url.pathname.startsWith('/api/')) {
      const hit = match(publicRoutes, req.method, url.pathname);
      if (hit === 'method') {
        res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Method Not Allowed');
      }
      if (hit === 'badparam') {
        res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Bad Request');
      }
      if (hit) {
        req.params = hit.params;
        try {
          await hit.route.handler(req, res, { ...ctx, appName });
        } catch (err) {
          if (!res.headersSent) sendError(res, err);
          else res.end();
        }
        return;
      }
      try {
        await serveStatic(req, res, url.pathname);
      } catch (err) {
        if (res.headersSent) return res.end();
        if (err instanceof HttpError && err.status === 404) {
          res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Not Found');
        }
        sendError(res, err);
      }
      return;
    }

    try {
      const candidates = routes.filter((route) => route.method === req.method);
      for (const route of candidates) {
        const match = route.regex.exec(url.pathname);
        if (!match) continue;
        req.params = {};
        try {
          route.keys.forEach((key, i) => {
            req.params[key] = decodeURIComponent(match[i + 1]);
          });
        } catch {
          throw new HttpError(400, 'BAD_PATH', '路径参数编码不合法');
        }
        await route.handler(req, res, { ...ctx, appName });
        return;
      }
      const pathExists = routes.some((route) => route.regex.test(url.pathname));
      throw pathExists
        ? new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方法')
        : new HttpError(404, 'NOT_FOUND', '接口不存在');
    } catch (err) {
      if (res.headersSent) return res.end();
      sendError(res, err);
    }
  }

  return {
    get: (path, handler) => register('GET', path, handler),
    public: (method, path, handler) => registerPublic(method, path, handler),
    post: (path, handler) => register('POST', path, handler),
    put: (path, handler) => register('PUT', path, handler),
    patch: (path, handler) => register('PATCH', path, handler),
    delete: (path, handler) => register('DELETE', path, handler),
    handler,
  };
}