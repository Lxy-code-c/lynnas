# LynNAS 部署手册

从「本机跑起来」到「家里其他设备随时能打开」，按需要挑章节看。

## 零、最快路径

在 Debian 12 / Ubuntu 上，解压安装包后一条命令搞定（装 Node 22、建用户、写 systemd、开机自启）：

```bash
sudo bash deploy/install.sh
```

完整步骤、离线装 Node、HTTPS、Samba、备份与排错见 `docs/install-debian.md`。下面是手工部署与调优细节。

## 一、本机试跑

```bash
cd flynas
bash run.sh
# 浏览器打开 http://127.0.0.1:3200
# 账号 admin@nas.local / Nas@12345
```

停止：`Ctrl+C`（服务会关闭数据库连接再退出）。后台跑：

```bash
nohup bash run.sh > /tmp/flynas.log 2>&1 &
```

## 二、局域网访问

1. 改监听地址：`bash run.sh lan`，或写进 `.env`：`HOST=0.0.0.0`。
2. 查本机 IP：Linux `ip -4 addr`，macOS `ipconfig getifaddr en0`。
3. 手机/平板/电视浏览器打开 `http://<那个IP>:3200`。
4. 打不开的排查顺序：防火墙放行 3200（`sudo ufw allow 3200/tcp`）→ 确认在同一个网段 → 路由器是否开了「AP 隔离」。

安全提醒：`0.0.0.0` 意味着同一网络里任何人访问到这个地址都会看到登录页，务必先改掉默认密码。

## 三、开机自启（systemd）

假设项目放在 `/opt/flynas`，Node 在 `/usr/bin/node`：

```ini
# /etc/systemd/system/lynnas.service
[Unit]
Description=LynNAS home NAS
After=network.target

[Service]
Type=simple
User=nas
WorkingDirectory=/opt/flynas
Environment=HOST=0.0.0.0
Environment=PORT=3200
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server.js
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now lynnas
sudo systemctl status lynnas       # 看状态
journalctl -u lynnas -f            # 看日志
```

首次用 `nas` 用户启动前，确认它对 `/opt/flynas/data` 有读写权限，否则建库会失败。

## 四、Nginx 反代 + HTTPS（想用域名访问时）

```nginx
server {
    listen 443 ssl http2;
    server_name nas.example.com;

    ssl_certificate     /etc/letsencrypt/live/nas.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/nas.example.com/privkey.pem;

    client_max_body_size 1100m;   # 要大于 MAX_UPLOAD_MB，否则大文件被网关拦掉

    location / {
        proxy_pass http://127.0.0.1:3200;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;   # 上传走流式，别让 Nginx 先落盘
        proxy_read_timeout 300s;
    }
}
```

服务本身已经带了 CSP、`X-Frame-Options: DENY`、`nosniff`，不需要在 Nginx 里重复加。

## 五、数据放在哪、怎么备份

- 数据库：`data/nas.db`（SQLite，含账号、会话、设备名）。
- 文件：`data/volume/`，所有上传与种子文件夹都在这里。
- 回收站：`data/trash/`，删除的文件暂存在这里（界面里可还原或彻底删除），备份时别漏。
- 想换盘：把 `data/volume` 挂成外接盘或 NAS 共享目录的挂载点（见下一节），数据库留在系统盘。

备份（停服务后打包，或直接热备这三个路径）：

```bash
systemctl stop lynnas
tar czf ~/lynnas-backup-$(date +%F).tar.gz -C /opt/flynas data
systemctl start lynnas
```

要定时备份就加一条 cron：

```cron
30 3 * * * tar czf /mnt/backup/lynnas-$(date +\%F).tar.gz -C /opt/flynas data
```

## 六、把外接硬盘 / 群晖共享当数据卷

数据卷就是一个普通目录，先挂载再启动即可：

```bash
# 本机第二块硬盘
sudo mkdir -p /mnt/disk2 && sudo mount /dev/sdb1 /mnt/disk2
# 写进 /etc/fstab 让它开机自动挂：/dev/sdb1 /mnt/disk2 ext4 defaults 0 2

# 挂群晖/威联通的 NFS 共享
sudo mount -t nfs 192.168.1.10:/volume1/nas /mnt/disk2

# 挂 SMB 共享
sudo mount -t cifs //192.168.1.10/nas /mnt/disk2 -o username=user,uid=nas,gid=nas
```

然后在 `.env` 里把数据根目录指过去：

```
DATA_DIR=/mnt/disk2/lynnas
```

`DATA_DIR` 同时决定数据库和卷的位置（`$DATA_DIR/nas.db`、`$DATA_DIR/volume`）。注意别用软链接替换 `data/volume`——沙箱会校验真实路径，符号链接会被当成越权而拒绝。要挪就整体挪 `DATA_DIR`，然后重启服务。

## 七、装到真机（做出「开机就是 NAS」的体验）

本项目是网页应用，**不是可引导的 ISO 镜像**。想要真机开箱即用：

1. 装 Debian 12 minimal（或 Ubuntu Server 24.04），只勾 SSH。
2. 装 Node 22：`curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs`。
3. 把 `flynas/` 拷到 `/opt/flynas`，按第三节配 systemd。
4. 想要「开机免登录直接进桌面」：把浏览器设成 kiosk 全屏启动（`chromium --kiosk http://127.0.0.1:3200`），配一个自动登录的桌面会话；或者干脆只用手机/平板访问，机器本体做无头服务器。
5. 需要 SMB/SFTP 给电视和播放器用，就在 Debian 上装 `samba` / `openssh-server`，共享目录指到 `data/volume`，这套网页系统不负责协议层。

## 八、能力边界（别踩坑）

| 想做的事 | 现状 |
| --- | --- |
| 多人分权（每人只能看自己的文件夹） | 未做。当前是单管理员 + 全员可见 |
| 回收站 / 快照 | 已做。回收站 30 天自动清理；快照是应用级硬链接，不是 btrfs 子卷 |
| 存储级快照 / 历史版本 | 未做。需要 btrfs 子卷或 snapper，见第九节 |
| RAID / 存储池 | 内核层用 `deploy/raid.sh` 建 md 阵列；网页只读展示状态，不做在线扩容与重建按钮 |
| SMART 健康 | 未做。用 `smartctl -a /dev/sdX` |
| SMB / NFS | 用 `deploy/share.sh` 在系统层装服务并导出数据卷；网页只显示运行状态 |
| WebDAV | 已内置（第九节 9.4），不依赖 Samba，安装默认开 3201 端口 |
| 公开分享链接 | 已做。文件/文件夹可生成带有效期与提取码的 `/s/<token>` 链接，访客免登录；文件夹支持打包下载 |
| 全盘搜索 / 收藏 / 最近 | 已做。按文件名扫卷，收藏与最近列表存在 SQLite，换设备登录也在 |
| 审计日志 / 登录设备 | 已做。关键操作保留 90 天，可查看 IP 与活跃时间、单独下线设备 |
| 健康检查 | `GET /api/health`，免登录，适合 Nginx upstream 检查和 Uptime 监控 |
| 视频在线播放/转码、影视刮削 | 未做。视频点开是下载 |
| 手机 App、WebDAV、SFTP | 未做 |
| 单文件 > `MAX_UPLOAD_MB` | 会被拒。想传超大文件先调大，并同步放宽 Nginx `client_max_body_size` |
| 多实例 / 公网高并发 | 不合适。SQLite 单文件 + 本地磁盘，换 Postgres 与对象存储才行 |

## 九、快照、软 RAID、SMB/NFS 与 WebDAV

### 9.1 应用级快照

文件管理侧栏「快照」，或在任意文件/文件夹右键「创建快照」。实现是 `cp -al` 硬链接克隆，同盘几乎瞬间完成且不额外占空间；数据卷在另一块盘时自动退化为完整复制（慢、占空间）。还原会生成 `原名（快照还原 202612152030）` 新目录，不会覆盖当前文件。快照目录默认 `DATA_DIR/snapshots`，可用 `SNAPSHOTS_DIR` 改。

> 这不是 btrfs 子卷快照。想要存储级快照，把数据卷放在 btrfs 上，用 `btrfs subvolume snapshot` 或 `snapper`；两者可以并存。

### 9.2 软 RAID（mdadm）

```bash
sudo bash deploy/raid.sh status                          # 看 /proc/mdstat 与已组装阵列
sudo bash deploy/raid.sh create raid1 /dev/sdb /dev/sdc --yes
sudo mkfs.btrfs /dev/md0
sudo mount /dev/md0 /var/lib/lynnas/volume
sudo mdadm --detail --scan >> /etc/mdadm/mdadm.conf && sudo update-initramfs -u
```

`create` 会清空成员盘，必须带 `--yes`；成员盘已挂载会被拒绝。网页「存储管理 → 磁盘阵列」只读展示阵列等级、成员盘与降级状态，状态来自内核，不是伪造的。

### 9.3 SMB / NFS

```bash
sudo bash deploy/share.sh status        # 看服务是否安装/运行
sudo bash deploy/share.sh samba LynNAS  # 装 Samba，导出数据卷，建 nas 账号（会提示设密码）
sudo bash deploy/share.sh nfs           # 装 NFS，导出到 192.168.0.0/16 与 10.0.0.0/8
```

- Windows：资源管理器输入 `\\<NAS的IP>\LynNAS`，账号 `nas`。
- Linux/macOS：`sudo mount -t nfs <NAS的IP>:/var/lib/lynnas/volume /mnt/lynnas`。
- 脚本只改自己写入的配置段，改前会备份 `smb.conf` / `exports`。

网页「共享协议」卡片读的是 `systemctl is-active smbd/nfs-server` 与配置文件是否存在；显示「未安装」就说明还没跑上面的脚本。

### 9.4 内置 WebDAV（推荐先用这个）

不用装 Samba，也不用内核模块。`.env` 里：

```ini
WEBDAV_PORT=3201
WEBDAV_HOST=0.0.0.0   # 只给本机用写 127.0.0.1
```

重启 `systemctl restart lynnas`，然后用网页同一套账号密码连接：

- **Windows**：此电脑 → 映射网络驱动器 → 文件夹填 `http://<NAS的IP>:3201`，勾选「使用其他凭据」，账号填 `admin@nas.local`。
- **macOS**：Finder → 前往 → 连接服务器 → `http://<NAS的IP>:3201`。
- **电视 / Kodi / Infuse**：添加 WebDAV 源，地址同上。
- **命令行自测**：`curl -u admin@nas.local:密码 -X PROPFIND -H 'Depth: 1' http://127.0.0.1:3201/`

支持列目录、下载（含 Range 拖动进度）、上传、新建目录、改名、删除、复制。`WEBDAV_PORT=0` 关闭。

> 安全：WebDAV 用 HTTP Basic，明文 HTTP 只适合内网。要从公网访问，前面套 Nginx + HTTPS（第四节），只反代 `/` 即可；或只开 WireGuard/Tailscale 内网穿透。
