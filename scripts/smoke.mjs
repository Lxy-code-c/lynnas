/**
 * 接口冒烟：临时数据目录 + 随机端口起一个独立实例，跑完自动清理。
 * 用法：bash scripts/smoke.sh
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const root = fileURLToPath(new URL('..', import.meta.url));

let pass = 0;
const fails = [];
function check(name, ok, extra = '') {
  if (ok) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`);
  }
}

const freePort = () =>
  new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

const work = mkdtempSync(join(tmpdir(), 'lynnas-smoke-'));
// 先把演示照片放进卷里，启动后就能测相册
const port = await freePort();
const webdavPort = await freePort();
const base = `http://127.0.0.1:${port}`;
const davBase = `http://127.0.0.1:${webdavPort}`;
const server = spawn(process.env.SMOKE_NODE || process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    WEBDAV_PORT: String(webdavPort),
    WEBDAV_HOST: '127.0.0.1',
    DATA_DIR: work,
    ADMIN_EMAIL: 'boss@nas.local',
    ADMIN_PASSWORD: 'Boss@12345',
    ADMIN_NAME: '老板',
  },
  stdio: 'ignore',
});

async function waitFor(url) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

let cookie = '';
async function call(method, path, body, headers = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    body,
    redirect: 'manual',
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  if (setCookie.length) cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
  const buffer = Buffer.from(await res.arrayBuffer());
  let json = null;
  try {
    json = JSON.parse(buffer.toString('utf8'));
  } catch {
    /* 可能是二进制 */
  }
  return { status: res.status, json, buffer, headers: res.headers };
}

function writePhoto(name, bytes = 2048) {
  const dir = join(work, 'volume', '照片');
  writeFileSync(join(dir, name), Buffer.alloc(bytes, 9));
}

try {
  const up = await waitFor(`${base}/api/auth/me`);
  check('服务启动', up);
  if (!up) throw new Error('服务没起来');
  writePhoto('测试照片.png');

  let r = await call('GET', '/api/auth/me');
  check('未登录时 me 返回空用户', r.status === 200 && r.json.user === null);

  r = await call('POST', '/api/auth/login', JSON.stringify({ email: 'boss@nas.local', password: 'wrong' }), { 'content-type': 'application/json' });
  check('错误密码 401', r.status === 401);

  r = await call('POST', '/api/auth/login', JSON.stringify({ email: 'boss@nas.local', password: 'Boss@12345' }), { 'content-type': 'application/json' });
  check('管理员登录成功', r.status === 200 && r.json.user.name === '老板', String(r.status));

  r = await call('GET', '/api/system/overview');
  check(
    '系统总览字段齐全',
    r.status === 200 && r.json.cpu && r.json.mem && r.json.volume && Array.isArray(r.json.disks) && r.json.device.cpus > 0,
  );
  check('CPU 占用在 0-100', r.json.cpu.usage >= 0 && r.json.cpu.usage <= 100, String(r.json.cpu.usage));

  r = await call('GET', '/api/system/storage');
  check('存储接口有容量', r.status === 200 && r.json.volume.total > 0 && r.json.totalCapacity > 0);

  r = await call('GET', '/api/media/photos');
  check('相册扫到图片', r.status === 200 && r.json.photos.some((p) => p.name === '测试照片.png'));

  r = await call('GET', '/api/files?path=/');
  const folders = (r.json.items || []).filter((i) => i.kind === 'folder').map((i) => i.name);
  check('根目录有种子文件夹', r.status === 200 && ['照片', '文档', '影视', '备份'].every((n) => folders.includes(n)), folders.join(','));

  r = await call('POST', '/api/files/folder', JSON.stringify({ path: '/', name: '冒烟目录' }), { 'content-type': 'application/json' });
  check('新建文件夹', r.status === 201 && r.json.path === '/冒烟目录', String(r.status));

  r = await call('POST', '/api/files/folder', JSON.stringify({ path: '/不存在的父目录', name: '子目录' }), { 'content-type': 'application/json' });
  check('父目录不存在返回 404', r.status === 404, String(r.status));

  r = await call('POST', '/api/files/folder', JSON.stringify({ path: '/', name: '冒烟目录' }), { 'content-type': 'application/json' });
  check('同名文件夹 409', r.status === 409, String(r.status));

  const payload = Buffer.from('hello lynnass'.repeat(10));
  r = await call('POST', `/api/files/upload?path=${encodeURIComponent('/冒烟目录')}&name=${encodeURIComponent('说明.txt')}`, payload, { 'content-type': 'application/octet-stream' });
  check('上传文件', r.status === 201 && r.json.size === payload.length, String(r.status));

  r = await call('POST', `/api/files/upload?path=${encodeURIComponent('/冒烟目录')}&name=${encodeURIComponent('说明.txt')}`, payload, { 'content-type': 'application/octet-stream' });
  check('同名文件自动改名', r.status === 201 && r.json.name === '说明 (1).txt', r.json?.name);

  r = await call('GET', `/api/files/raw?path=${encodeURIComponent('/冒烟目录/说明.txt')}`);
  check('回读内容一致', r.status === 200 && r.buffer.toString() === payload.toString());

  r = await call('GET', `/api/files/raw?path=${encodeURIComponent('/冒烟目录/说明.txt')}`, null, { range: 'bytes=0-3' });
  check('Range 返回 206 和 4 字节', r.status === 206 && r.buffer.length === 4 && r.buffer.toString() === 'hell', String(r.status));

  r = await call('GET', `/api/files?path=${encodeURIComponent('/../../etc')}`);
  check('路径穿越被拒', r.status === 403 || r.status === 400, String(r.status));

  r = await call('PATCH', '/api/files/rename', JSON.stringify({ path: '/冒烟目录/说明.txt', name: '改名.txt' }), { 'content-type': 'application/json' });
  check('重命名', r.status === 200 && r.json.path === '/冒烟目录/改名.txt', String(r.status));

  r = await call('PATCH', '/api/files/rename', JSON.stringify({ path: '/冒烟目录/改名.txt', name: '说明 (1).txt' }), { 'content-type': 'application/json' });
  check('重命名撞名返回 409', r.status === 409, String(r.status));

  symlinkSync('/etc/hostname', join(work, 'volume', '外链.txt'));
  r = await call('GET', `/api/files/raw?path=${encodeURIComponent('/外链.txt')}`);
  check('读取符号链接被拒', r.status === 403, String(r.status));
  rmSync(join(work, 'volume', '外链.txt'), { force: true });

  symlinkSync('/etc', join(work, 'volume', '外链目录'));
  r = await call('GET', `/api/files/raw?path=${encodeURIComponent('/外链目录/hostname')}`);
  check('穿过目录符号链接被拒', r.status === 403, String(r.status));
  rmSync(join(work, 'volume', '外链目录'), { force: true });

  r = await call('PATCH', '/api/settings', JSON.stringify({ deviceName: '客厅 NAS' }), { 'content-type': 'application/json' });
  check('修改设备名', r.status === 200 && r.json.deviceName === '客厅 NAS', String(r.status));

  r = await call('GET', '/api/system/activity');
  check('最近改动有数据', r.status === 200 && r.json.recent.length > 0);

  r = await call('POST', '/api/auth/password', JSON.stringify({ currentPassword: 'wrong', newPassword: 'NewPass@123' }), { 'content-type': 'application/json' });
  check('旧密码错误时改密失败', r.status === 422, String(r.status));

  r = await call('POST', '/api/snapshots', JSON.stringify({ path: '/冒烟目录', label: '冒烟快照' }), { 'content-type': 'application/json' });
  const snapId = r.json?.id;
  check('创建快照', r.status === 201 && r.json.original === '/冒烟目录' && Boolean(snapId), String(r.status));

  r = await call('GET', '/api/snapshots');
  check('快照列表有记录', r.status === 200 && r.json.items.some((i) => i.id === snapId));

  r = await call('POST', '/api/snapshots/restore', JSON.stringify({ id: snapId }), { 'content-type': 'application/json' });
  const restored = r.json?.path || '';
  check('快照还原到新目录', r.status === 200 && restored.includes('快照还原'), restored);

  r = await call('GET', `/api/files?path=${encodeURIComponent(restored)}`);
  check('还原内容完整', r.status === 200 && (r.json.items || []).some((i) => i.name === '改名.txt'), String(r.status));

  r = await call('DELETE', `/api/snapshots?id=${snapId}`);
  check('删除快照', r.status === 200, String(r.status));
  r = await call('GET', '/api/snapshots');
  check('删除后快照列表为空', (r.json.items || []).length === 0);

  r = await call('DELETE', `/api/files?path=${encodeURIComponent('/冒烟目录')}`);
  check('删除文件夹', r.status === 200, String(r.status));

  r = await call('GET', '/api/files?path=/');
  check('删除后列表不再出现', !(r.json.items || []).some((i) => i.name === '冒烟目录'));

  r = await call('GET', '/api/trash');
  const trashed = (r.json.items || []).find((i) => i.name === '冒烟目录');
  check('删除进入回收站', r.status === 200 && Boolean(trashed), String(r.status));

  r = await call('POST', '/api/trash/restore', JSON.stringify({ id: trashed?.id }), { 'content-type': 'application/json' });
  check('回收站还原', r.status === 200 && r.json.path === '/冒烟目录', String(r.status));

  r = await call('GET', '/api/files?path=/');
  const back = (r.json.items || []).find((i) => i.name === '冒烟目录');
  check('还原后在原位置出现', Boolean(back));

  r = await call('DELETE', `/api/files?path=${encodeURIComponent('/冒烟目录')}&permanent=1`);
  check('永久删除', r.status === 200 && r.json.permanent === true, String(r.status));

  r = await call('GET', '/api/trash');
  check('永久删除后回收站为空', (r.json.items || []).length === 0);
  check('回收站返回保留天数', r.json.retentionDays === 30, String(r.json.retentionDays));

  r = await fetch(`${base}/js/app.js`, { headers: { 'accept-encoding': 'gzip' } });
  check('静态资源支持 gzip', r.status === 200 && r.headers.get('content-encoding') === 'gzip', String(r.status));

  const first = await fetch(`${base}/`);
  const etag = first.headers.get('etag');
  const second = await fetch(`${base}/`, { headers: { 'if-none-match': etag || '' } });
  check('静态资源命中 ETag 返回 304', Boolean(etag) && second.status === 304, `${etag} / ${second.status}`);

  r = await call('GET', '/');
  const csp = r.headers.get('content-security-policy') || '';
  check('首页带 CSP 且禁止被嵌套', r.status === 200 && csp.includes("frame-ancestors 'none'"));


  // —— WebDAV（内置，Basic 认证）——
  const davAuth = `Basic ${Buffer.from('boss@nas.local:Boss@12345').toString('base64')}`;
  const dav = (method, path, body, extra = {}) =>
    fetch(davBase + path, { method, headers: { authorization: davAuth, ...extra }, body });
  let d = await dav('OPTIONS', '/');
  check('WebDAV OPTIONS 声明 DAV 1,2', d.status === 200 && (d.headers.get('dav') || '').includes('1'), String(d.status));
  d = await fetch(davBase + '/', { method: 'PROPFIND' });
  check('WebDAV 未认证 401', d.status === 401, String(d.status));
  d = await dav('PROPFIND', '/', null, { depth: '0' });
  const davXml = await d.text();
  check('WebDAV PROPFIND 根目录', d.status === 207 && davXml.includes('<D:collection/>'), String(d.status));
  d = await dav('PUT', '/文档/dav-测试.txt', 'dav hello', { 'content-type': 'text/plain' });
  check('WebDAV PUT 新建文件', d.status === 201, String(d.status));
  d = await dav('GET', '/文档/dav-测试.txt');
  check('WebDAV GET 内容一致', d.status === 200 && (await d.text()) === 'dav hello', String(d.status));
  d = await dav('MKCOL', '/文档/dav目录');
  check('WebDAV MKCOL 建目录', d.status === 201, String(d.status));
  d = await dav('PROPFIND', '/文档', null, { depth: '1' });
  const listXml = await d.text();
  check('WebDAV 列目录含新文件', d.status === 207 && listXml.includes('dav-测试.txt'));
  d = await dav('MOVE', '/文档/dav-测试.txt', null, { destination: davBase + encodeURI('/文档/dav目录/移动后.txt') });
  check('WebDAV MOVE 改名', d.status === 201, String(d.status));
  d = await dav('GET', '/文档/dav目录/移动后.txt', null, { range: 'bytes=0-2' });
  check('WebDAV Range 206', d.status === 206 && (await d.text()) === 'dav', String(d.status));
  d = await dav('DELETE', '/文档/dav目录');
  check('WebDAV DELETE 目录', d.status === 204, String(d.status));


  // —— 公开分享链接 ——
  r = await call('POST', '/api/shares', JSON.stringify({ path: '/文档', days: 7 }), { 'content-type': 'application/json' });
  const share = r.json || {};
  check('创建免密分享', r.status === 201 && share.kind === 'folder' && Boolean(share.url), String(r.status));
  let pub = await fetch(base + share.url);
  let pubHtml = await pub.text();
  check('分享页免登录可访问', pub.status === 200 && pubHtml.includes('使用说明.txt'), String(pub.status));
  pub = await fetch(`${base}${share.url}/raw?path=${encodeURIComponent('使用说明.txt')}`);
  check('分享文件可直接下载', pub.status === 200 && (await pub.text()).includes('LynNAS 使用说明'), String(pub.status));

  r = await call('POST', '/api/shares', JSON.stringify({ path: '/文档/使用说明.txt', days: 1, password: '1234' }), { 'content-type': 'application/json' });
  const locked = r.json || {};
  check('创建带提取码分享', r.status === 201 && locked.hasPassword === true, String(r.status));
  pub = await fetch(base + locked.url);
  check('带码分享先显示提取码页', (await pub.text()).includes('提取码'), String(pub.status));
  pub = await fetch(base + locked.url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'password=9999',
  });
  check('提取码错误 401', pub.status === 401, String(pub.status));
  pub = await fetch(base + locked.url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'password=1234',
    redirect: 'manual',
  });
  const shareCookie = (pub.headers.get('set-cookie') || '').split(';')[0];
  check('提取码正确 302 并下发 cookie', pub.status === 302 && shareCookie.startsWith('lynnas_share='), String(pub.status));
  pub = await fetch(base + locked.url, { headers: { cookie: shareCookie } });
  check('带 cookie 打开分享内容', pub.status === 200 && (await pub.text()).includes('下载文件'), String(pub.status));

  r = await call('DELETE', `/api/shares?id=${encodeURIComponent(share.id)}`);
  check('取消分享', r.status === 200, String(r.status));
  pub = await fetch(base + share.url);
  check('取消后链接 404', pub.status === 404, String(pub.status));
  r = await call('DELETE', `/api/shares?id=${encodeURIComponent(locked.id)}`);

  r = await call('POST', '/api/auth/logout', '{}', { 'content-type': 'application/json' });
  check('退出登录', r.status === 200);
  r = await call('GET', '/api/auth/me');
  check('退出后 me 为空', r.json.user === null);

  // 未登录访问业务接口
  r = await call('GET', '/api/system/overview');
  check('未登录访问业务接口 401', r.status === 401, String(r.status));
} catch (error) {
  fails.push('运行异常');
  console.error(error);
} finally {
  server.kill('SIGTERM');
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n通过 ${pass} 项${fails.length ? `，失败 ${fails.length} 项：${fails.join('、')}` : '，全部通过'}`);
process.exit(fails.length ? 1 : 0);
