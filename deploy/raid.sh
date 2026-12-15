#!/usr/bin/env bash
# LynNAS 软 RAID（mdadm）辅助脚本。真正的阵列由内核 md 驱动创建，网页只读状态。
# 用法：
#   sudo bash deploy/raid.sh status
#   sudo bash deploy/raid.sh create raid1 /dev/sdb /dev/sdc --yes
#   sudo bash deploy/raid.sh stop /dev/md0 --yes
set -euo pipefail

MODE="${1:-status}"
shift || true
LEVEL="raid1"
DEVICES=()
CONFIRM=0
for arg in "$@"; do
  case "$arg" in
    --yes) CONFIRM=1 ;;
    raid0|raid1|raid5|raid6|raid10) LEVEL="$arg" ;;
    /dev/*) DEVICES+=("$arg") ;;
    *) echo "无法识别的参数：$arg" >&2; exit 2 ;;
  esac
done

log() { printf '\033[36m[RAID]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[错误]\033[0m %s\n' "$*" >&2; exit 1; }
need_root() { [ "$(id -u)" -eq 0 ] || die "需要 root：sudo bash deploy/raid.sh $MODE"; }

case "$MODE" in
  status)
    if [ ! -r /proc/mdstat ]; then die "当前内核没有 md 模块（容器/虚拟机常见），无法建软 RAID"; fi
    log "/proc/mdstat"
    cat /proc/mdstat
    if command -v mdadm >/dev/null; then
      log "已组装阵列"
      mdadm --detail --scan || true
    else
      log "未安装 mdadm：apt-get install -y mdadm"
    fi
    ;;

  create)
    need_root
    command -v mdadm >/dev/null || die "请先安装：apt-get install -y mdadm"
    [ "${#DEVICES[@]}" -ge 2 ] || die "至少需要两块盘，例如：create raid1 /dev/sdb /dev/sdc"
    [ "$CONFIRM" -eq 1 ] || die "会清空成员盘数据，确认后加 --yes 重跑"
    for dev in "${DEVICES[@]}"; do
      [ -b "$dev" ] || die "$dev 不是块设备"
      if findmnt -S "$dev" >/dev/null 2>&1; then die "$dev 正在挂载，先卸载"; fi
    done
    NAME="/dev/md0"
    [ -e "$NAME" ] && die "$NAME 已存在，先 stop 或换名"
    log "创建 $LEVEL，成员：${DEVICES[*]}"
    mdadm --create "$NAME" --level="$LEVEL" --raid-devices="${#DEVICES[@]}" "${DEVICES[@]}"
    log "阵列已创建。格式化和挂载（示例，二选一）："
    log "  mkfs.btrfs $NAME && mount $NAME /var/lib/lynnas/volume"
    log "  mkfs.ext4  $NAME && mount $NAME /var/lib/lynnas/volume"
    log "持久化：mdadm --detail --scan >> /etc/mdadm/mdadm.conf && update-initramfs -u"
    ;;

  stop)
    need_root
    TARGET="${DEVICES[0]:-}"
    [ -n "$TARGET" ] || die "用法：stop /dev/md0 --yes"
    [ "$CONFIRM" -eq 1 ] || die "停止阵列前请先卸载，确认后加 --yes"
    mdadm --stop "$TARGET"
    log "已停止 $TARGET"
    ;;

  *)
    die "未知模式：$MODE（status / create / stop）"
    ;;
esac
