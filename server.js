import { createServer } from 'node:http';
import { existsSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './src/config.js';
import { createRouter } from './src/http.js';
import { openDb, getSettings } from './src/db.js';
import { registerAuthRoutes } from './src/routes/auth.js';
import { registerFileRoutes } from './src/routes/files.js';
import { registerSystemRoutes } from './src/routes/system.js';
import { registerSettingsRoutes } from './src/routes/settings.js';
import { purgeExpiredTrash } from './src/files.js';
import { sweepSessions } from './src/auth.js';
import { verifyPassword } from './src/security.js';
import { startWebDAV } from './src/webdav.js';
import { registerShareRoutes } from './src/shares.js';
import { registerAuditRoutes, sweepAudit } from './src/audit.js';
import { registerFavoriteRoutes } from './src/favorites.js';

const db = openDb();
let webdavServer = null;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '0:0:0:0:0:0:0:1']);

/** 监听地址是不是只给本机用。空值按"绑全部网卡"处理，宁可判成对外。 */
function bindsLocalOnly(host) {
  const value = String(host || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  return LOOPBACK_HOSTS.has(value);
}

// 网页端口和 WebDAV 端口各自独立监听，任何一个是非回环地址都算"对外开放"。
// 之前只看 config.host，导致 HOST=127.0.0.1 + WEBDAV_HOST=0.0.0.0 时
// WebDAV 用默认口令对局域网开放读写（.env.example 与 deploy/install.sh 正是这么写的）。
const webdavExposed = Boolean(config.webdavPort) && !bindsLocalOnly(config.webdavHost);
if ((!bindsLocalOnly(config.host) || webdavExposed) && !config.allowDefaultAdminRemote) {
  const row = db.prepare('SELECT password_hash FROM users WHERE email = ?').get(config.adminEmail);
  if (row && verifyPassword(config.adminPassword, row.password_hash)) {
    const where = [!bindsLocalOnly(config.host) ? `HOST=${config.host}` : '', webdavExposed ? `WEBDAV_HOST=${config.webdavHost}:${config.webdavPort}` : '']
      .filter(Boolean)
      .join(' 与 ');
    throw new Error(
      `仍在用默认管理员密码，而 ${where} 会让服务对非回环地址开放，拒绝启动。` +
        '请先设置 ADMIN_PASSWORD（或在网页里改密）后重启；' +
        '只想本机用就把对应地址改成 127.0.0.1；确认风险后可用 ALLOW_DEFAULT_ADMIN_REMOTE=true 强制启动。'
    );
  }
}

/** 第一次启动铺一点演示内容，全部是真实文件，不是假数据。 */
function seedVolume() {
  const volume = config.volumeDir;
  mkdirSync(config.trashDir, { recursive: true });
  mkdirSync(config.snapshotsDir, { recursive: true });
  const folders = ['照片', '文档', '影视', '备份'];
  for (const folder of folders) mkdirSync(join(volume, folder), { recursive: true });

  const readme = join(volume, '文档', '使用说明.txt');
  if (!existsSync(readme)) {
    writeFileSync(
      readme,
      [
        'LynNAS 使用说明',
        '',
        '1. 「文件管理」里的路径就是这台设备的存储卷，上传、新建、重命名、删除都会立即写到磁盘。',
        '2. 「存储管理」显示的是真实的文件系统容量（statfs），不是你随便填的数字。',
        '3. 「资源监控」读 /proc 里的 CPU、内存、负载、网卡计数，每 2 秒刷新一次。',
        '4. 「相册」会把卷里所有图片扫出来，按时间倒序排列。',
        '',
        `路径：${volume}`,
      ].join('\n'),
      'utf8'
    );
  }

  const plan = join(volume, '影视', '片单.txt');
  if (!existsSync(plan)) writeFileSync(plan, '把电影放这个文件夹，相册和文件管理里都能直接看到。\n', 'utf8');

  const backup = join(volume, '备份', '备份说明.txt');
  if (!existsSync(backup)) {
    writeFileSync(backup, '备份目录：定时把重要资料同步到这里，再整体拷到移动硬盘即可。\n', 'utf8');
  }

  const photos = ['客厅一角.jpg', '书房桌面.jpg', '窗外夜色.jpg'];
  photos.forEach((file) => {
    const source = join(config.root, 'docs', 'demo', file);
    const target = join(volume, '照片', file);
    if (existsSync(source) && !existsSync(target)) copyFileSync(source, target);
  });
}

seedVolume();
// 启动时按保留天数清理过期回收站条目（默认 30 天，TRASH_RETENTION_DAYS=0 关闭）
purgeExpiredTrash(config.trashDir, config.trashRetentionDays).catch(() => {});
try {
  sweepAudit(db);
} catch {
  /* 日志清理失败不影响启动 */
}
setInterval(() => {
  try {
    sweepAudit(db);
  } catch {
    /* 忽略 */
  }
}, 24 * 60 * 60 * 1000).unref();
setInterval(() => {
  try {
    sweepSessions(db);
  } catch {
    /* 忽略清理失败 */
  }
}, 60 * 60 * 1000).unref();

const ctx = {
  db,
  sessionDays: config.sessionDays,
  config,
  settings: () => getSettings(db),
};

const router = createRouter({ publicDir: join(config.root, 'public'), appName: config.appName });
registerAuthRoutes(router);
registerFileRoutes(router);
registerSystemRoutes(router);
registerSettingsRoutes(router);
registerShareRoutes(router);
registerAuditRoutes(router);
registerFavoriteRoutes(router);

const server = createServer((req, res) => router.handler(req, res, ctx));

webdavServer = startWebDAV({ config, db });

server.listen(config.port, config.host, () => {
  const shown = config.host === '0.0.0.0' ? 'localhost' : config.host;
  console.log('');
  console.log(`  ${config.appName} 已启动`);
  console.log(`  ➜  访问地址: http://${shown}:${config.port}`);
  console.log(`  ➜  数据库:   ${config.dbPath}`);
  console.log(`  ➜  存储卷:   ${config.volumeDir}`);
  console.log(`  ➜  单文件上限: ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB`);
  console.log(`  ➜  管理员:   ${config.adminEmail}`);
  console.log('');
});

function shutdown(signal) {
  console.log(`\n[${signal}] 正在关闭服务...`);
  server.close(() => {
    try {
      db.close();
    } catch {
      /* 忽略 */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
