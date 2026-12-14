#!/usr/bin/env bash
# 升级：用新版本目录覆盖程序文件，保留配置与数据，然后重启
# 用法：sudo bash deploy/update.sh        （在解压后的新版本目录里执行）
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/lynnas}"
DATA_DIR="${DATA_DIR:-/var/lib/lynnas}"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[ "$(id -u)" -eq 0 ] || { echo "请用 root 运行" >&2; exit 1; }
[ -f "$SRC_DIR/server.js" ] || { echo "安装包不完整" >&2; exit 1; }
[ -d "$APP_DIR" ] || { echo "未安装：$APP_DIR 不存在，请先跑 install.sh" >&2; exit 1; }

echo "先备份一份再升级："
DATA_DIR="$DATA_DIR" bash "$APP_DIR/deploy/backup.sh" || true

tar -C "$SRC_DIR" \
  --exclude='./data' --exclude='./.env' --exclude='./node_modules' --exclude='./dist' \
  -cf - . | tar -C "$APP_DIR" -xf -
find "$APP_DIR" -type d -exec chmod 755 {} +

systemctl restart lynnas
sleep 2
systemctl is-active --quiet lynnas && echo "升级完成，服务已重启" || { journalctl -u lynnas -n 30 --no-pager; exit 1; }
