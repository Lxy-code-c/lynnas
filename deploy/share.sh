#!/usr/bin/env bash
# LynNAS 共享协议一键配置：Samba（给 Windows/macOS）或 NFS（给 Linux）
# 用法：
#   sudo bash deploy/share.sh status
#   sudo bash deploy/share.sh samba [共享名]
#   sudo bash deploy/share.sh nfs
set -euo pipefail

MODE="${1:-status}"
SHARE_NAME="${2:-LynNAS}"
DATA_DIR="${DATA_DIR:-/var/lib/lynnas}"
VOLUME_DIR="${VOLUME_DIR:-$DATA_DIR/volume}"
APP_USER="${APP_USER:-lynnas}"
SMB_USER="${SMB_USER:-nas}"

log() { printf '\033[36m[共享]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[错误]\033[0m %s\n' "$*" >&2; exit 1; }

need_root() {
  [ "$(id -u)" -eq 0 ] || die "需要 root：sudo bash deploy/share.sh ${MODE}"
}

case "$MODE" in
  status)
    log "数据卷：$VOLUME_DIR"
    for unit in smbd nmbd nfs-server; do
      if systemctl list-unit-files 2>/dev/null | grep -q "^${unit}"; then
        printf '  %-11s %s\n' "$unit" "$(systemctl is-active "$unit" 2>/dev/null || true)"
      fi
    done
    [ -f /etc/samba/smb.conf ] && log "Samba 配置：/etc/samba/smb.conf" || log "Samba 未安装"
    [ -f /etc/exports ] && { log "NFS 导出："; grep -v '^#' /etc/exports || true; } || log "NFS 未安装"
    ;;

  samba)
    need_root
    command -v apt-get >/dev/null || die "仅支持 Debian/Ubuntu"
    log "安装 Samba…"
    DEBIAN_FRONTEND=noninteractive apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq samba
    [ -d "$VOLUME_DIR" ] || die "数据卷不存在：$VOLUME_DIR"
    chown -R "$APP_USER:$APP_USER" "$VOLUME_DIR" 2>/dev/null || true

    if ! grep -q "^\[$SHARE_NAME\]" /etc/samba/smb.conf; then
      cp /etc/samba/smb.conf "/etc/samba/smb.conf.bak.$(date +%Y%m%d%H%M%S)"
      cat >> /etc/samba/smb.conf <<CONF

[$SHARE_NAME]
   comment = LynNAS 数据卷
   path = $VOLUME_DIR
   browseable = yes
   read only = no
   create mask = 0660
   directory mask = 0770
   valid users = $SMB_USER
   force user = $APP_USER
CONF
      log "已写入共享 [$SHARE_NAME] → $VOLUME_DIR"
    else
      log "共享 [$SHARE_NAME] 已存在，跳过写入"
    fi

    if ! pdbedit -L 2>/dev/null | cut -d: -f1 | grep -qx "$SMB_USER"; then
      log "创建 Samba 账号 $SMB_USER（接下来输入两次密码）"
      smbpasswd -a "$SMB_USER"
    else
      log "Samba 账号 $SMB_USER 已存在"
    fi
    systemctl enable --now smbd nmbd >/dev/null 2>&1 || systemctl restart smbd
    log "完成。Windows 资源管理器地址栏输入：\\\\<本机IP>\\$SHARE_NAME"
    log "账号：$SMB_USER（密码为你刚设置的）"
    ;;

  nfs)
    need_root
    command -v apt-get >/dev/null || die "仅支持 Debian/Ubuntu"
    log "安装 NFS 服务端…"
    DEBIAN_FRONTEND=noninteractive apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nfs-kernel-server
    [ -d "$VOLUME_DIR" ] || die "数据卷不存在：$VOLUME_DIR"
    UID_NUM="$(id -u "$APP_USER" 2>/dev/null || echo 1000)"
    GID_NUM="$(id -g "$APP_USER" 2>/dev/null || echo 1000)"
    LINE="$VOLUME_DIR 192.168.0.0/16(rw,sync,no_subtree_check,all_squash,anonuid=$UID_NUM,anongid=$GID_NUM) 10.0.0.0/8(rw,sync,no_subtree_check,all_squash,anonuid=$UID_NUM,anongid=$GID_NUM)"
    if ! grep -qF "$VOLUME_DIR 192.168.0.0/16" /etc/exports 2>/dev/null; then
      cp /etc/exports "/etc/exports.bak.$(date +%Y%m%d%H%M%S)" 2>/dev/null || true
      echo "$LINE" >> /etc/exports
      log "已追加导出：$VOLUME_DIR（内网 / 私有网段可读写）"
    else
      log "导出规则已存在，跳过"
    fi
    exportfs -ra
    systemctl enable --now nfs-server >/dev/null 2>&1 || systemctl restart nfs-server
    log "完成。Linux/macOS 挂载：sudo mount -t nfs <本机IP>:$VOLUME_DIR /mnt/lynnas"
    ;;

  *)
    die "未知模式：$MODE（可用：status / samba / nfs）"
    ;;
esac
