## 2.3.0 — 2026-12-16

### 新增
- **内置 WebDAV 服务**（`src/webdav.js`，`WEBDAV_PORT` 开启）：Windows 资源管理器 / macOS Finder / 电视与播放器可直接挂载，不依赖 Samba、NFS 或内核模块。
  - 支持 OPTIONS / PROPFIND（Depth 0、1）/ GET（含 Range 206）/ HEAD / PUT / MKCOL / DELETE / MOVE / COPY / LOCK / UNLOCK / PROPPATCH。
  - 与网页共用账号密码（Basic 认证），登录结果缓存 10 分钟，避免资源管理器浏览时反复 scrypt；失败按 IP 限流。
  - 所有路径经 `safePath` 限制在数据卷内，根目录禁止写操作。
- 存储管理「共享协议」新增 WebDAV 状态卡（运行中 / 关闭 / 端口），并给出 Windows 与 macOS 的连接方式。
- 安装脚本默认开启 `WEBDAV_PORT=3201`（`WEBDAV_HOST=0.0.0.0`），`WEBDAV_PORT=0` 可关闭。

### 测试
- 冒烟 53 项全部通过，新增 10 项 WebDAV 断言（未认证 401、PROPFIND、PUT/GET 一致、MKCOL、列目录、MOVE、Range 206、DELETE）。
- CI 双 Node 版本继续全绿。

## 2.2.1 — 2026-12-15

### 安全
- `safePath` 逐段 `lstat`，目录符号链接不再能绕过卷边界（例如 `外链目录 -> /etc` 后读 `/外链目录/hostname`）。
- 上传临时文件改用 `randomBytes` 唯一名，并拒绝 `.upload-` 开头的文件名，避免覆盖内部临时文件。
- 监听非回环地址且管理员仍是默认密码时拒绝启动；`ALLOW_DEFAULT_ADMIN_REMOTE=true` 可显式放行。
- `deploy/install.sh` 不再 `curl | bash` 执行远端 root 脚本，改用 NodeSource 签名 APT 源。

### 测试
- 冒烟 44 项全部通过，新增「穿过目录符号链接被拒」。
- 测试脚本用 `fileURLToPath` 处理中文路径。

## 2.2.0 — 2026-12-15

### 新增
- **应用级快照**：`src/snapshots.js` 用 `cp -al` 硬链接克隆（跨盘自动退化为完整复制），同盘秒级完成、几乎不占空间；接口 `GET/POST/DELETE /api/snapshots`、`POST /api/snapshots/restore`，还原到「原名（快照还原 时间）」新目录，不覆盖原件。
- 文件管理侧栏新增「快照」入口，右键菜单新增「创建快照」，快照列表支持还原副本与删除。
- `GET /api/system/hardware`：读取 `/proc/mdstat` 展示软 RAID 阵列状态，探测 Samba / NFS 安装与运行状态，并识别 btrfs 版本。
- 存储页新增「磁盘阵列（软 RAID）」与「共享协议」两张卡片。
- 部署脚本 `deploy/share.sh`（status / samba / nfs）与 `deploy/raid.sh`（status / create / stop），带 root 与破坏性操作确认。
- 配置项 `SNAPSHOTS_DIR`（默认 `DATA_DIR/snapshots`）。

### 测试
- 冒烟 43 项全部通过（新增快照创建 / 列表 / 还原 / 删除 5 项断言）。

# 更新记录

## 2.1.0 — 2026-12-14

**性能**
- 整卷扫描（最近改动、相册、文件/文件夹计数）加 20 秒 TTL 缓存，轮询不再每次把卷走一遍；文件增删改后立即失效。实测 `/api/system/storage` 从 64ms 降到 7ms。
- 列目录改为 16 路并发 `lstat`，大目录不再串行几百次系统调用。

**体验**
- 文件表头可排序：文件名 / 大小 / 修改时间，点一次升序、再点降序，文件夹始终在前；刷新和排序后保留已勾选项。
- 回收站顶部显示「N 天后自动清理」，不用去翻配置。

**健壮性**
- 文件系统错误不再一律 500：不存在 404、无权限 403、重名/非空 409、磁盘满 507、句柄耗尽 503。
- 登录加一层同 IP 全局限流（40 次 / 10 分钟），防止换邮箱刷接口。
- 每小时清理过期会话，`sessions` 表不会越积越大。

**测试**
- 冒烟 37 项：新增「父目录不存在返回 404」。

## 2.0.1 — 2026-12-14

**安全**
- 会话 token 在数据库里只存 sha256，库文件泄露也无法直接冒用登录态（升级后旧会话失效，重新登录一次）。
- 登录时账号不存在也执行一次 scrypt，消除用响应时间探测邮箱是否注册的侧信道。
- `/api/auth/me` 未登录时不再返回设备名等设置信息。

**CI**
- GitHub Actions 升级到 checkout@v5 / setup-node@v5，去掉 Node 20 弃用告警；Node 22/24 双版本冒烟全绿。

## 2.0.0 — 2026-12-14

**界面：对齐飞牛 fnOS 形态**
- 桌面改为左侧竖向启动栏 + 左侧两列应用图标 + 右上角 CPU/内存/存储/上下行实时状态簇，彩色流体壁纸。
- 文件管理重做成「我的文件 + 目录树 + 回收站 + 容量条」侧栏、面包屑胶囊、勾选表格、右键菜单、批量操作。
- 系统设置改成左侧分类导航 + 右侧卡片（设备信息、存储空间、主题、账号安全、关于）。
- 手机端：顶栏 + 底部 Dock，隐藏启动栏，文件页隐藏搜索框。

**功能**
- 新增回收站：删除先进 `data/trash`，可还原、彻底删除、清空；超过 `TRASH_RETENTION_DAYS`（默认 30 天）自动清理。
- 回收站与数据卷不在同一文件系统时，自动退化为复制 + 删除（EXDEV）。
- 上传并发撞名时落盘后重新取唯一名，避免相互覆盖。

**修复**
- 重命名到已存在的名字会被 `rename` 静默覆盖，现在返回 409。
- `/api/files/raw` 不再跟随符号链接，避免卷内链接读取卷外文件。
- 静态文本 gzip 结果按 ETag 缓存，重复请求不再每次压缩。

**性能**
- 静态资源全部带 ETag，命中 `If-None-Match` 返回 304；文本资源按 `Accept-Encoding` 走 gzip。

**部署**
- 新增 `deploy/install.sh`：Debian 12 / Ubuntu 一条命令装 Node 22、建用户、写 systemd、开机自启。
- 新增 `deploy/backup.sh`（sqlite3 在线备份 + 卷 + 回收站，保留 N 份）、`update.sh`、`uninstall.sh`、`nginx.conf`。
- 新增 `docs/install-debian.md`，覆盖离线装 Node、HTTPS、Samba、备份与排错。

**测试**
- 接口冒烟从 26 项扩到 36 项：回收站全链路、保留天数、重命名撞名、软链拒绝、gzip、ETag 304。
- 新增 GitHub Actions：Node 22/24 双版本跑冒烟 + 全量语法检查。
