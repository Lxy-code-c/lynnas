# 把 LynNAS 装到真机（Debian 12 / Ubuntu 22.04+）

目标：一台旧电脑 / 小主机 / 虚拟机，装完 Debian 12 minimal，跑一条命令，就得到一个开机自启、局域网可访问的 NAS 网页系统。

> 先说清楚：这套东西是**网页版 NAS 系统**，装到真机上之后，形态和日常操作跟飞牛 fnOS 很像，但内核与存储层是 Debian + 普通文件系统，不是 fnOS 的 btrfs 存储池。RAID、快照、SMB 这些要额外装系统组件，第 6 节给了做法。

## 1. 准备

- 硬件：x86_64 或 arm64，内存 ≥ 1 GB，系统盘 ≥ 8 GB；数据盘单独一块更好。
- 系统：Debian 12 minimal（或 Ubuntu 22.04/24.04），安装时勾选 SSH server，不装桌面。
- 网络：能上网（装 Node 用），或者提前下好 Node 22 的 tar.xz 离线包。
- 账号：root 或能 sudo 的账号。

装完系统先更新一次：

```bash
sudo apt update && sudo apt full-upgrade -y
sudo reboot
```

## 2. 上传安装包

在你自己电脑上（安装包 `lynnas-2.0.1.tar.gz` 与本手册同目录）：

```bash
scp lynnas-2.0.1.tar.gz 用户名@NAS的IP:/tmp/
```

到 NAS 上解压：

```bash
mkdir -p /tmp/lynnas && tar -xzf /tmp/lynnas-2.0.1.tar.gz -C /tmp/lynnas
cd /tmp/lynnas
ls    # 应该看到 server.js、deploy/、src/、public/
```

## 3. 一条命令安装

```bash
sudo bash deploy/install.sh
```

脚本会依次做这些事，全程约 1–3 分钟（取决于网速）：

1. `apt` 装 `curl xz-utils tar` 等基础依赖；
2. 检查 Node，低于 22 就从 NodeSource 装 22.x（离线环境见第 7 节）；
3. 建系统用户 `lynnas`，程序装到 `/opt/lynnas`，数据放 `/var/lib/lynnas`；
4. 写配置 `/etc/lynnas/lynnas.env`（端口、上传上限、回收站保留天数、初始账号）；
5. 写 systemd 服务 `lynnas.service`（开机自启、崩溃 3 秒重拉、只允许写数据目录）；
6. 启动并检查，失败会直接把 journal 打出来。

看到这行就成功了：

```
[LynNAS] 完成。本机访问 http://192.168.1.x:3200 ，账号 admin@nas.local / Nas@12345
```

浏览器打开这个地址，用 `admin@nas.local / Nas@12345` 登录，**第一件事去「系统设置 → 账号与安全」改密码**。

想改端口 / 换数据盘位置，安装前指定环境变量：

```bash
sudo PORT=8080 DATA_DIR=/mnt/data/lynnas bash deploy/install.sh
```

## 4. 日常运维

```bash
systemctl status lynnas      # 看状态
journalctl -u lynnas -f      # 实时日志
systemctl restart lynnas     # 改完 /etc/lynnas/lynnas.env 后重启
```

配置项在 `/etc/lynnas/lynnas.env`，改完 `systemctl restart lynnas` 生效。常用几个：

| 变量 | 说明 |
| --- | --- |
| `PORT` / `HOST` | 监听端口与地址，局域网访问保持 `0.0.0.0` |
| `DATA_DIR` | 数据根目录（库、文件卷、回收站都在里面） |
| `MAX_UPLOAD_MB` | 单文件上传上限，默认 1024 |
| `TRASH_RETENTION_DAYS` | 回收站保留天数，默认 30，`0` 表示不自动清理 |
| `TRASH_DIR` | 回收站目录，默认 `$DATA_DIR/trash` |

## 5. 备份

```bash
sudo bash /opt/lynnas/deploy/backup.sh
# 备份文件在 /var/backups/lynnas/，默认保留 7 份
```

数据库用 `sqlite3 .backup` 做一致性快照，再和 `volume/`、`trash/` 一起打包。挂 cron 每天凌晨 3 点：

```bash
sudo crontab -e
# 加一行
0 3 * * * /opt/lynnas/deploy/backup.sh >> /var/log/lynnas-backup.log 2>&1
```

恢复：停服务 → 解包覆盖 `DATA_DIR` 下的 `nas.db`、`volume`、`trash` → 起服务。

## 6. 可选：域名、HTTPS、SMB

**反向代理 + HTTPS**（家里有域名或内网 DNS 时）：

```bash
sudo apt install -y nginx
sudo cp /opt/lynnas/deploy/nginx.conf /etc/nginx/sites-available/lynnas
# 改里面的 server_name，然后
sudo ln -s /etc/nginx/sites-available/lynnas /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d nas.example.com
```

Nginx 配置里已经把 `client_max_body_size` 放到 1024m，并关掉了请求缓冲，大文件直传不会先落盘。

**SMB 共享**（电视、播放器、Windows 直接挂载）——LynNAS 本身不做协议层，用 Debian 的 Samba 指到数据卷：

```bash
sudo apt install -y samba
sudo smbpasswd -a 你的用户名
sudo nano /etc/samba/smb.conf
# 末尾加：
# [LynNAS]
#    path = /var/lib/lynnas/volume
#    browseable = yes
#    read only = no
#    valid users = 你的用户名
sudo systemctl restart smbd
```

**Docker**：`curl -fsSL https://get.docker.com | sh`，之后想跑什么容器都行；LynNAS 自己不用 Docker。

## 7. 离线 / 装不上 Node 怎么办

NodeSource 连不上时，在能上网的机器下载对应架构的包，拷到 NAS：

```bash
# x86_64 用 linux-x64，ARM 小主机用 linux-arm64
# 下载地址形如 https://nodejs.org/dist/v22.14.0/node-v22.14.0-linux-x64.tar.xz
sudo NODE_TARBALL=/tmp/node-v22.14.0-linux-x64.tar.xz bash deploy/install.sh
```

## 8. 升级与卸载

```bash
# 升级：解压新版本，进目录执行；会先自动备份再覆盖程序，数据和配置不动
sudo bash deploy/update.sh

# 卸载：默认保留数据
sudo bash /opt/lynnas/deploy/uninstall.sh
# 连数据一起删（会要求输入 DELETE 二次确认）
sudo PURGE_DATA=1 bash /opt/lynnas/deploy/uninstall.sh
```

## 9. 常见问题

| 现象 | 处理 |
| --- | --- |
| 打不开页面 | `systemctl status lynnas` 看是否 active；`ss -lntp \| grep 3200` 看端口；云主机还要开安全组 |
| 登录提示密码错误 | 初始账号只在首次建库生效。忘了密码：停服务，删掉 `DATA_DIR/nas.db` 会重置（**文件还在，但账号和设置清空**），或进库改 `users` 表 |
| 上传大文件失败 | 同时改 `MAX_UPLOAD_MB` 与 Nginx 的 `client_max_body_size`，然后重启两边 |
| 回收站越占越多 | 调小 `TRASH_RETENTION_DAYS`，或在文件管理里点「清空回收站」 |
| 换数据盘 | 停服务，把 `DATA_DIR` 整体迁到新盘挂载点，改 `lynnas.env` 的 `DATA_DIR`/`TRASH_DIR`，起服务 |
| 手机/电视访问 | 同一局域网直接输 `http://NAS的IP:3200`；外网访问请走 VPN，不要直接把 3200 暴露到公网 |

## 10. 边界（别误会）

- 这是**网页版**，装完是一台 Linux 上跑着 Node 服务，不是 fnOS 那种自带内核存储层的整机系统镜像。仓库里不提供 ISO，也不提供刷机包。
- 没有 RAID / 存储池 / 快照 / SMART 面板；要这些，用 Debian 的 `mdadm`、`smartmontools`、`btrfs` 自己组，LynNAS 只管网页层。
- 单进程 + SQLite，适合家庭、工作室、小队（几个人同时用没问题）。几十人高并发或多实例，得换 Postgres + 对象存储。
- 安全：只在局域网用；要公网访问，前置 HTTPS + 强密码，最好套一层 VPN 或 ZeroTier。
