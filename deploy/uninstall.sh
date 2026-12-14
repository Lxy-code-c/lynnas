#!/usr/bin/env bash
# 卸载：停服务、删 unit 与程序；数据默认保留（要一起删加 PURGE_DATA=1）
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/lynnas}"
DATA_DIR="${DATA_DIR:-/var/lib/lynnas}"
PURGE_DATA="${PURGE_DATA:-0}"

[ "$(id -u)" -eq 0 ] || { echo "请用 root 运行" >&2; exit 1; }

systemctl disable --now lynnas 2>/dev/null || true
rm -f /etc/systemd/system/lynnas.service
systemctl daemon-reload

rm -rf "$APP_DIR"
echo "已删除程序目录 $APP_DIR"

if [ "$PURGE_DATA" = "1" ]; then
  read -r -p "确认连数据一起删除（$DATA_DIR）？输入 DELETE 继续：" answer
  if [ "$answer" = "DELETE" ]; then
    rm -rf "$DATA_DIR"
    echo "数据已删除"
  else
    echo "已取消，数据保留"
  fi
else
  echo "数据保留在 $DATA_DIR（配置 /etc/lynnas/lynnas.env 也保留）"
fi
