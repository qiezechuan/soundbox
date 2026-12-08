#!/usr/bin/env bash
# 用飞牛官方 fnpack 把音悦打成 .fpk（官方目录树 + 官方签名，可直接上架开发者中心）
#
# 用法：
#   npm run build && bash manifest/build-fpk.sh
#   bash manifest/build-fpk.sh --skip-build
#   bash manifest/build-fpk.sh --arch arm --out ./dist-fpk/soundbox-arm.fpk
#   bash manifest/build-fpk.sh --nosign          # 仅本地调试，产物不能上架
#   bash manifest/build-fpk.sh --key ./developer.key --cert ./developer.crt
#
# 前置：
#   1) 安装官方 fnpack（https://developer.fnnas.com/docs/cli/fnpack/）
#      macOS Apple Silicon：curl -o fnpack https://static2.fnnas.com/fnpack/fnpack-1.3.4-darwin-arm64
#      chmod +x fnpack && mv fnpack ~/bin/fnpack
#      脚本按 FNPACK 环境变量 > PATH > ~/bin/fnpack 的顺序查找。
#   2) 上架包必须签名：先按 https://developer.fnnas.com/docs/quick-started/app-signing/
#      申请证书，再 `fnpack cert import -key ./developer.key -crt ./developer.crt`。
#      未导入证书时脚本自动降级为 --nosign，并在结尾明确提示该包不能上架。
#
# 官方目录树（fnpack 的输入，也是 .fpk 内的结构）：
#   manifest  ICON.PNG  ICON_256.PNG
#   app/            桌面入口 app/ui + 运行内容（dist/ server/ node_modules/ package.json）
#   cmd/  config/  wizard/
#   app/ 会被 fnpack 打成 app.tgz，安装后解开到 TRIM_APPDEST。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SHELL_DIR="${SCRIPT_DIR}/fpk"

APPNAME="soundbox"
ARCH="all"
VERSION=""
OUT_PATH=""
SKIP_BUILD=0
KEEP_STAGE=0
FORCE_NOSIGN=0
KEY_PATH=""
CERT_PATH=""

while [ $# -gt 0 ]; do
    case "$1" in
        --arch) ARCH="${2:-}"; shift 2 ;;
        --version) VERSION="${2:-}"; shift 2 ;;
        --out) OUT_PATH="${2:-}"; shift 2 ;;
        --key) KEY_PATH="${2:-}"; shift 2 ;;
        --cert) CERT_PATH="${2:-}"; shift 2 ;;
        --skip-build) SKIP_BUILD=1; shift ;;
        --keep-stage) KEEP_STAGE=1; shift ;;
        --nosign) FORCE_NOSIGN=1; shift ;;
        -h|--help) sed -n '1,30p' "${BASH_SOURCE[0]}"; exit 0 ;;
        *) echo "未知参数：$1" >&2; exit 2 ;;
    esac
done

case "$ARCH" in
    x86|arm|all) ;;
    *) echo "--arch 只能是 x86 / arm / all，收到：$ARCH" >&2; exit 2 ;;
esac

log() { printf '[build-fpk] %s\n' "$*"; }
warn() { printf '[build-fpk] 注意：%s\n' "$*" >&2; }
die() { printf '[build-fpk] 失败：%s\n' "$*" >&2; exit 1; }

cd "$ROOT_DIR"

# --- fnpack 定位 ----------------------------------------------------------
find_fnpack() {
    if [ -n "${FNPACK:-}" ]; then
        [ -x "$FNPACK" ] || die "FNPACK=${FNPACK} 不可执行"
        printf '%s' "$FNPACK"; return 0
    fi
    if command -v fnpack >/dev/null 2>&1; then
        command -v fnpack; return 0
    fi
    local cand
    for cand in "${HOME}/bin/fnpack" /usr/local/bin/fnpack; do
        if [ -x "$cand" ]; then printf '%s' "$cand"; return 0; fi
    done
    return 1
}

FNPACK_BIN="$(find_fnpack || true)"
if [ -z "$FNPACK_BIN" ]; then
    cat >&2 <<'EOF'
[build-fpk] 失败：找不到 fnpack。
  官方打包工具按开发机系统下载：
    Windows x86    https://static2.fnnas.com/fnpack/fnpack-1.3.4-windows-amd64
    Linux x86      https://static2.fnnas.com/fnpack/fnpack-1.3.4-linux-amd64
    Linux ARM      https://static2.fnnas.com/fnpack/fnpack-1.3.4-linux-arm
    macOS Intel    https://static2.fnnas.com/fnpack/fnpack-1.3.4-darwin-amd64
    macOS Silicon  https://static2.fnnas.com/fnpack/fnpack-1.3.4-darwin-arm64
  安装：chmod +x fnpack && mv fnpack ~/bin/fnpack（或放进 PATH / 用 FNPACK= 指定路径）
EOF
    exit 1
fi
log "fnpack：${FNPACK_BIN}（$("${FNPACK_BIN}" --help 2>&1 | sed -n 's/^Version //p' | head -1)）"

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

# --- 准备官方目录树 -------------------------------------------------------
STAGE_ROOT="${ROOT_DIR}/.fpk-build"
SRC_DIR="${STAGE_ROOT}/app-src"
rm -rf "$STAGE_ROOT" 2>/dev/null || true
mkdir -p "$SRC_DIR"

log "生成官方目录树：manifest / ICON*.PNG / app/ / cmd/ / config/ / wizard/"

# 壳文件：manifest、生命周期脚本、声明文件、安装向导
sed -e "s|^version=.*|version=${VERSION}|" \
    -e "s|^platform=.*|platform=${ARCH}|" \
    "${SHELL_DIR}/manifest" > "${SRC_DIR}/manifest"
cp -R "${SHELL_DIR}/cmd"    "${SRC_DIR}/cmd"
cp -R "${SHELL_DIR}/config" "${SRC_DIR}/config"
cp -R "${SHELL_DIR}/wizard" "${SRC_DIR}/wizard"
chmod 755 "${SRC_DIR}"/cmd/*

# 图标：根目录 ICON.PNG / ICON_256.PNG（应用中心列表用）+ app/ui/images（桌面入口用）
ICON_64="${SHELL_DIR}/app/ui/images/icon_64.png"
ICON_256="${SHELL_DIR}/app/ui/images/icon_256.png"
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
cp "$ICON_64"  "${SRC_DIR}/ICON.PNG"
cp "$ICON_256" "${SRC_DIR}/ICON_256.PNG"

# --- app/ 运行内容 --------------------------------------------------------
APP_DIR="${SRC_DIR}/app"
mkdir -p "$APP_DIR"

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
  "description": "音悦 · 本地曲库播放器（fnOS 运行时外壳）"
}
EOF

# 桌面入口：manifest 的 desktop_uidir=ui 以应用安装目录 TRIM_APPDEST 为基准，
# 官方模板把 ui/ 放在 app/ui，由 fnpack 一起打进 app.tgz。放错位置会"装好了但桌面没图标"。
log "把桌面入口放进 app/ui"
cp -R "${SHELL_DIR}/app/ui" "$APP_DIR/ui"

# --- 清理杂项与符号链接 ---------------------------------------------------
find "$SRC_DIR" -name '.DS_Store' -delete 2>/dev/null || true
find "$SRC_DIR" -name '._*' -delete 2>/dev/null || true
if find "$SRC_DIR" -type l | grep -q .; then
    die "打包目录中存在符号链接，fpk 不允许：$(find "$SRC_DIR" -type l | tr '\n' ' ')"
fi

# --- 签名策略 -------------------------------------------------------------
SIGN_ARGS=()
SIGN_ARGS_DISPLAY="（使用已导入的开发者证书）"
SIGNED=1
if [ "$FORCE_NOSIGN" -eq 1 ]; then
    SIGN_ARGS=(--nosign)
    SIGN_ARGS_DISPLAY="--nosign"
    SIGNED=0
    warn "按 --nosign 打无签名包，该包不能提交上架"
elif [ -n "$KEY_PATH" ] || [ -n "$CERT_PATH" ]; then
    [ -n "$KEY_PATH" ] && [ -n "$CERT_PATH" ] || die "--key 与 --cert 必须成对提供"
    [ -f "$KEY_PATH" ]  || die "私钥不存在：${KEY_PATH}"
    [ -f "$CERT_PATH" ] || die "证书不存在：${CERT_PATH}"
    SIGN_ARGS=(--key "$KEY_PATH" --cert "$CERT_PATH")
    SIGN_ARGS_DISPLAY="--key ${KEY_PATH} --cert ${CERT_PATH}"
elif "${FNPACK_BIN}" cert status 2>&1 | grep -qiE 'not configured|missing|no certificate'; then
    SIGN_ARGS=(--nosign)
    SIGN_ARGS_DISPLAY="--nosign"
    SIGNED=0
    warn "本地没有已导入的开发者证书，自动降级为 --nosign 调试包；该包不能上架"
    warn "上架前先申请证书并执行：fnpack cert import -key ./developer.key -crt ./developer.crt（见 https://developer.fnnas.com/docs/quick-started/app-signing/）"
fi

# --- 调官方 fnpack 打包 ---------------------------------------------------
# fnpack 的产物恒定叫 <appname>.fpk，且落在「执行命令时的工作目录」，所以先 cd 到 stage 再打。
# 注：macOS 自带 bash 3.2 在 set -u 下展开空数组会报 unbound variable，
# 因此按长度分支调用，不做 "${ARR[@]}" 的无条件展开。
log "fnpack build ${SIGN_ARGS_DISPLAY}"
rm -f "${STAGE_ROOT}/${APPNAME}.fpk"
(
    cd "$STAGE_ROOT"
    if [ "${#SIGN_ARGS[@]}" -gt 0 ]; then
        "${FNPACK_BIN}" build -d "$SRC_DIR" "${SIGN_ARGS[@]}"
    else
        "${FNPACK_BIN}" build -d "$SRC_DIR"
    fi
)
FPK_FILE="${STAGE_ROOT}/${APPNAME}.fpk"
[ -f "$FPK_FILE" ] || die "fnpack 没有产出 ${FPK_FILE}"

if [ -z "$OUT_PATH" ]; then
    OUT_PATH="${ROOT_DIR}/${APPNAME}.fpk"
fi
mkdir -p "$(dirname "$OUT_PATH")"
mv -f "$FPK_FILE" "$OUT_PATH"

# --- 自检 -----------------------------------------------------------------
log "自检"
CHECK_TMP="${STAGE_ROOT}/check"
mkdir -p "$CHECK_TMP"
tar -xzf "$OUT_PATH" -C "$CHECK_TMP"

for required in manifest app.tgz cmd/main config/privilege config/resource ICON.PNG ICON_256.PNG; do
    [ -e "${CHECK_TMP}/${required}" ] || die "fpk 缺少 ${required}"
done
[ -x "${CHECK_TMP}/cmd/main" ] || die "cmd/main 没有可执行权限"

# fnpack 会把 manifest 重排成对齐格式（appname<空格>=<空格>value）并追加 checksum，
# 所以这里按「键 + 可选空格 + = + 可选空格 + 值」匹配，不能写死 key=value。
mf_get() { sed -n "s/^$1[[:space:]]*=[[:space:]]*//p" "${CHECK_TMP}/manifest" | head -1; }
[ "$(mf_get appname)" = "$APPNAME" ]        || die "manifest appname 不正确：$(mf_get appname)"
[ "$(mf_get version)" = "$VERSION" ]        || die "manifest version 不正确：$(mf_get version)"
[ "$(mf_get platform)" = "$ARCH" ]          || die "manifest platform 不正确：$(mf_get platform)"
[ "$(mf_get install_dep_apps)" = "nodejs_v24" ] || die "manifest 未声明 nodejs_v24"
[ -n "$(mf_get checksum)" ]                 || die "manifest 缺少 fnpack 生成的 checksum"
[ -n "$(mf_get desc)" ]                     || die "manifest 缺少 desc（应用介绍）"
[ -n "$(mf_get os_min_version)" ]           || die "manifest 缺少 os_min_version"

if [ "$SIGNED" -eq 1 ]; then
    for required in META-INF/signature.json META-INF/checksums.json META-INF/developer.crt; do
        [ -e "${CHECK_TMP}/${required}" ] || die "签名包缺少 ${required}"
    done
else
    [ -e "${CHECK_TMP}/META-INF" ] && warn "无签名包里出现了 META-INF，请核对"
fi

APP_CHECK="${STAGE_ROOT}/check-app"
mkdir -p "$APP_CHECK"
tar -xzf "${CHECK_TMP}/app.tgz" -C "$APP_CHECK"
APP_BASE="$APP_CHECK"
[ -d "${APP_CHECK}/app" ] && APP_BASE="${APP_CHECK}/app"
for required in dist/index.html server/nas-server.mjs server/auth/service.mjs server/auth/router.mjs package.json node_modules/music-metadata/package.json ui/config; do
    [ -e "${APP_BASE}/${required}" ] || die "app.tgz 缺少 ${required}（已检查 ${APP_BASE}）"
done

if tar -tzf "$OUT_PATH" | grep -q '\.DS_Store'; then
    die "fpk 中混入了 .DS_Store"
fi

FPK_SIZE="$(du -h "$OUT_PATH" | cut -f1)"
APP_SIZE="$(du -h "${CHECK_TMP}/app.tgz" | cut -f1)"
SHA="$(shasum -a 256 "$OUT_PATH" | cut -d' ' -f1)"

if [ "$KEEP_STAGE" -eq 0 ]; then
    rm -rf "$STAGE_ROOT"
fi

log "完成"
echo "  产物   ${OUT_PATH}"
echo "  大小   ${FPK_SIZE}（app.tgz ${APP_SIZE}）"
echo "  SHA256 ${SHA}"
echo "  签名   $([ "$SIGNED" -eq 1 ] && echo '已签名（可上架）' || echo '未签名（仅本地调试，不能上架）')"
echo "  依赖   nodejs_v24（安装时由应用中心自动装好）"
