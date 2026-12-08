#!/usr/bin/env bash
# 本地「模拟安装 + 启动」验证：把已打好的 fpk 按 fnOS 的目录布局摊开，跑 install_callback，
# 再用 cmd/main start 拉起服务，逐项断言接口和静态资源是否正常。
#
# 用法：
#   bash manifest/test-fpk.sh                                   # 用 soundbox.fpk + 临时曲库
#   bash manifest/test-fpk.sh --fpk dist/soundbox.fpk --music-root ~/Music
#   bash manifest/test-fpk.sh --keep                            # 保留现场便于排查
#
# 这条链路上的每一步都是真跑：解包 → 建 target/var/etc → 安装回调 → 启停 → HTTP 断言。
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

FPK_PATH="${ROOT_DIR}/soundbox.fpk"
MUSIC_ROOT=""
KEEP=0
PORT="${SOUNDBOX_TEST_PORT:-18099}"

while [ $# -gt 0 ]; do
    case "$1" in
        --fpk) FPK_PATH="${2:-}"; shift 2 ;;
        --music-root) MUSIC_ROOT="${2:-}"; shift 2 ;;
        --port) PORT="${2:-}"; shift 2 ;;
        --keep) KEEP=1; shift ;;
        -h|--help) sed -n '1,12p' "${BASH_SOURCE[0]}"; exit 0 ;;
        *) echo "未知参数：$1" >&2; exit 2 ;;
    esac
done

PASS=0
FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ✓ %s\n' "$*"; }
bad()  { FAIL=$((FAIL+1)); printf '  ✗ %s\n' "$*"; }

[ -f "$FPK_PATH" ] || { echo "找不到 ${FPK_PATH}，先执行 bash manifest/build-fpk.sh" >&2; exit 1; }

STAGE="${ROOT_DIR}/.fpk-test"
rm -rf "$STAGE"
mkdir -p "$STAGE"/{target,var,etc,cmd,shell}

echo "== 1. 解包 fpk =="
tar -xzf "$FPK_PATH" -C "$STAGE/shell" || { echo "解包失败" >&2; exit 1; }
tar -xzf "$STAGE/shell/app.tgz" -C "$STAGE/target" || { echo "app.tgz 解包失败" >&2; exit 1; }
cp -R "$STAGE/shell/cmd/." "$STAGE/cmd/"
chmod 755 "$STAGE"/cmd/*
# fnOS 安装时会把 manifest 放到 /var/apps/<app>/manifest，运行期的 service_port 同步就改这份；
# 本地复现必须造出来，否则端口回写断言永远跳过。
cp "$STAGE/shell/manifest" "$STAGE/manifest"
[ -f "$STAGE/target/dist/index.html" ] && ok "app.tgz 内有 dist/index.html" || bad "缺 dist/index.html"
[ -f "$STAGE/target/server/nas-server.mjs" ] && ok "app.tgz 内有 server/nas-server.mjs" || bad "缺 nas-server.mjs"

# --- 桌面图标链路：manifest 声明 → app.tgz 内 ui/ → 安装目录 ui/ → 入口与图标文件 ----
# fnpack 会把 manifest 重排成「key<空格>=<空格>value」，取值必须容忍空格。
UIDIR="$(sed -n 's|^desktop_uidir[[:space:]]*=[[:space:]]*||p' "$STAGE/shell/manifest" | tr -d '[:space:]')"
LAUNCHNAME="$(sed -n 's|^desktop_applaunchname[[:space:]]*=[[:space:]]*||p' "$STAGE/shell/manifest" | tr -d '[:space:]')"
{ [ "$UIDIR" = "ui" ] && [ "$LAUNCHNAME" = "soundbox.Application" ]; } \
    && ok "manifest 声明 desktop_uidir=${UIDIR} / desktop_applaunchname=${LAUNCHNAME}" \
    || bad "manifest 桌面入口声明异常（uidir=${UIDIR}, launch=${LAUNCHNAME}）"
# 官方目录树：桌面入口在 app/ui，由 fnpack 打进 app.tgz，安装后落在 TRIM_APPDEST/ui；
# fpk 壳里不再有 ui/。
tar -tzf "$STAGE/shell/app.tgz" | grep -q "^ui/config$" \
    && ok "app.tgz 内有 ui/config（官方 app/ui 结构）" || bad "app.tgz 内缺 ui/config"
[ -f "$STAGE/target/${UIDIR}/config" ] && ok "安装目录内有 ${UIDIR}/config（桌面入口基准）" || bad "安装目录缺 ${UIDIR}/config（装完桌面不会有图标）"
grep -q "\"${LAUNCHNAME}\"" "$STAGE/target/${UIDIR}/config" 2>/dev/null \
    && ok "入口名与 manifest 一致" || bad "ui/config 里找不到入口 ${LAUNCHNAME}"
for size in 64 256; do
    [ -f "$STAGE/target/${UIDIR}/images/icon_${size}.png" ] \
        && ok "入口图标 icon_${size}.png 存在" || bad "缺入口图标 icon_${size}.png"
done
[ -f "$STAGE/shell/ICON.PNG" ] && [ -f "$STAGE/shell/ICON_256.PNG" ] \
    && ok "包根目录 ICON.PNG / ICON_256.PNG 存在" || bad "包根目录缺应用图标"

# --- 向导声明：不给用户填音乐路径（改为面板点选授权），只保留端口字段 ----------
for wiz in install config; do
    grep -q '"wizard_music_root"' "$STAGE/shell/wizard/${wiz}" 2>/dev/null \
        && bad "wizard/${wiz} 仍要求用户手动填音乐路径" || ok "wizard/${wiz} 不再要求粘贴音乐路径"
    grep -q '"wizard_port"' "$STAGE/shell/wizard/${wiz}" 2>/dev/null \
        && ok "wizard/${wiz} 含 wizard_port 字段" || bad "wizard/${wiz} 缺 wizard_port 字段"
    grep -q '可访问文件' "$STAGE/shell/wizard/${wiz}" 2>/dev/null \
        && ok "wizard/${wiz} 已引导到「可访问文件」点选文件夹" || bad "wizard/${wiz} 缺可访问文件引导文案"
done

# --- 授权目录识别：TRIM_DATA_ACCESSIBLE_PATHS 有授权时应覆盖不可读的配置路径 ---
grep -q 'TRIM_DATA_ACCESSIBLE_PATHS' "$STAGE/cmd/main" \
    && ok "cmd/main 会读取面板授权的文件夹列表" || bad "cmd/main 未读取 TRIM_DATA_ACCESSIBLE_PATHS"
grep -q 'authorized_root' "$STAGE/cmd/install_callback" \
    && ok "install_callback 会回落到面板授权目录" || bad "install_callback 未处理面板授权目录"

# --- 测试曲库：没有现成就现造两个 wav，保证扫描链路真有东西可读 -----------------
if [ -z "$MUSIC_ROOT" ]; then
    MUSIC_ROOT="${STAGE}/music"
    mkdir -p "$MUSIC_ROOT/测试专辑"
    python3 - "$MUSIC_ROOT" <<'PY'
import math, struct, sys, wave, os
root = sys.argv[1]
tracks = [("01 测试曲目一.wav", 440.0, 2.0), ("测试专辑/02 测试曲目二.wav", 523.25, 1.5)]
for name, freq, secs in tracks:
    path = os.path.join(root, name)
    rate, amp = 22050, 12000
    with wave.open(path, "w") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(rate)
        frames = bytearray()
        for i in range(int(rate * secs)):
            v = int(amp * math.sin(2 * math.pi * freq * i / rate))
            frames += struct.pack("<hh", v, v)
        w.writeframes(bytes(frames))
PY
    echo "  已生成测试曲库 ${MUSIC_ROOT}"
fi

export TRIM_APPDEST="$STAGE/target"
export TRIM_PKGVAR="$STAGE/var"
export TRIM_ETC="$STAGE/etc"
export SOUNDBOX_PORT="$PORT"

echo "== 2. 安装回调（install_callback）=="
music_root="$MUSIC_ROOT" "$STAGE/cmd/install_callback" && ok "install_callback 返回 0" || bad "install_callback 失败"
[ -f "$STAGE/etc/soundbox.conf" ] && ok "写入了 etc/soundbox.conf（$(cat "$STAGE/etc/soundbox.conf")）" || bad "缺 etc/soundbox.conf"
grep -q "^MUSIC_ROOT=${MUSIC_ROOT}$" "$STAGE/etc/soundbox.conf" 2>/dev/null && ok "配置里记下了向导传入的音乐目录" || bad "音乐目录没写进配置"

# --- 端口一致性：测试传入的端口必须同时落在 conf、桌面入口、安装目录 manifest 三处 ---
grep -q "^PORT=${PORT}$" "$STAGE/etc/soundbox.conf" 2>/dev/null \
    && ok "配置里记下了端口 ${PORT}" \
    || bad "配置里的端口不是 ${PORT}（$(sed -n 's/^PORT=//p' "$STAGE/etc/soundbox.conf" 2>/dev/null)）"
ui_port="$(sed -n 's|.*"port"[[:space:]]*:[[:space:]]*"\([0-9]*\)".*|\1|p' "$STAGE/target/ui/config" 2>/dev/null | head -1)"
[ "$ui_port" = "$PORT" ] && ok "桌面入口端口指向 ${PORT}" || bad "桌面入口端口是 ${ui_port:-空}（期望 ${PORT}）"
run_man_port="$(sed -n 's/^service_port[[:space:]]*=[[:space:]]*//p' "$STAGE/manifest" 2>/dev/null | tr -d '[:space:]')"
[ "$run_man_port" = "$PORT" ] && ok "运行期 manifest service_port=${PORT}" || bad "运行期 manifest service_port=${run_man_port:-空}（期望 ${PORT}）"

echo "== 3. 启动（cmd/main start）=="
"$STAGE/cmd/main" start || bad "main start 失败（见下）"
"$STAGE/cmd/main" status && ok "main status 报告 running" || bad "main status 未报告 running"

BASE="http://127.0.0.1:${PORT}"
COOKIE_JAR="${STAGE}/cookies.txt"
rm -f "$COOKIE_JAR"

echo "== 4. 鉴权断言（账号体系 M1）=="
auth_status="$(curl -fsS --max-time 5 "${BASE}/nas/api/auth/status" 2>/dev/null)"
case "$auth_status" in
    *'"initialized":false'*) ok "auth/status 报告尚未初始化（首次安装）" ;;
    *'"initialized":true'*)  ok "auth/status 报告已初始化" ;;
    *) bad "auth/status 异常（${auth_status:-空}）" ;;
esac

anon_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "${BASE}/nas/api/library" 2>/dev/null)"
[ "$anon_code" = "401" ] && ok "未登录访问曲库被拒（HTTP 401）" || bad "未登录访问曲库返回 ${anon_code}（期望 401）"

setup_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 \
    -c "$COOKIE_JAR" -H 'Content-Type: application/json' \
    -d '{"username":"admin","password":"fpk-test-pass-123","displayName":"管理员"}' \
    "${BASE}/nas/api/auth/setup" 2>/dev/null)"
[ "$setup_code" = "200" ] && ok "初始化管理员成功（HTTP 200，已下发会话 Cookie）" || bad "初始化管理员返回 ${setup_code}（期望 200）"

me_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -b "$COOKIE_JAR" "${BASE}/nas/api/auth/me" 2>/dev/null)"
[ "$me_code" = "200" ] && ok "带会话访问 auth/me 通过（HTTP 200）" || bad "带会话访问 auth/me 返回 ${me_code}（期望 200）"

echo "== 5. HTTP 断言 =="
health="$(curl -fsS --max-time 5 "${BASE}/nas/api/health" 2>/dev/null)"
if [ -n "$health" ]; then ok "健康检查：${health}"; else bad "健康检查无响应"; fi

lib="$(curl -fsS --max-time 30 -b "$COOKIE_JAR" "${BASE}/nas/api/library" 2>/dev/null)"
if [ -n "$lib" ]; then
    count="$(printf '%s' "$lib" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const t=j.tracks||j.songs||j.list||(Array.isArray(j)?j:[]);console.log(Array.isArray(t)?t.length:(t.length||0))}catch(e){console.log("parse-error")}})')"
    if [ "$count" = "parse-error" ]; then bad "曲库接口返回的不是合法 JSON"; else
        [ "$count" -ge 2 ] 2>/dev/null && ok "曲库扫描到 ${count} 首测试曲目" || bad "曲库只扫到 ${count} 首（期望 ≥2）"
    fi
else bad "曲库接口无响应"; fi

home_size="$(curl -fsS --max-time 5 "${BASE}/" 2>/dev/null | wc -c | tr -d ' ')"
[ "$home_size" -gt 1000 ] 2>/dev/null && ok "首页 index.html 正常返回（${home_size} 字节）" || bad "首页异常（${home_size} 字节）"

asset="$(printf '%s' "$home_size" >/dev/null; curl -fsS --max-time 5 "${BASE}/runtime-config.js" 2>/dev/null | head -c 60)"
[ -n "$asset" ] && ok "静态资源 runtime-config.js 返回正常" || bad "静态资源拿不到"

# Range 音频流（播放器 seek 依赖它）
track_id="$(printf '%s' "$lib" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const t=j.tracks||j.songs||j.list||(Array.isArray(j)?j:[]);console.log(t[0]&&(t[0].id??t[0].songId)||"")}catch(e){console.log("")}})')"
if [ -n "$track_id" ]; then
    range_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -b "$COOKIE_JAR" -r 0-1023 "${BASE}/nas/api/stream/${track_id}" 2>/dev/null)"
    [ "$range_code" = "206" ] && ok "音频流支持 Range（HTTP 206）" || bad "音频流 Range 返回 ${range_code}（期望 206）"
else
    bad "曲目里取不到 id，跳过 Range 检查"
fi

echo "== 6. 更换音乐目录后重扫 =="
MUSIC_ROOT_2="${STAGE}/music2"
mkdir -p "$MUSIC_ROOT_2/新专辑"
python3 - "$MUSIC_ROOT_2" <<'PY'
import math, struct, sys, wave, os
root = sys.argv[1]
tracks = [("01 新目录曲目一.wav", 392.0, 1.0), ("02 新目录曲目二.wav", 440.0, 1.0), ("新专辑/03 新目录曲目三.wav", 494.0, 1.0)]
for name, freq, secs in tracks:
    path = os.path.join(root, name)
    rate, amp = 22050, 12000
    with wave.open(path, "w") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(rate)
        frames = bytearray()
        for i in range(int(rate * secs)):
            v = int(amp * math.sin(2 * math.pi * freq * i / rate))
            frames += struct.pack("<hh", v, v)
        w.writeframes(bytes(frames))
PY
echo "  已生成第二个曲库 ${MUSIC_ROOT_2}（3 首）"

wizard_music_root="$MUSIC_ROOT_2/" "$STAGE/cmd/config_callback" && ok "config_callback 返回 0" || bad "config_callback 失败"
grep -q "^MUSIC_ROOT=${MUSIC_ROOT_2}$" "$STAGE/etc/soundbox.conf" 2>/dev/null \
    && ok "配置已切到新目录（尾部斜杠已归一）" || bad "配置没切到新目录：$(cat "$STAGE/etc/soundbox.conf" 2>/dev/null)"

count_new=""
for _ in $(seq 1 40); do
    lib_new="$(curl -fsS --max-time 5 -b "$COOKIE_JAR" "${BASE}/nas/api/library" 2>/dev/null)"
    count_new="$(printf '%s' "$lib_new" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const t=j.tracks||j.songs||j.list||(Array.isArray(j)?j:[]);console.log(Array.isArray(t)?t.length:(t.length||0))}catch(e){console.log("parse-error")}})')"
    [ "$count_new" = "3" ] && break
    sleep 1
done
[ "$count_new" = "3" ] && ok "换目录后重新扫描到 ${count_new} 首新曲目" || bad "换目录后曲库为 ${count_new:-空}（期望 3，旧目录是 2）"

if [ "$count_new" = "3" ]; then
    new_title="$(printf '%s' "$lib_new" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const t=j.tracks||j.songs||j.list||(Array.isArray(j)?j:[]);console.log(t.map(x=>x.title||x.name||"").join("|"))}catch(e){console.log("")}})')"
    case "$new_title" in
        *新目录曲目*) ok "曲库内容来自新目录（${new_title}）" ;;
        *) bad "曲库内容不是新目录的曲目（${new_title}）" ;;
    esac
    new_id="$(printf '%s' "$lib_new" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const t=j.tracks||j.songs||j.list||(Array.isArray(j)?j:[]);console.log(t[0]&&(t[0].id??t[0].songId)||"")}catch(e){console.log("")}})')"
    new_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -b "$COOKIE_JAR" -r 0-1023 "${BASE}/nas/api/stream/${new_id}" 2>/dev/null)"
    [ "$new_code" = "206" ] && ok "新目录曲目可正常串流（HTTP 206）" || bad "新目录曲目串流返回 ${new_code}"
fi

echo "== 7. 停止（cmd/main stop）=="
"$STAGE/cmd/main" stop && ok "main stop 返回 0" || bad "main stop 失败"
sleep 1
"$STAGE/cmd/main" status >/dev/null 2>&1 && bad "stop 后 status 仍报 running" || ok "stop 后 status 报 stopped"

echo
echo "结果：通过 ${PASS} 项，失败 ${FAIL} 项"
if [ "$KEEP" -eq 0 ]; then rm -rf "$STAGE"; else echo "现场保留在 ${STAGE}"; fi
[ "$FAIL" -eq 0 ] || exit 1
