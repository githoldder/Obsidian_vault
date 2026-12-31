#!/usr/bin/env bash
# Run as root on the Ubuntu host only during an approved change window.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
C=docker-caddy-1
F=/opt/lingobridge/docker/Caddyfile
I=/etc/caddy/Caddyfile
V=/root/cqcd-caddy-release
die() { echo "$*" >&2; exit 1; }
check_mount() {
  test -f "$F" && ! test -L "$F" || die '检查原 Caddyfile 路径'
  docker exec "$C" cat "$I" | cmp - "$F" || die '容器与磁盘配置不同，停止'
}
validate() { docker exec -i "$C" caddy validate --config - --adapter caddyfile < "$1"; }
reload() { docker exec "$C" caddy reload --config "$I" --adapter caddyfile; }
probe() {
  local p r
  for p in / /api/ /uploads/; do
    r=$(curl --noproxy '*' --max-time 8 -sS -o /dev/null -w '%{http_code}' -H "Host: $OLD" "http://127.0.0.1$p") || return 1
    case "$r" in 000|5??) echo "$p $r" >&2; return 1;; esac
    printf '%s %s\n' "$p" "$r"
  done
  curl --noproxy '*' --max-time 8 -fsS -H "Host: $OLD" http://127.0.0.1/ | sha256sum || return 1
}
restore() {
  cat "$V/before" > "$F" && docker exec "$C" cat "$I" | cmp - "$V/before" && reload
}
case "$1" in
  prepare)
    DOMAIN=$(cat vote.domain)
    OLD=$(cat lingobridge.host)
    [[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$ ]] || die '请填写实际子域名'
    [[ "$DOMAIN" != vote.example.com && "$DOMAIN" != "$OLD" && "$OLD" =~ ^[A-Za-z0-9.-]+$ ]] || die '检查新旧域名'
    check_mount
    if grep -Fq -e '# BEGIN cqcd-vote' -e "$DOMAIN" "$F"; then die '已存在相同站点或标记，停止'; fi
    docker inspect -f '{{.State.Health.Status}}' cqcd-vote-app | grep -qx healthy || die '投票容器尚未健康'
    docker exec "$C" wget -qO- http://cqcd-vote-app:3000/api/auth/me | grep -q '"authenticated":false' || die 'Caddy 无法访问投票容器'
    mkdir -m 700 "$V" || die '已有发布记录，请先人工核对，禁止覆盖旧备份'
    cp "$F" "$V/before"
    printf '%s\n' "$OLD" > "$V/old-host"
    probe > "$V/baseline"
    cat "$V/baseline"
    validate "$V/before"
    { cat "$V/before"; printf '\n\n'; sed "s/vote[.]example[.]com/$DOMAIN/g" Caddyfile.vote; } > "$V/candidate"
    validate "$V/candidate"
    diff -U0 "$V/before" "$V/candidate" || test "$?" -eq 1
    sha256sum "$V/before" "$V/candidate" "$V/old-host" "$V/baseline" vote.domain > "$V/manifest"
    echo '仅生成备份和候选文件。确认差异后再执行 apply。'
    ;;
  apply)
    sha256sum -c "$V/manifest"
    OLD=$(cat "$V/old-host")
    check_mount
    cmp "$F" "$V/before" || die '备份后原配置有变化，停止'
    probe | cmp - "$V/baseline" || die '旧站基线变化，停止'
    validate "$V/candidate"
    docker inspect -f '{{.State.Health.Status}}' cqcd-vote-app | grep -qx healthy || die '投票服务不健康'
    docker exec "$C" wget -qO- http://cqcd-vote-app:3000/api/auth/me | grep -q '"authenticated":false' || die '代理目标不可达'
    trap 'echo "加载或回归失败，尝试恢复原配置" >&2; restore || echo "自动恢复失败，请立即人工检查" >&2' EXIT
    cat "$V/candidate" > "$F"
    check_mount
    cmp "$F" "$V/candidate"
    reload
    probe | cmp - "$V/baseline"
    trap - EXIT
    echo '已重载且旧站基线一致。请继续验证证书和投票。'
    ;;
  rollback)
    sha256sum -c "$V/manifest"
    OLD=$(cat "$V/old-host")
    check_mount
    cmp "$F" "$V/candidate" || die '当前文件不同于发布版本，停止以免覆盖他人改动'
    validate "$V/before"
    restore || die '回滚失败，立即检查挂载和 Caddy 日志'
    probe | cmp - "$V/baseline" || die '已回滚，旧站基线仍不同，请检查'
    echo '已恢复原配置并通过旧站基线检查'
    ;;
  *) die 'Usage: bash caddy-vote.sh prepare|apply|rollback';;
esac
