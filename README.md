# LynNAS · 网页版家庭 NAS 系统

![CI](https://github.com/Lxy-code-c/lynnas/actions/workflows/ci.yml/badge.svg)

照飞牛 fnOS 的形态做的 NAS 桌面：左侧竖向启动栏、桌面左侧两列应用图标、右上角实时资源状态簇、彩色流体壁纸；文件管理是「我的文件 + 目录树 + 回收站」侧栏加勾选表格，系统设置是左分类导航 + 右侧卡片。六个应用跑在同一个页面里，数据全部来自真实文件系统和 `/proc`，没有一条假数据。

- 技术栈：Node.js ≥ 22（`node:http` + `node:sqlite`）+ 原生 ES Modules + 手写 CSS/SVG，**不装任何 npm 包**，没有构建步骤。
- 启动：`bash run.sh`，默认 `http://127.0.0.1:3200`。
- 演示账号：`admin@nas.local / Nas@12345`（首次建库时写入，可用环境变量覆盖）。

## 能做的事

| 应用 | 真实能力 |
| --- | --- |
| 桌面 | 左侧启动栏（6 应用 + 通知铃 + 主题切换 + 头像菜单）、两列桌面图标、右上角 CPU/内存/存储/上下行实时状态（4 秒轮询）、彩色流体壁纸；窗口可拖拽/最大化，手机端自动切成顶栏 + 底部 Dock |
| 概览 | CPU / 内存 / 存储环形图（3 秒轮询）、上下行速率、系统信息（主机名、内核、架构、Node 版本、时区）、最近改动文件，点条目直接跳到文件管理对应目录 |
| 文件管理 | 侧栏「我的文件 + 目录树 + 回收站 + 容量条」；后退/前进/刷新 + 面包屑；搜索当前目录；表头按名称/大小/时间排序（升降切换，文件夹置顶）；勾选后批量下载/删除；表格与右键菜单（下载、预览、复制路径、创建快照、重命名、移入回收站）；新建文件夹、上传（拖拽或点选，真实进度）；同名自动编号 `xxx (1)`；图片灯箱预览左右翻页；服务端支持 Range 断点续传 |
| 快照 | 侧栏「快照」入口 + 右键「创建快照」；同盘走 `cp -al` 硬链接，秒级完成、几乎不占空间（跨盘自动退化为完整复制）；还原生成「原名（快照还原 时间）」新目录，不覆盖原件；可单个删除。接口见下表，手机端用顶部分段导航进入 |
| 回收站 | 删除默认移入回收站（保留原路径与删除时间），可单个还原、彻底删除或清空；还原时自动避让重名；`DELETE /api/files?permanent=1` 可跳过回收站直接删；超过 `TRASH_RETENTION_DAYS`（默认 30 天）的条目在启动和打开回收站时自动清理，设 0 关闭 |
| 相册 | 递归扫描数据卷里的图片（最多 240 张），缩略图网格 + 全屏灯箱，键盘 ← → 切换 |
| 存储管理 | 数据卷容量与占用（来自 `statfs`）、文件/文件夹计数、照片数；列出真实物理磁盘（`/proc/mounts` + `statfs`），系统盘单独标注；「磁盘阵列」读取 `/proc/mdstat` 展示软 RAID 状态，「共享协议」探测 Samba / NFS 安装与运行状态，并给出对应部署脚本 |
| 全盘搜索 | 顶部搜索框输入后按回车，按文件名扫描整个数据卷（最多 3 万条目、14 层深），结果可继续按类型筛选；目录结果直接点开 |
| 收藏与最近 | 右键「收藏」把常用文件钉在侧栏；「最近」按修改时间列出全卷最近 50 个文件，跨文件夹找回刚放进去的东西 |
| 批量操作 | 勾选多项后统一打包下载（流式 ZIP，不落临时文件）、移动到指定目录、移入回收站；同名自动加 `(1)`，单项失败不影响其余 |
| 预览与校验 | 文本/代码/日志直接弹窗预览（最多 200 KB），图片走相册预览；任意文件可算 SHA-256，备份后对一下就知道有没有传坏 |
| 文件夹上传 | 工具栏选整个文件夹，保留原有层级自动建目录再逐个上传，浏览器端显示每个文件的进度 |
| 分享链接 | 文件/文件夹右键「创建分享」：可选 1/7/30 天或永久，可设 4–32 位提取码；访客免登录打开 `/s/<token>`，支持文件夹逐级浏览、图片内联预览、视频 Range 拖动、单文件下载；侧栏「分享」可查访问次数与取消；提取码错误按 IP 限流，路径锁在分享目录内 |
| 审计与设备 | 登录、上传、删除、分享、改密、下线设备全部留痕，保留 90 天；设置里能看到每台登录设备的 IP、最近活跃时间，可单独下线或一键退出其他设备；同一浏览器重复登录只保留最新会话 |
| 共享 | 内置 WebDAV（`WEBDAV_PORT` 开启，默认安装即开 3201）：Windows 映射网络驱动器、macOS Finder、电视/播放器可直接挂载；支持列目录、上传、下载、改名、删除、Range；账号与网页登录同一套，路径锁在数据卷内 |
| 资源监控 | CPU 总体 + 每核占用、内存明细（含缓存/缓冲、Swap）、负载 1/5/15 分钟、运行时长、网络累计收发，2 秒刷新并画 sparkline |
| 系统设置 | 左侧分类导航：设备信息（设备名、卷名、说明）、存储空间、外观主题（浅色/深色/跟随系统）、账号与安全（改密后踢掉其他会话）、关于本机；右侧卡片式排版 |

系统级细节：登录限流（10 分钟 8 次失败即拒绝）、会话 cookie `HttpOnly + SameSite=Lax`、静态资源路径穿越防护、上传大小限制（默认 1024 MB）、文件名清洗、CSP 与 `X-Frame-Options: DENY`、所有文件操作锁在数据卷目录内（逐段拒绝 `../` 与目录符号链接逃逸）。网页端口或 WebDAV 端口任一监听非回环地址时，如果管理员仍是默认密码，服务会直接拒绝启动（`deploy/install.sh` 会自动生成随机初始密码并只打印一次）；先设置 `ADMIN_PASSWORD` 或登录改密，确需带默认密码演示才设 `ALLOW_DEFAULT_ADMIN_REMOTE=true`。

静态资源做了两层优化：文本类资源（html/css/js/json/svg/txt，>1KB）按 `Accept-Encoding` 走 gzip，压缩结果按 ETag 缓存在内存；所有静态文件带 `ETag`，命中 `If-None-Match` 直接回 304，弱网和反复刷新都省流量。目录扫描（最近改动、相册、计数）带 20 秒缓存，文件变更即失效。

## 快速开始

```bash
cd flynas
bash run.sh              # 只监听 127.0.0.1:3200
bash run.sh lan          # HOST=0.0.0.0，局域网内其他设备可访问
```

首次启动会自动建库、建管理员、创建数据卷与回收站目录，并放入四个种子文件夹（照片 / 文档 / 影视 / 备份）和三张演示照片。

想改端口、账号、上传上限：`cp .env.example .env` 后编辑。全部配置项：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | 3200 | 监听端口 |
| `HOST` | 127.0.0.1 | 局域网访问改 `0.0.0.0` |
| `DATA_DIR` | `data` | 数据库、数据卷、回收站的根目录 |
| `DB_PATH` | `data/nas.db` | SQLite 文件位置 |
| `VOLUME_DIR` | `data/volume` | 文件实际存放目录 |
| `TRASH_DIR` | `data/trash` | 回收站目录，备份时要一起备 |
| `TRASH_RETENTION_DAYS` | 30 | 回收站保留天数，0 表示不自动清理 |
| `MAX_UPLOAD_MB` | 1024 | 单文件上传上限 |
| `SESSION_DAYS` | 7 | 会话有效期 |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | `admin@nas.local` / `Nas@12345` / 林晓 | 仅首次建库时生效 |
| `DEVICE_NAME` | LynNAS 家庭存储 | 首屏设备名默认值 |

## 目录结构

```
flynas/
├── server.js              入口：建库、种子数据、启动、优雅关闭
├── src/
│   ├── http.js            路由、静态服务（gzip + ETag）、CSP、HttpError、sendJson
│   ├── security.js        scrypt 密码哈希、会话 token、登录限流
│   ├── auth.js            会话校验中间件
│   ├── validate.js        参数校验
│   ├── config.js          环境变量与路径
│   ├── db.js              users / sessions / settings 三张表
│   ├── system.js          /proc 采样：CPU、内存、网络、磁盘、负载
│   ├── files.js           沙箱路径、列目录、重命名、删除、回收站、流式上传
│   └── routes/            auth / files / system / settings
├── public/
│   ├── index.html         登录 + 桌面两个根节点
│   ├── css/tokens.css     亮/暗色变量
│   ├── css/app.css        桌面外壳、窗口、各应用样式
│   └── js/                api / ui / desktop / app + apps/*.js
├── scripts/smoke.mjs      接口冒烟（临时库 + 随机端口，87 项）
├── deploy/                真机部署：install.sh（一键装）、backup.sh、update.sh、uninstall.sh、nginx.conf
├── docs/deploy.md         局域网、systemd、Nginx、备份、真机说明
├── docs/install-debian.md 装到真机的完整步骤（Debian 12 一条命令）
└── docs/screenshots/      验收截图
```

## 接口一览

```
POST /api/auth/login        { email, password }
POST /api/auth/logout
GET  /api/auth/me
PATCH /api/auth/profile     { name }
POST /api/auth/password     { current, next }

GET  /api/files?path=/                  列目录（含面包屑）
POST /api/files/folder                  { path, name }
PATCH /api/files/rename                 { path, name }
DELETE /api/files?path=                 移入回收站（&permanent=1 直接删除）
POST /api/files/upload?path=&name=      流式上传（同名自动编号）
GET  /api/files/raw?path=&download=1    读取文件，支持 Range
GET  /api/files/search?q=&type=&limit=  全盘按文件名搜索
GET  /api/files/text?path=              文本预览（≤2 MB，返回前 200 KB）
GET  /api/files/checksum?path=          SHA-256 校验和
POST /api/files/batch                   { action: trash|delete|move, paths, target }
GET  /api/files/zip?path=a&path=b       流式打包下载（store，无临时文件）
POST /api/files/zip                     表单提交 path 多项，批量下载不撑 URL

GET  /api/favorites                     收藏列表
POST /api/favorites                     { path }
DELETE /api/favorites?path=
GET  /api/sessions                      登录设备（标记 current）
DELETE /api/sessions?id= | ?others=1    下线设备 / 退出其他设备
GET  /api/audit?limit=&action=          审计日志（管理员）
GET  /api/health                        健康检查（免登录，给反代/监控用）

POST /api/shares                        { path, days, password } 创建分享
GET  /api/shares                        分享列表（含访问次数）
DELETE /api/shares?id=                  取消分享

GET  /api/snapshots                      快照列表
POST /api/snapshots                     { path, label } 创建
POST /api/snapshots/restore             { id } 还原到新目录
DELETE /api/snapshots?id=               删除快照

GET  /api/trash                         回收站列表
POST /api/trash/restore                 { id }
DELETE /api/trash?id=                   彻底删除一项；不带 id 即清空

GET  /api/system/overview                CPU/内存/网络/负载/运行时长
GET  /api/system/storage                 数据卷 + 物理磁盘
GET  /api/system/activity                最近改动
GET  /api/system/hardware               软 RAID 阵列 / Samba·NFS 状态
GET  /api/media/photos                   相册扫描
GET  /api/settings                       设备名与卷信息
PATCH /api/settings                      仅管理员
```

独立端口（不走 /api）：

```
WEBDAV  http://<主机>:3201              Basic 认证，账号同网页登录
        PROPFIND / GET / PUT / MKCOL / MOVE / DELETE / LOCK

公开分享（免登录）：
/s/<token>                              分享页（文件夹可浏览，文件可直接下载）
/s/<token>/raw?path=&inline=1           原始文件（支持 Range）
```

## 自测

```bash
bash scripts/smoke.sh                     # 87 项接口冒烟，全绿
python3 <全栈网页工坊>/scripts/audit.py .  # 静态体检：0 error
```

冒烟覆盖：未登录拦截、错误密码、限流前置、登录态、总览字段、存储容量与类型统计、相册扫描、建夹/父目录缺失 404/重名 409、上传/同名改名/回读一致、Range 206、路径穿越拒绝、重命名、改设备名、最近改动与最近列表、改密校验、删除→回收站、还原、永久删除、清空、快照创建/列表/还原/删除、WebDAV 未认证/列目录/上传/改名/Range/删除、分享免密访问/带码分享/取消后 404、分享打包、全盘搜索与类型筛选、收藏增删、文本预览与二进制拒绝、SHA-256、批量移动/删除、流式 ZIP 结构与中文名、健康检查、设备列表与当前会话保护、审计日志、gzip、ETag 304、CSP 与反嵌套头、退出登录。

## 装到真机

```bash
tar -xzf lynnas-2.0.1.tar.gz -C /tmp/lynnas && cd /tmp/lynnas
sudo bash deploy/install.sh
```

脚本会装 Node 22、建 `lynnas` 用户、把程序放 `/opt/lynnas`、数据放 `/var/lib/lynnas`、写好 systemd 开机自启，跑完直接输出访问地址。详见 `docs/install-debian.md`（含 HTTPS、Samba、备份、离线装 Node、排错）。

## 和真 fnOS 的距离（重要）

- **形态一样，底层不是一回事。** 页面上看到的是 fnOS 的壳（启动栏、桌面图标、状态簇、表格化文件管理、左导航设置），底层是 Node 单进程 + SQLite + 本地目录，不是 Debian 内核加自研存储层。真 fnOS 的 btrfs 存储池、RAID、快照、SMB/NFS、Docker 应用中心都要内核和原生依赖，这一套做不了，也没假装做。
- **这是网页版 NAS 系统，不是可安装的 ISO / 可引导操作系统。** 想要「开机即 NAS」，按 `docs/deploy.md` 的「装到真机」一节，用 Debian 12 装好再把服务挂成开机自启，体验与这里一致。
- **快照是「应用级」不是「存储级」**：用硬链接克隆目录，同盘秒级、省空间，但只保证本系统写入方式（临时文件 + rename）下的安全；真 btrfs 子卷快照需要文件系统支持，见 `docs/deploy.md`。
- **WebDAV 是普通 HTTP Basic**：明文 HTTP 下密码可被同网段嗅探，公网使用请套 Nginx HTTPS（见 `docs/deploy.md`）。
- **RAID 与 SMB/NFS 只做到「状态 + 脚本」**：网页读取 `/proc/mdstat`、探测服务状态，实际建阵列/开共享由 `deploy/raid.sh`、`deploy/share.sh` 在系统层执行；容器或普通 VPS 内核没开 md 时网页会直接说明，不会假装有阵列。
- **没有做的事**：SFTP、SMART 健康、Docker 应用中心、影视刮削与转码、用户组与多用户隔离、缩略图预生成与视频转码。回收站已做，含到期自动清理（`TRASH_RETENTION_DAYS`）。
- **单进程 SQLite**：适合家庭与小队内使用。要多实例/公网高并发，得换 Postgres + 对象存储。
- 资源监控读的是运行这台服务的机器的 `/proc`，存储容量来自 `statfs`，都不是写死的数字；换机器数字就跟着变。
