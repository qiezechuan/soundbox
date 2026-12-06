#!/usr/bin/env bash
# 把 dist/ + server/nas-server.mjs + 运行时依赖打成飞牛 fnOS 可安装的 soundbox.fpk
#
# 用法：
#   npm run build && bash manifest/build-fpk.sh
#   bash manifest/build-fpk.sh --arch x86 --version 0.7.29
#   bash manifest/build-fpk.sh --skip-build      # dist 已是最新，跳过构建
#   bash manifest/build-fpk.sh --out /tmp/x.fpk  # 指定产物路径
#
# 产物结构（fpk = tar.gz）：
#   manifest  cmd/  config/  wizard/  ui/  ICON.PNG  ICON_256.PNG  app.tgz
#   app.tgz 解开到 /vol*/@appcenter/soundbox（TRIM_APPDEST），内含：
#   dist/  server/nas-server.mjs  node_modules/  package.json
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SHELL_DIR="${SCRIPT_DIR}/fpk"

APPNAME="soundbox"
DISPLAY_NAME="音舱"
ARCH="all"
VERSION=""
OUT_PATH=""
SKIP_BUILD=0
KEEP_STAGE=0

while [ $# -gt 0 ]; do
    case "$1" in
        --arch) ARCH="${2:-}"; shift 2 ;;
        --version) VERSION="${2:-}"; shift 2 ;;
        --out) OUT_PATH="${2:-}"; shift 2 ;;
        --skip-build) SKIP_BUILD=1; shift ;;
        --keep-stage) KEEP_STAGE=1; shift ;;
        -h|--help) sed -n '1,20p' "${BASH_SOURCE[0]}"; exit 0 ;;
        *) echo "未知参数：$1" >&2; exit 2 ;;
    esac
done

case "$ARCH" in
    x86|arm|all) ;;
    *) echo "--arch 只能是 x86 / arm / all，收到：$ARCH" >&2; exit 2 ;;
esac

log() { printf '[build-fpk] %s\n' "$*"; }
die() { printf '[build-fpk] 失败：%s\n' "$*" >&2; exit 1; }

cd "$ROOT_DIR"

# --- 版本号 ---------------------------------------------------------------
# 版本只有一个来源：package.json 的 version。前端构建期用它注入 __APP_VERSION__（见
# vite.config.ts），FPK manifest 的 version 也取它，所以帮助页里的版本号和飞牛应用中心
# 里的插件版本永远是同一个数。--version 只能与它一致，用于显式确认而不是覆盖。
PKG_VERSION="$(node -p "require('./package.json').version")"
if [ -n "$VERSION" ] && [ "$VERSION" != "$PKG_VERSION" ]; then
    die "--version ${VERSION} 与 package.json 的 ${PKG_VERSION} 不一致；版本号只在 package.json 里改，manifest 与界面都跟着它走"
fi
VERSION="$PKG_VERSION"
[ -n "$VERSION" ] || die "无法确定版本号"
log "版本 ${VERSION}，架构 ${ARCH}"

# --- 构建前端 -------------------------------------------------------------
if [ "$SKIP_BUILD" -eq 0 ]; then
    log "执行 npm run build（生成 dist/）"
    npm run build
fi
[ -f dist/index.html ] || die "dist/index.html 不存在，先执行 npm run build"

# --- 准备 stage -----------------------------------------------------------
STAGE_ROOT="${ROOT_DIR}/.fpk-build"
rm -rf "$STAGE_ROOT" 2>/dev/null || true
mkdir -p "$STAGE_ROOT"
FPK_STAGE="${STAGE_ROOT}/fpk"
APP_DIR="${STAGE_ROOT}/app"
rm -rf "$FPK_STAGE" "$APP_DIR"
mkdir -p "$FPK_STAGE" "$APP_DIR"

# --- app 内容：dist + 服务端 + 运行时依赖 + package.json -------------------
log "收集 dist/ 与 server/"
rsync -a \
    --exclude '.DS_Store' \
    --exclude '._*' \
    --exclude 'CNAME' \
    dist "$APP_DIR/"
mkdir -p "$APP_DIR/server"
# 整个 server/ 都进包：nas-server 会 import ./auth/*.mjs，只挑顶层文件会漏掉鉴权模块。
rsync -a \
    --exclude '.DS_Store' \
    --exclude '._*' \
    --exclude '*.log' \
    server "$APP_DIR/"

log "按 package-lock.json 复制运行时依赖（music-metadata 依赖闭包）"
node "${SCRIPT_DIR}/copy-runtime-deps.mjs" music-metadata "$APP_DIR/node_modules"

cat > "$APP_DIR/package.json" <<EOF
{
  "name": "${APPNAME}",
  "version": "${VERSION}",
  "private": true,
  "type": "module",
  "description": "音舱 · 本地曲库播放器（fnOS 运行时外壳）"
}
EOF

# 桌面入口声明（manifest 里 desktop_uidir=ui）以应用安装目录 TRIM_APPDEST 为基准，
# 所以 ui/ 必须同时进 app.tgz；只放 fpk 壳里会出现"装好了但桌面没有图标"。
log "把桌面入口 ui/ 一并放进 app（安装后 target/ui）"
cp -R "${SHELL_DIR}/ui" "$APP_DIR/ui"

# --- 图标 -----------------------------------------------------------------
ICON_64="${SHELL_DIR}/ui/images/icon_64.png"
ICON_256="${SHELL_DIR}/ui/images/icon_256.png"
if [ ! -f "$ICON_64" ] || [ ! -f "$ICON_256" ]; then
    if command -v sips >/dev/null 2>&1; then
        log "用 sips 从 public/icon.png 生成 64/256 图标"
        mkdir -p "$(dirname "$ICON_64")"
        sips -z 64 64 public/icon.png --out "$ICON_64" >/dev/null
        sips -z 256 256 public/icon.png --out "$ICON_256" >/dev/null
    else
        die "缺少图标：${ICON_64} / ${ICON_256}，且当前系统没有 sips"
    fi
fi
cp "$ICON_64" "${FPK_STAGE}/ICON.PNG"
cp "$ICON_256" "${FPK_STAGE}/ICON_256.PNG"

# --- app.tgz --------------------------------------------------------------
log "打包 app.tgz"
TAR_XATTR_OPTS=()
if tar --version 2>/dev/null | head -1 | grep -q 'bsdtar'; then
    TAR_XATTR_OPTS=(--no-xattrs --no-mac-metadata)
fi
COPYFILE_DISABLE=1 tar "${TAR_XATTR_OPTS[@]}" -czf "${FPK_STAGE}/app.tgz" -C "$APP_DIR" .

# --- 壳文件 ---------------------------------------------------------------
log "复制生命周期脚本与声明文件"
cp -R "${SHELL_DIR}/cmd"       "${FPK_STAGE}/cmd"
cp -R "${SHELL_DIR}/config"    "${FPK_STAGE}/config"
cp -R "${SHELL_DIR}/wizard"    "${FPK_STAGE}/wizard"
cp -R "${SHELL_DIR}/ui"        "${FPK_STAGE}/ui"
chmod 755 "${FPK_STAGE}"/cmd/*

# 去掉可能被编辑器/系统塞进来的杂项，并确保没有符号链接（fnpack / 安装器都不吃）
find "$FPK_STAGE" -name '.DS_Store' -delete 2>/dev/null || true
find "$FPK_STAGE" -name '._*' -delete 2>/dev/null || true
if find "$FPK_STAGE" -type l | grep -q .; then
    die "stage 中存在符号链接，fpk 不允许：$(find "$FPK_STAGE" -type l | tr '\n' ' ')"
fi

# --- manifest：注入版本与架构 --------------------------------------------
sed -e "s|^version=.*|version=${VERSION}|" \
    -e "s|^platform=.*|platform=${ARCH}|" \
    "${SHELL_DIR}/manifest" > "${FPK_STAGE}/manifest"

# --- 打 fpk ---------------------------------------------------------------
if [ -z "$OUT_PATH" ]; then
    OUT_PATH="${ROOT_DIR}/${APPNAME}.fpk"
fi
mkdir -p "$(dirname "$OUT_PATH")"
rm -f "$OUT_PATH"
COPYFILE_DISABLE=1 tar "${TAR_XATTR_OPTS[@]}" -czf "$OUT_PATH" -C "$FPK_STAGE" .

# --- 自检 -----------------------------------------------------------------
log "自检"
CHECK_TMP="${STAGE_ROOT}/check"
rm -rf "$CHECK_TMP"; mkdir -p "$CHECK_TMP"
tar -xzf "$OUT_PATH" -C "$CHECK_TMP"

for required in manifest app.tgz cmd/main config/privilege config/resource ui/config ICON.PNG ICON_256.PNG; do
    [ -e "${CHECK_TMP}/${required}" ] || die "fpk 缺少 ${required}"
done
[ -x "${CHECK_TMP}/cmd/main" ] || die "cmd/main 没有可执行权限"

grep -q "^appname=${APPNAME}$" "${CHECK_TMP}/manifest" || die "manifest appname 不正确"
grep -q "^version=${VERSION}$" "${CHECK_TMP}/manifest" || die "manifest version 不正确"
grep -q "^platform=${ARCH}$" "${CHECK_TMP}/manifest" || die "manifest platform 不正确"
grep -q "^install_dep_apps=nodejs_v24" "${CHECK_TMP}/manifest" || die "manifest 未声明 nodejs_v24"

APP_CHECK="${STAGE_ROOT}/check-app"
rm -rf "$APP_CHECK"; mkdir -p "$APP_CHECK"
tar -xzf "${CHECK_TMP}/app.tgz" -C "$APP_CHECK"
for required in dist/index.html server/nas-server.mjs server/auth/service.mjs server/auth/router.mjs package.json node_modules/music-metadata/package.json; do
    [ -e "${APP_CHECK}/${required}" ] || die "app.tgz 缺少 ${required}"
done

if tar -tzf "$OUT_PATH" | grep -q '\.DS_Store'; then
    die "fpk 中混入了 .DS_Store"
fi

FPK_SIZE="$(du -h "$OUT_PATH" | cut -f1)"
APP_SIZE="$(du -h "${FPK_STAGE}/app.tgz" | cut -f1)"
SHA="$(shasum -a 256 "$OUT_PATH" | cut -d' ' -f1)"

if [ "$KEEP_STAGE" -eq 0 ]; then
    rm -rf "$STAGE_ROOT"
fi

log "完成"
echo "  产物   ${OUT_PATH}"
echo "  大小   ${FPK_SIZE}（app.tgz ${APP_SIZE}）"
echo "  SHA256 ${SHA}"
echo "  依赖   nodejs_v24（安装时由应用中心自动装好）"
