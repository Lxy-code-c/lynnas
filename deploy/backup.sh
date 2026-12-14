#!/usr/bin/env bash
# 定时备份：数据库 + 文件卷 + 回收站，只保留最近 N 份
# 用法：sudo bash deploy/backup.sh
#      sudo BACKUP_DIR=/mnt/backup KEEP=14 bash deploy/backup.sh
# 建议 cron：0 3 * * * /opt/lynnas/deploy/backup.sh >> /var/log/lynnas-backup.log 2>&1
set -euo pipefail

DATA_DIR="${DATA_DIR:-/var/lib/lynnas}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/lynnas}"
KEEP="${KEEP:-7}"

[ -d "$DATA_DIR" ] || { echo "数据目录不存在：$DATA_DIR" >&2; exit 1; }
mkdir -p "$BACKUP_DIR"

stamp="$(date +%Y%m%d-%H%M%S)"
target="$BACKUP_DIR/lynnas-$stamp.tar.gz"
snapshot="$(mktemp -d)"
trap 'rm -rf "$snapshot"' EXIT

# 数据库优先用 sqlite3 在线备份，拿到的是一致性快照；没有就退化为拷贝文件
if [ -f "$DATA_DIR/nas.db" ]; then
  if command -v sqlite3 >/dev/null; then
    sqlite3 "$DATA_DIR/nas.db" ".backup '$snapshot/nas.db'"
  else
    cp -a "$DATA_DIR/nas.db" "$snapshot/nas.db"
  fi
fi

tar_args=(-czf "$target" -C "$snapshot" nas.db -C "$DATA_DIR" volume trash)
if [ ! -f "$snapshot/nas.db" ]; then
  tar_args=(-czf "$target" -C "$DATA_DIR" volume trash)
fi
tar "${tar_args[@]}"

echo "已备份：$target ($(du -h "$target" | cut -f1))"

# 只保留最近 KEEP 份
ls -1t "$BACKUP_DIR"/lynnas-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
