#!/usr/bin/env bash
# LynNAS 真机一键安装（Debian 12 / Ubuntu 22.04+，root 运行）
# 用法：sudo bash deploy/install.sh
#      sudo APP_DIR=/opt/lynnas DATA_DIR=/var/lib/lynnas PORT=3200 bash deploy/install.sh
set -euo pipefail

APP_USER="${APP_USER:-lynnas}"
APP_DIR="${APP_DIR:-/opt/lynnas}"
DATA_DIR="${DATA_DIR:-/var/lib/lynnas}"
ENV_FILE="${ENV_FILE:-/etc/lynnas/lynnas.env}"
SERVICE_FILE="/etc/systemd/system/lynnas.service"
PORT="${PORT:-3200}"
NODE_MAJOR="${NODE_MAJOR:-22}"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

log() { printf '\033[32m[LynNAS]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[LynNAS] %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "请用 root 运行：sudo bash deploy/install.sh"
[ -f "$SRC_DIR/server.js" ] || die "安装包不完整：找不到 server.js（请在解压后的目录里执行）"
command -v systemctl >/dev/null || die "需要 systemd 的系统（Debian / Ubuntu）"

if [ -f /etc/debian_version ]; then
  log "系统：$(. /etc/os-release && echo "$PRETTY_NAME")"
else
  log "警告：不是 Debian 系发行版，脚本按 apt + systemd 处理，可能失败"
fi

log "安装基础依赖"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl xz-utils tar gnupg >/dev/null

node_ok() {
  command -v node >/dev/null || return 1
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge "$NODE_MAJOR" ] 2>/dev/null
}

if node_ok; then
  log "已有 Node $(node -v)，跳过安装"
elif [ -n "${NODE_TARBALL:-}" ] && [ -f "$NODE_TARBALL" ]; then
  log "从本地包安装 Node：$NODE_TARBALL"
  mkdir -p /usr/local/lib/nodejs
  tar -xJf "$NODE_TARBALL" -C /usr/local/lib/nodejs
  NODE_HOME="$(find /usr/local/lib/nodejs -maxdepth 1 -type d -name 'node-v*' | head -n1)"
  ln -sf "$NODE_HOME/bin/node" /usr/local/bin/node
  ln -sf "$NODE_HOME/bin/npm" /usr/local/bin/npm
else
  # 用签名 APT 源，不把远端 setup 脚本直接管进 root shell。
  # apt 会校验 Release/Index 与包签名，链路被篡改时安装会失败而不是执行任意脚本。
  log "安装 Node ${NODE_MAJOR}.x（NodeSource 签名 APT 源）"
  install -d /usr/share/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor -o /usr/share/keyrings/nodesource.gpg
  echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update -qq
  apt-get install -y -qq nodejs >/dev/null
fi
node_ok || die "Node ${NODE_MAJOR}+ 安装失败；可离线下载 node-v${NODE_MAJOR}.x-linux-*.tar.xz 后用 NODE_TARBALL=路径 重跑"

if ! id "$APP_USER" >/dev/null 2>&1; then
  log "创建系统用户 $APP_USER"
  useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi

log "安装程序到 $APP_DIR"
mkdir -p "$APP_DIR" "$DATA_DIR" "$(dirname "$ENV_FILE")"
tar -C "$SRC_DIR" \
  --exclude='./data' --exclude='./node_modules' --exclude='./.git' \
  --exclude='./.env' --exclude='./dist' --exclude='./.DS_Store' \
  -cf - . | tar -C "$APP_DIR" -xf -
chown -R "$APP_USER:$APP_USER" "$DATA_DIR"
chmod 750 "$DATA_DIR"
find "$APP_DIR" -type d -exec chmod 755 {} +

if [ ! -f "$ENV_FILE" ]; then
  # 默认口令 + 对外监听会被 server.js 拒绝启动，所以这里必须落一个随机口令，
  # 不能把 Nas@12345 写进配置（旧版就是因为这个，装完服务起不来）。
  if [ -z "${ADMIN_PASSWORD:-}" ]; then
    ADMIN_PASSWORD="$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 14)"
    [ "${#ADMIN_PASSWORD}" -ge 12 ] || die "生成初始密码失败，请用 ADMIN_PASSWORD=xxx 重跑"
  fi
  log "写入配置 $ENV_FILE"
  cat > "$ENV_FILE" <<EOF
# LynNAS 配置（改完 systemctl restart lynnas 生效）
PORT=$PORT
HOST=0.0.0.0
DATA_DIR=$DATA_DIR
SNAPSHOTS_DIR=$DATA_DIR/snapshots
TRASH_DIR=$DATA_DIR/trash
# 内置 WebDAV（Windows 映射网络驱动器 / macOS Finder 直接连），不需要 Samba
WEBDAV_PORT=3201
WEBDAV_HOST=0.0.0.0
MAX_UPLOAD_MB=1024
SESSION_DAYS=7
TRASH_RETENTION_DAYS=30
ADMIN_EMAIL=admin@nas.local
ADMIN_PASSWORD=$ADMIN_PASSWORD
ADMIN_NAME=林晓
DEVICE_NAME=LynNAS 家庭存储
EOF
  chmod 640 "$ENV_FILE"
  chown root:"$APP_USER" "$ENV_FILE"
  ADMIN_PASSWORD_SHOWN="$ADMIN_PASSWORD"
else
  log "保留已有配置 $ENV_FILE"
  ADMIN_PASSWORD_SHOWN=""
fi

log "写 systemd 服务"
cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=LynNAS web NAS
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$(command -v node) --disable-warning=ExperimentalWarning server.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ReadWritePaths=$DATA_DIR
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now lynnas >/dev/null
sleep 2
systemctl is-active --quiet lynnas || { journalctl -u lynnas -n 30 --no-pager; die "服务启动失败，日志见上"; }

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
[ -n "$IP" ] || IP="<本机IP>"
if [ -n "$ADMIN_PASSWORD_SHOWN" ]; then
  log "完成。本机访问 http://$IP:$PORT"
  log "初始账号 admin@nas.local  初始密码 $ADMIN_PASSWORD_SHOWN （只显示这一次，登录后请立即改密码）"
else
  log "完成。本机访问 http://$IP:$PORT ，账号密码见 $ENV_FILE 里的 ADMIN_PASSWORD"
fi
log "数据目录 $DATA_DIR（备份它即可：nas.db + volume + trash）"
log "常用命令：systemctl status lynnas | journalctl -u lynnas -f | systemctl restart lynnas"
