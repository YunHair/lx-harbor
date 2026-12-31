#!/bin/sh
# lx-harbor 容器入口
#
# 解决「宿主机挂载目录属于 root，容器内非 root 用户（UID 1000）无法写入」导致的启动失败：
#   - 以 root 启动时，先用 PUID/PGID（默认 1000:1000，与镜像内 node 用户一致）检查数据目录；
#     不可写就自动 chown，然后降权为 PUID:PGID 运行主进程；
#   - 若容器本身以非 root 用户启动（docker run --user ...），则不做任何修改，直接运行；
#   - 若因 cap_drop: ALL 缺少 CHOWN/SETUID/SETGID 而无法降权/修正，当前用户（root）可写时仍尝试运行并给出提示。
set -e

DATA_DIR="${DATA_DIR:-/data}"
SOURCE_DIR="${LX_SOURCE_DIR:-$DATA_DIR/sources}"
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

log() { echo "[lx-harbor] $*"; }

if [ "$(id -u)" != "0" ]; then
  exec "$@"
fi

mkdir -p "$DATA_DIR" "$SOURCE_DIR" 2>/dev/null || true

can_write_as() {
  su-exec "$PUID:$PGID" sh -c '
    for d in "$@"; do
      mkdir -p "$d" 2>/dev/null || exit 1
      touch "$d/.lxharbor-write-test" 2>/dev/null || exit 1
      rm -f "$d/.lxharbor-write-test"
    done
  ' _ "$DATA_DIR" "$SOURCE_DIR" 2>/dev/null
}

if command -v su-exec >/dev/null 2>&1 && su-exec "$PUID:$PGID" true 2>/dev/null; then
  if ! can_write_as; then
    log "数据目录对 ${PUID}:${PGID} 不可写，尝试修正属主：${DATA_DIR}"
    chown -R "$PUID:$PGID" "$DATA_DIR" 2>/dev/null || true
    if [ "$SOURCE_DIR" != "$DATA_DIR" ]; then
      case "$SOURCE_DIR" in
        "$DATA_DIR"/*) ;;
        *) chown -R "$PUID:$PGID" "$SOURCE_DIR" 2>/dev/null || true ;;
      esac
    fi
  fi
  if can_write_as; then
    exec su-exec "$PUID:$PGID" "$@"
  fi
fi

# 无法降权或修正（典型：compose 里 cap_drop: ALL 却没有加回 CHOWN/SETUID/SETGID）
if touch "$DATA_DIR/.lxharbor-write-test" 2>/dev/null; then
  rm -f "$DATA_DIR/.lxharbor-write-test"
  log "[warn] 无法切换到 ${PUID}:${PGID}，以当前用户 $(id -u):$(id -g) 运行。请在 compose 中保留 cap_add: CHOWN、SETUID、SETGID、DAC_OVERRIDE"
  exec "$@"
fi

log "启动失败：数据目录 ${DATA_DIR} 不可写，且无法自动修正属主。" >&2
log "请在宿主机执行：sudo chown -R ${PUID}:${PGID} <挂载到 ${DATA_DIR} 的目录>" >&2
log "若使用 cap_drop: ALL，请加回 cap_add: [CHOWN, SETUID, SETGID, DAC_OVERRIDE]，或设置 PUID/PGID 为目录属主。" >&2
exit 1
