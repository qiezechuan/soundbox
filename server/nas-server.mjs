// server/nas-server.mjs
// 本地音乐库后端（fnOS / NAS 音乐目录直读版）
//
// 职责：
//   1. 递归扫描音乐根目录，解析音频元数据（music-metadata），生成曲库 JSON
//   2. 提供 Range 音频流（浏览器 <audio> 直接播放，不整段下载）
//   3. 提供内嵌 / 同目录封面图、同目录歌词文本
//   4. 托管前端构建产物 dist/（SPA），并把曲库配置注入 index.html
//
// 与前端的关系：前端不再使用 File System Access API，全部改用这里的 HTTP 接口，
// 因此手机浏览器 / fpk WebView 也能用（原实现只在桌面 Chrome/Electron 上可用）。

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseFile } from 'music-metadata';
import { AuthService } from './auth/service.mjs';
import { createAuthRouter } from './auth/router.mjs';
import { resolveAuthDataDir, ensureDir } from './auth/paths.mjs';
import { sendError } from './auth/http.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.resolve(process.env.FOLIA_DIST || path.join(PROJECT_ROOT, 'dist'));
/**
 * 曲库索引与封面缓存放哪：
 * - FPK 包里放应用数据目录（TRIM_PKGVAR/cache，即 @appdata/var/cache）：卸载时选「保留数据」、升级、
 *   重启都会留存，下次启动直接复用上一份元数据，不必把上千首歌重新解析一遍。
 * - 早期版本放在 target 目录（PROJECT_ROOT/.nas-cache），卸载即丢 —— 每次重装都要全量重扫，
 *   这正是「入库慢」的主因。启动时会把旧目录的内容搬过来一次。
 */
const LEGACY_CACHE_DIR = path.join(PROJECT_ROOT, '.nas-cache');
const CACHE_DIR = path.resolve(process.env.FOLIA_CACHE_DIR || (() => {
    const pkgVar = String(process.env.TRIM_PKGVAR || '').trim();
    return pkgVar ? path.join(pkgVar, 'cache') : LEGACY_CACHE_DIR;
})());

const PORT = Number(process.env.PORT || 8099);
const HOST = process.env.HOST || '127.0.0.1';
const BASE_PATH = normalizeBasePath(process.env.FOLIA_BASE_PATH || '/music');
const API_PREFIX = `${BASE_PATH}/nas/api`;

const MUSIC_ROOT_RAW = process.env.NAS_MUSIC_ROOT || path.join(os.homedir(), 'Music');

/**
 * 音乐根目录：支持多个（飞牛「可访问文件」里可能一次授权好几个文件夹）。
 * NAS_MUSIC_ROOTS（':' 分隔，由 cmd/main 从 yinyue.conf 注入）优先；
 * 没有就退到单根 NAS_MUSIC_ROOT，保证本地开发与老配置照常跑。
 * 仍然可以在运行时切换（前端「选择音乐目录」→ POST /nas/api/library/root），
 * 所以这些都是 let：safeJoinInsideRoot / walk / 封面重建都读同一份状态。
 */
function buildRootEntries(roots) {
    const used = new Map();
    return roots.map(abs => {
        const base = path.basename(abs) || abs;
        const count = (used.get(base) || 0) + 1;
        used.set(base, count);
        // 不同卷上可能有同名目录（/vol1/Music、/vol2/Music），用 #2 后缀区分
        return { abs, key: count > 1 ? `${base}#${count}` : base };
    });
}

/** target 是否等于 root 或位于 root 之内（按路径段比较，避免 /vol1/Music2 命中 /vol1/Music）。 */
const pathInside = (target, root) => (
    target === root || target.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`)
);

/**
 * 多根去重：授权里很常见「整个存储空间 + 里面的音乐目录」同时存在，
 * 父子都扫会把同一批歌收两遍（relPath 前缀不同、id 不同），所以只保留最上层那个。
 */
function normalizeRoots(roots) {
    const unique = Array.from(new Set((roots || []).map(item => path.resolve(item))));
    return unique.filter(item => !unique.some(other => other !== item && pathInside(item, other)));
}

const ENV_ROOTS = normalizeRoots(String(process.env.NAS_MUSIC_ROOTS || '')
    .split(':')
    .map(item => item.trim())
    .filter(Boolean));

let MUSIC_ROOTS = ENV_ROOTS.length ? ENV_ROOTS : [path.resolve(MUSIC_ROOT_RAW)];
let ROOT_ENTRIES = buildRootEntries(MUSIC_ROOTS);
let MUSIC_ROOT = MUSIC_ROOTS[0];

/** relPath ↔ 绝对路径：单根时 relPath 就是相对路径；多根时首段是根目录 key。 */
function absPathOfRelPath(relPath) {
    const normalized = String(relPath || '').replace(/\\/g, '/');
    if (ROOT_ENTRIES.length > 1) {
        const slash = normalized.indexOf('/');
        const key = slash > 0 ? normalized.slice(0, slash) : normalized;
        const entry = ROOT_ENTRIES.find(item => item.key === key);
        if (entry && slash > 0) return path.resolve(entry.abs, normalized.slice(slash + 1));
    }
    return path.resolve(MUSIC_ROOT, normalized);
}

/** 多根时给 relPath 加根名前缀；单根保持原样（老缓存、老前端都继续可用）。 */
const relPrefixOf = (entry) => (ROOT_ENTRIES.length > 1 ? entry.key : '');

/**
 * 应用配置文件（fnOS 下是 ${TRIM_PKGETC}/yinyue.conf，cmd/main 启动时读它的 MUSIC_ROOT）。
 * 用户在这里选过目录后要把值写回去，否则应用重启（main 脚本重新解析 conf）又会回到旧目录。
 * 解析顺序：YINYUE_CONF_FILE（cmd/main 显式传入，最可靠）→ TRIM_PKGETC → TRIM_ETC。
 * fnOS 实际注入的是 TRIM_PKGETC（如 /vol1/@appconf/yinyue），没有 TRIM_ETC，
 * 早前只认 TRIM_ETC 导致 CONF_FILE 为空、切根只改内存、重启即丢。
 */
const CONF_FILE = (() => {
    const explicit = String(process.env.YINYUE_CONF_FILE || '').trim();
    if (explicit) return explicit;
    const etc = String(process.env.TRIM_PKGETC || process.env.TRIM_ETC || '').trim();
    return etc ? path.join(etc, 'yinyue.conf') : '';
})();

const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.wav', '.ogg', '.opus', '.aac']);
// 与前端 src/services/localMusicService.ts 的歌词格式优先级保持一致
const LYRIC_EXT = ['.lrc', '.vtt', '.ttml', '.qrc', '.yrc', '.krc'];
const COVER_NAMES = ['cover.png', 'cover.jpg', 'cover.jpeg'];
// 元数据解析并发：解析一首歌的耗时几乎全在等 NAS 的读，CPU 基本闲着，
// 所以并发开得比核数大得多才有意义（16 是早期「别抢带宽」的保守值，在大库上白白拉长了首次扫描）。
// 仍可用 FOLIA_SCAN_CONCURRENCY 覆盖，方便在慢盘上手动收窄。
const SCAN_CONCURRENCY = (() => {
    const explicit = Number(process.env.FOLIA_SCAN_CONCURRENCY || 0);
    if (Number.isFinite(explicit) && explicit > 0) return Math.min(64, Math.floor(explicit));
    const cores = os.cpus()?.length || 4;
    return Math.min(64, Math.max(16, cores * 4));
})();
// 目录遍历（readdir）并发：曲库大时目录节点数远多于音频数，串行递归会把
// 每一次目录 RTT 累加起来，这是「歌一多就慢」里最容易被忽略的一段。
const WALK_CONCURRENCY = Math.min(32, Math.max(16, SCAN_CONCURRENCY));

function normalizeBasePath(value) {
    const trimmed = String(value || '').trim();
    if (!trimmed || trimmed === '/') return '';
    return `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
}

const log = (...args) => console.log('[NAS-Music]', ...args);

/** 把旧版放在 target 里的曲库缓存搬进应用数据目录（只搬一次；目标已有曲库就跳过）。 */
async function migrateLegacyCache() {
    if (CACHE_DIR === LEGACY_CACHE_DIR) return;
    try {
        await fsp.access(path.join(CACHE_DIR, 'library.json'));
        return;
    } catch {
        // 目标位置还没有曲库，再看看旧位置有没有
    }
    try {
        await fsp.access(path.join(LEGACY_CACHE_DIR, 'library.json'));
    } catch {
        return;
    }
    try {
        await fsp.mkdir(CACHE_DIR, { recursive: true });
        await fsp.cp(LEGACY_CACHE_DIR, CACHE_DIR, { recursive: true, force: false, errorOnExist: false });
        log(`已把曲库缓存迁到应用数据目录：${CACHE_DIR}（卸载保留数据 / 升级后仍可直接复用元数据）`);
    } catch (error) {
        log(`迁移旧曲库缓存失败（不影响使用，只是本次要重新解析一遍元数据）：${error.message}`);
    }
}

// ---------------------------------------------------------------------------
// 账号体系（双通道登录：NAS 网关身份 + 应用内账号密码）
// ---------------------------------------------------------------------------

const AUTH_DATA_DIR = resolveAuthDataDir({ projectRoot: PROJECT_ROOT, env: process.env });

/**
 * 安装身份（install-id）：每次全新安装由 manifest/fpk/cmd/install_callback 写一个随机值，
 * 升级走 upgrade_callback，不写、也不覆盖已有值。
 *
 * 为什么需要：曲库索引与封面缓存在 target/.nas-cache，卸载时随应用目录一起消失；
 * 但浏览器端还有一份 IndexedDB（曲库快照、歌单、缩略图），卸载钩子碰不到。
 * 前端启动时把这个值和上次记住的比对，不一致 = 重新安装过 → 清掉上一份浏览器数据。
 */
const INSTALL_ID_FILE = path.join(path.dirname(AUTH_DATA_DIR), 'install-id');

const readInstallId = async () => {
    try {
        return (await fsp.readFile(INSTALL_ID_FILE, 'utf8')).trim();
    } catch {
        return '';
    }
};

/**
 * 飞牛统一网关的 socket 路径。fnOS 会把 TRIM_APPDEST 注入进来，
 * 应用监听 ${TRIM_APPDEST}/app.sock 后，用户从飞牛桌面点进来就已经带了 X-Trim-* 身份头。
 * 非 FPK 环境（本地开发）没有这个目录，就不挂网关入口，只保留 TCP 直连。
 */
function resolveGatewaySocketPath() {
    const explicit = String(process.env.YINYUE_GATEWAY_SOCKET || '').trim();
    const appDest = String(process.env.TRIM_APPDEST || '').trim();
    const candidate = explicit || (appDest ? path.join(appDest, 'app.sock') : '');
    if (!candidate) return '';
    // 只认「父目录存在」的 socket 路径：TRIM_APPDEST 不存在时说明根本不在 FPK 里跑
    const parent = path.dirname(candidate);
    if (!fs.existsSync(parent)) {
        log(`网关 socket 目录不存在（${parent}），跳过网关入口`);
        return '';
    }
    // unix socket 路径有硬上限（macOS sun_path 104 字节）。超长时 listen 会报一个
    // 名不副实的 EADDRINUSE，不如提前识别、老实退回 TCP 直连。
    if (Buffer.byteLength(candidate) > 103) {
        log(`网关 socket 路径过长（${Buffer.byteLength(candidate)} 字节 > 103），跳过网关入口，仅保留 TCP 直连`);
        return '';
    }
    return candidate;
}

const GATEWAY_SOCKET_PATH = resolveGatewaySocketPath();

/**
 * 网关对外暴露的前缀，必须和 manifest/fpk/app/ui/config 里的 gatewayPrefix 一致。
 * 经网关访问时页面地址是 /app/yinyue/...，服务端把这段前缀摘掉再走自己的路由。
 */
const GATEWAY_PREFIX = (() => {
    const raw = String(process.env.YINYUE_GATEWAY_PREFIX ?? '/app/yinyue').trim();
    const trimmed = raw.replace(/\/+$/, '');
    return trimmed === '' || trimmed === '/' ? '' : (trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
})();

const authService = new AuthService({
    dataDir: AUTH_DATA_DIR,
    // 只有真的挂上了 app.sock，才对外宣称「NAS 账号可一键登录」——否则前端那个 Tab 一定是摆设
    gatewayEnabled: Boolean(GATEWAY_SOCKET_PATH),
});
const handleAuthRoute = createAuthRouter({ service: authService, apiPrefix: API_PREFIX });

// 无需会话的接口：健康检查（fnOS 用来判断服务是否起来）、以及 /nas/api/auth/* 自身
const PUBLIC_API_PATHS = new Set([`${API_PREFIX}/health`]);

// 访客（开启「允许未登录访客仅播放」时）能碰的只读接口：曲库、音频流、封面、歌词。
// 别的接口一律要求登录，避免访客改设置或者触发重扫。
const GUEST_READABLE = [
    /^\/library$/,
    /^\/stream\//,
    /^\/cover\//,
    /^\/lyric\//,
];

const isGuestReadable = (subPath) => GUEST_READABLE.some(pattern => pattern.test(subPath));

// ---------------------------------------------------------------------------
// 曲库扫描
// ---------------------------------------------------------------------------

/** @type {Map<string, {size:number, mtimeMs:number, song:object, coverMime?:string}>} relPath → 已解析结果 */
const metaCache = new Map();
/** 本轮扫描已经落盘过的内嵌封面（内容寻址 id）：同一张专辑封面只写一次 */
const writtenCoverIds = new Set();
/**
 * 本轮扫描的即时统计：cached = 复用上一轮结果（含「没有歌词」「封面没变」这些结论），
 * parsed = 真的重新读了文件。歌多的时候第二次以后基本全走 cached，这是扫描变快的来源。
 */
const scanTally = { parsed: 0, cached: 0, failed: 0 };
/**
 * 内嵌封面的 mime 表（assetId → mime）。
 * 封面文件是内容寻址、没有扩展名的，mime 只能记着；不落盘的话，重启后靠缓存命中复用的歌
 * 取封面时 Content-Type 会退化成默认值，Safari / 部分播放器就不肯显示了。
 */
const coverMimeByAssetId = new Map();
/** @type {Map<string, {filePath:string, mime:string, assetId:string}>} 歌曲 id → 封面来源 */
const coverIndex = new Map();
/** @type {Map<string, string>} 歌曲 id → 歌词文件绝对路径 */
const lyricIndex = new Map();
/** @type {Map<string, string>} id → 音频绝对路径 */
const fileIndex = new Map();

/** 多根时的展示名：单根就是目录名，多根显示「A 等 N 个文件夹」。 */
function rootLabelOf(roots) {
    if (!roots || roots.length === 0) return path.basename(MUSIC_ROOT) || MUSIC_ROOT;
    if (roots.length === 1) return path.basename(roots[0]) || roots[0];
    return `${path.basename(roots[0]) || roots[0]} 等 ${roots.length} 个文件夹`;
}

const libraryState = {
    root: MUSIC_ROOT, roots: MUSIC_ROOTS.slice(),
    rootName: rootLabelOf(MUSIC_ROOTS),
    scannedAt: 0,
    scanning: false,
    error: null,
    songs: [],
    stats: { total: 0, parsed: 0, skipped: 0, failed: 0 },
    /**
     * 扫描进度：前端据此画进度条。
     * phase: walk（数目录、找音频）/ parse（读元数据）/ idle
     * total 在 walk 结束前是 0（这时还不知道有多少首歌），所以前端在 walk 阶段显示不确定进度。
     */
    progress: { phase: 'idle', total: 0, done: 0, cached: 0, failed: 0, startedAt: 0, elapsedMs: 0 },
};

const audioMimeByExt = {
    '.mp3': 'audio/mpeg',
    '.flac': 'audio/flac',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/opus',
    '.aac': 'audio/aac',
};

const songIdOf = (relPath) => crypto.createHash('sha1').update(relPath).digest('hex').slice(0, 16);

/** 全局并发闸门：递归遍历时每个目录都并发，靠它把总 readdir 并发压在 WALK_CONCURRENCY。 */
function createLimiter(limit) {
    let active = 0;
    const waiters = [];
    return async (task) => {
        if (active >= limit) {
            await new Promise((resolve) => { waiters.push(resolve); });
        }
        active += 1;
        try {
            return await task();
        } finally {
            active -= 1;
            const next = waiters.shift();
            if (next) next();
        }
    };
}

const walkReaddirLimit = createLimiter(WALK_CONCURRENCY);

/** 递归收集音频文件与同目录歌词 / 封面文件。 */
async function walk(dirAbs, dirRel, out, ignoredDirs, walkStats) {
    let entries;
    try {
        entries = await walkReaddirLimit(() => fsp.readdir(dirAbs, { withFileTypes: true }));
    } catch (error) {
        if (walkStats) {
            walkStats.unreadable += 1;
            if (!walkStats.firstError) walkStats.firstError = `${dirAbs}: ${error.message}`;
        }
        log(`跳过不可读目录 ${dirAbs}: ${error.message}`);
        return;
    }

    // .foliaignore：沿用原项目语义，但只做目录级简单忽略（此处仅跳过隐藏目录）
    const names = new Set(entries.map(entry => entry.name));
    const folderCover = COVER_NAMES.map(name => (names.has(name) ? path.join(dirAbs, name) : null)).find(Boolean) || null;

    // 本层文件先同步收完，子目录再并发下去；out 的顺序不作数，scanLibrary 末尾会按 relPath 重排。
    const subDirs = [];
    for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const childAbs = path.join(dirAbs, entry.name);
        if (entry.isDirectory()) {
            const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
            if (ignoredDirs.has(childRel)) continue;
            subDirs.push({ abs: childAbs, rel: childRel });
            continue;
        }
        if (!entry.isFile()) continue;

        const ext = path.extname(entry.name).toLowerCase();
        if (!AUDIO_EXT.has(ext)) continue;

        const relPath = dirRel ? `${dirRel}/${entry.name}` : entry.name;
        const baseName = entry.name.slice(0, entry.name.length - ext.length);

        // 同目录同名歌词：按 LYRIC_EXT 的优先级取第一个存在的
        let lyricPath = null;
        for (const lyricExt of LYRIC_EXT) {
            const candidate = path.join(dirAbs, `${baseName}${lyricExt}`);
            if (names.has(`${baseName}${lyricExt}`)) {
                lyricPath = candidate;
                break;
            }
        }

        out.push({ absPath: childAbs, relPath, ext, baseName, folderCover, lyricPath });
    }

    await Promise.all(subDirs.map(item => walk(item.abs, item.rel, out, ignoredDirs, walkStats)));
}

function collectPicture(metadata, folderCover) {
    const pictures = metadata?.common?.picture;
    if (Array.isArray(pictures) && pictures.length > 0) {
        const picture = pictures[0];
        if (picture?.data) {
            const data = Buffer.isBuffer(picture.data) ? picture.data : Buffer.from(picture.data);
            return { buffer: data, mime: picture.format || 'image/jpeg' };
        }
    }
    if (folderCover) {
        const mime = folderCover.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
        return { filePath: folderCover, mime };
    }
    return null;
}

function firstGain(value) {
    if (value == null) return undefined;
    const num = Number(value);
    return Number.isFinite(num) ? num : undefined;
}

/**
 * 命中缓存时也要把这首歌的索引登记回去。
 * 封面 / 歌词 / 音频绝对路径都只在扫描期重建，跳过这步的话，二次扫描会变成「有歌没封面、有歌词读不出」。
 */
function registerEntryIndexes(entry, song, coverMime) {
    fileIndex.set(song.id, entry.absPath);
    if (entry.lyricPath) lyricIndex.set(song.id, entry.lyricPath);
    if (!song.coverAssetId) return;
    if (song.coverAssetId.startsWith('folder-')) {
        if (!entry.folderCover) return;
        coverIndex.set(song.id, {
            assetId: song.coverAssetId,
            mime: entry.folderCover.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
            filePath: entry.folderCover,
        });
        return;
    }
    coverIndex.set(song.id, { assetId: song.coverAssetId, mime: coverMime || 'image/jpeg' });
    coverMimeByAssetId.set(song.coverAssetId, coverMime || 'image/jpeg');
}

async function parseOne(entry, coverAssetDir) {
    const stat = await fsp.stat(entry.absPath);
    // mtime 取整后再比对：library.json 里存的 lastModified 就是取整值，跨进程复用缓存必须口径一致
    const mtimeMs = Math.round(stat.mtimeMs);
    const cached = metaCache.get(entry.relPath);
    if (cached && cached.size === stat.size && cached.mtimeMs === mtimeMs) {
        // 命中缓存也要补索引：封面 / 歌词 / 文件位置都在扫描期重建，跳过这步二次扫描会变成「有歌没封面」
        // 歌词结论是上一轮存下来的（没有歌词的也存成 hasLyric:false），这里只跟本轮 walk 的结果对一下：
        // 歌词文件是增删是零成本的（walk 的 readdir 结果里就有），不一致就改这两个字段，绝不重新解析音频。
        const lyricNow = entry.lyricPath ? path.basename(entry.lyricPath) : undefined;
        const lyricBefore = cached.song.hasLyric ? cached.song.lyricFileName : undefined;
        if (lyricNow !== lyricBefore) {
            cached.song = { ...cached.song, hasLyric: Boolean(lyricNow), lyricFileName: lyricNow };
        }
        registerEntryIndexes(entry, cached.song, cached.coverMime);
        scanTally.cached += 1;
        return cached.song;
    }

    scanTally.parsed += 1;
    let metadata = null;
    try {
        metadata = await parseFile(entry.absPath, { duration: true, skipPostHeaders: false });
    } catch (error) {
        log(`元数据解析失败 ${entry.relPath}: ${error.message}`);
    }

    const common = metadata?.common ?? {};
    const format = metadata?.format ?? {};
    const id = songIdOf(entry.relPath);

    let coverAssetId;
    let coverMime;
    const picture = collectPicture(metadata, entry.folderCover);
    if (picture) {
        coverMime = picture.mime;
        if (picture.buffer) {
            // 内嵌封面：内容寻址落盘，前端按 assetId 取图
            coverAssetId = crypto.createHash('sha1').update(picture.buffer).digest('hex').slice(0, 16);
            const coverFile = path.join(coverAssetDir, coverAssetId);
            // 一张专辑 10 首歌往往内嵌同一张封面，内容寻址下名字相同，写一次就够
            if (!writtenCoverIds.has(coverAssetId)) {
                try {
                    await fsp.writeFile(coverFile, picture.buffer);
                    writtenCoverIds.add(coverAssetId);
                } catch (error) {
                    if (error.code === 'EEXIST') writtenCoverIds.add(coverAssetId);
                    else log(`封面落盘失败 ${entry.relPath}: ${error.message}`);
                }
            }
            coverIndex.set(id, { assetId: coverAssetId, mime: picture.mime });
            coverMimeByAssetId.set(coverAssetId, picture.mime);
        } else if (picture.filePath) {
            coverAssetId = `folder-${crypto.createHash('sha1').update(picture.filePath).digest('hex').slice(0, 12)}`;
            coverIndex.set(id, { assetId: coverAssetId, mime: picture.mime, filePath: picture.filePath });
        }
    }

    if (entry.lyricPath) {
        lyricIndex.set(id, entry.lyricPath);
    }
    fileIndex.set(id, entry.absPath);

    const song = {
        id,
        relPath: entry.relPath,
        fileName: path.basename(entry.relPath),
        folderName: entry.relPath.includes('/') ? entry.relPath.slice(0, entry.relPath.lastIndexOf('/')) : libraryState.rootName,
        albumContextKey: entry.relPath.slice(0, Math.max(0, entry.relPath.lastIndexOf('/'))),
        mimeType: audioMimeByExt[entry.ext] || 'application/octet-stream',
        fileSize: stat.size,
        lastModified: Math.round(stat.mtimeMs),
        duration: Math.round(Number(format.duration || 0) * 1000),
        bitrate: format.bitrate ? Math.round(format.bitrate) : undefined,
        sampleRate: format.sampleRate || undefined,
        bitDepth: format.bitsPerSample || undefined,
        channels: format.numberOfChannels || undefined,
        codec: format.codec || undefined,
        title: String(common.title || entry.baseName),
        artist: String(common.artist || common.albumartist || '未知艺术家'),
        album: String(common.album || ''),
        albumArtist: common.albumartist ? String(common.albumartist) : undefined,
        trackNumber: common.track?.no ?? undefined,
        discNumber: common.disk?.no ?? undefined,
        year: common.year ?? undefined,
        genre: Array.isArray(common.genre) && common.genre.length ? String(common.genre[0]) : undefined,
        replayGain: firstGain(common.replaygain_track_gain?.dB),
        replayGainTrackGain: firstGain(common.replaygain_track_gain?.dB),
        replayGainTrackPeak: firstGain(common.replaygain_track_peak?.ratio),
        replayGainAlbumGain: firstGain(common.replaygain_album_gain?.dB),
        replayGainAlbumPeak: firstGain(common.replaygain_album_peak?.ratio),
        coverAssetId,
        lyricFileName: entry.lyricPath ? path.basename(entry.lyricPath) : undefined,
        hasLyric: Boolean(entry.lyricPath),
    };

    metaCache.set(entry.relPath, { size: stat.size, mtimeMs, song, coverMime });
    return song;
}

async function runWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length || 1) }, async () => {
        while (cursor < items.length) {
            const index = cursor++;
            results[index] = await worker(items[index], index);
        }
    });
    await Promise.all(runners);
    return results;
}

let scanPromise = null;

export async function scanLibrary({ force = false } = {}) {
    if (scanPromise && !force) return scanPromise;
    scanPromise = (async () => {
        libraryState.scanning = true;
        libraryState.error = null;
        const startedAt = Date.now();
        scanTally.parsed = 0;
        scanTally.cached = 0;
        scanTally.failed = 0;
        writtenCoverIds.clear();
        libraryState.progress = { phase: 'walk', total: 0, done: 0, cached: 0, failed: 0, startedAt, elapsedMs: 0 };
        try {
            await fsp.mkdir(CACHE_DIR, { recursive: true });
            const coverAssetDir = path.join(CACHE_DIR, 'covers');
            await fsp.mkdir(coverAssetDir, { recursive: true });

            // 一个根都没有：不是「空曲库」，是「还没告诉我去哪找歌」。
            // 这时不要走路目录扫描，也不要把 error 说成读不到文件，前端据此给的是设置引导而不是报错。
            if (ROOT_ENTRIES.length === 0) {
                libraryState.songs = [];
                libraryState.scannedAt = Date.now();
                libraryState.stats = { total: 0, parsed: 0, skipped: 0, failed: 0 };
                libraryState.error = 'no-music-root';
                metaCache.clear();
                coverIndex.clear();
                lyricIndex.clear();
                fileIndex.clear();
                coverMimeByAssetId.clear();
                log('尚未设置音乐文件夹，跳过扫描（等平台授权或应用内点选后再扫）');
                return;
            }

            const entries = [];
            const walkStats = { unreadable: 0, firstError: '' };
            // 每个授权根都扫一遍；多根时给 relPath 加上根名首段，保证 id 不撞车
            for (const entry of ROOT_ENTRIES) {
                await walk(entry.abs, relPrefixOf(entry), entries, new Set(), walkStats);
            }
            log(`共 ${ROOT_ENTRIES.length} 个音乐目录（${ROOT_ENTRIES.map(item => item.abs).join(' | ')}），发现 ${entries.length} 个音频文件，开始解析元数据…`);
            // 目录遍历结束：此刻才知道总量，进度条从「不确定」切到「x / total」
            libraryState.progress.phase = 'parse';
            libraryState.progress.total = entries.length;
            libraryState.progress.elapsedMs = Date.now() - startedAt;

            // 目录读不到（权限 / 不存在）时不能静默当成"空曲库"，否则用户只看到"扫描不出来"。
            if (entries.length === 0 && walkStats.unreadable > 0) {
                libraryState.error = `音乐目录无法读取（${walkStats.firstError}），请确认路径存在、且已在应用设置里给音悦授权该文件夹`;
                log(`警告：${libraryState.error}`);
            }

            if (walkStats.unreadable > 0) {
                log(`共 ${walkStats.unreadable} 个目录不可读，首个：${walkStats.firstError}`);
            }

            coverIndex.clear();
            lyricIndex.clear();
            fileIndex.clear();
            coverMimeByAssetId.clear();

            const songs = [];
            let failed = 0;
            const progress = libraryState.progress;
            await runWithConcurrency(entries, SCAN_CONCURRENCY, async (entry) => {
                try {
                    songs.push(await parseOne(entry, coverAssetDir));
                } catch (error) {
                    failed += 1;
                    scanTally.failed += 1;
                    log(`解析失败 ${entry.relPath}: ${error.message}`);
                } finally {
                    progress.done += 1;
                    progress.cached = scanTally.cached;
                    progress.failed = scanTally.failed;
                    progress.elapsedMs = Date.now() - startedAt;
                }
            });

            songs.sort((left, right) => left.relPath.localeCompare(right.relPath, 'zh-Hans-CN'));
            libraryState.songs = songs;
            libraryState.scannedAt = Date.now();
            libraryState.stats = {
                total: songs.length,
                parsed: scanTally.parsed,
                skipped: scanTally.cached,
                failed,
            };
            libraryState.progress.phase = 'idle';
            libraryState.progress.done = entries.length;
            libraryState.progress.cached = scanTally.cached;
            libraryState.progress.failed = scanTally.failed;
            libraryState.progress.elapsedMs = Date.now() - startedAt;
            log(`扫描完成：${songs.length} 首（复用缓存 ${scanTally.cached}，重解析 ${scanTally.parsed}），失败 ${failed}，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);

            await fsp.writeFile(
                path.join(CACHE_DIR, 'library.json'),
                JSON.stringify({
                    scannedAt: libraryState.scannedAt,
                    root: MUSIC_ROOT,
                    roots: MUSIC_ROOTS.slice(),
                    // 连封面 mime 一起存：重启后靠缓存复用的歌也还能正确取到封面
                    coverMimes: Object.fromEntries(coverMimeByAssetId),
                    songs,
                }),
            );
        } catch (error) {
            libraryState.error = error.message;
            log(`扫描失败: ${error.stack || error.message}`);
        } finally {
            // 出错也要把进度条收掉，否则前端会一直转
            libraryState.progress.phase = 'idle';
            libraryState.progress.elapsedMs = Date.now() - startedAt;
            libraryState.scanning = false;
            scanPromise = null;
        }
    })();
    return scanPromise;
}

/** 启动时先读上次扫描结果，立即可用，再后台增量重扫。 */
async function bootstrapLibrary() {
    try {
        const cached = JSON.parse(await fsp.readFile(path.join(CACHE_DIR, 'library.json'), 'utf8'));
        const cachedRoots = Array.isArray(cached.roots) && cached.roots.length
            ? cached.roots.map(item => path.resolve(item))
            : (cached.root ? [path.resolve(cached.root)] : []);
        const sameRoots = cachedRoots.length === MUSIC_ROOTS.length
            && cachedRoots.every((item, index) => item === MUSIC_ROOTS[index]);
        // 换了音乐目录后，旧索引里的 relPath 全部失效（拼出来的绝对路径指向旧目录），
        // 继续复用只会让界面显示一堆点不开的歌，所以根目录一变就丢弃缓存并清掉封面。
        if (cachedRoots.length > 0 && !sameRoots) {
            log(`曲库根目录已变更（${cachedRoots.join(' | ')} → ${MUSIC_ROOTS.join(' | ')}），丢弃旧缓存并全量重扫`);
            await fsp.rm(path.join(CACHE_DIR, 'library.json'), { force: true });
            await fsp.rm(path.join(CACHE_DIR, 'covers'), { recursive: true, force: true });
        } else if (Array.isArray(cached.songs)) {
            libraryState.songs = cached.songs;
            libraryState.scannedAt = cached.scannedAt || 0;
            libraryState.stats = { total: cached.songs.length, parsed: 0, skipped: cached.songs.length, failed: 0 };
            const cachedMimes = cached.coverMimes && typeof cached.coverMimes === 'object' ? cached.coverMimes : {};
            Object.entries(cachedMimes).forEach(([assetId, mime]) => {
                if (typeof mime === 'string') coverMimeByAssetId.set(assetId, mime);
            });
            cached.songs.forEach(song => {
                fileIndex.set(song.id, absPathOfRelPath(song.relPath));
                // 把上一轮结论直接灌进 metaCache：下次扫描只要 size + mtime 没变，
                // 连「这首歌有没有歌词」都不用重新判断，整首歌直接跳过。
                metaCache.set(song.relPath, {
                    size: Number(song.fileSize) || 0,
                    mtimeMs: Number(song.lastModified) || 0,
                    song,
                    coverMime: song.coverAssetId ? coverMimeByAssetId.get(song.coverAssetId) : undefined,
                });
            });
            log(`载入缓存曲库 ${cached.songs.length} 首（直接复用元数据与歌词判定，未变的歌不再重新解析）`);
        }
    } catch {
        // 首次运行没有缓存，忽略
    }
    scanLibrary().catch(() => {});
}

// ---------------------------------------------------------------------------
// 曲库根目录：应用内选目录（参考飞牛音乐「音乐文件夹设置」）
// ---------------------------------------------------------------------------
//
// fnOS 以 package 用户跑本应用，NAS 上的个人 / 共享目录默认不可读，必须先在
// 「系统设置 → 应用 → 音悦 → 可访问文件」授权一次；授权结果由平台注入
// TRIM_DATA_ACCESSIBLE_PATHS（':' 分隔）。所以这里的目录浏览器只能在这几个根之内活动，
// 它不是「绕过授权」，而是让用户不用记路径、不用来回跳设置页。

/** 系统 / NAS 自己生成的目录，浏览时不展示也不扫描。 */
const IGNORED_DIR_NAMES = new Set([
    '@eaDir', '#recycle', '$RECYCLE.BIN', 'lost+found', '.@__thumb', '.Trash', 'System Volume Information',
]);

const splitPathList = (value) => String(value || '')
    .split(':')
    .map(item => item.trim())
    .filter(Boolean);

/** target 是否就是 root 或位于 root 之内（按路径段比较，避免 /vol1/Music2 命中 /vol1/Music）。 */
const isInsideRoot = (target, root) => (
    target === root || target.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`)
);

/** 允许浏览的根：开发用 YINYUE_FS_ROOTS，fnOS 用平台注入的授权目录，另加当前曲库根。 */
function resolveAccessibleRoots() {
    const platformList = String(process.env.TRIM_DATA_ACCESSIBLE_PATHS || process.env.TRIM_DATA_SHARE_PATHS || '').trim();
    const devList = String(process.env.YINYUE_FS_ROOTS || '').trim();
    const candidates = [
        ...splitPathList(devList),
        ...splitPathList(platformList),
        ...MUSIC_ROOTS,
    ];
    const usable = [];
    for (const candidate of candidates) {
        const abs = path.resolve(candidate);
        if (usable.includes(abs)) continue;
        try {
            if (!fs.statSync(abs).isDirectory()) continue;
        } catch {
            continue;
        }
        usable.push(abs);
    }
    // 只保留最上层：授权目录 /vol1/1000 已经覆盖里面的 /vol1/1000/Music，
    // 两个都列出来会让用户看到「父目录」和它里面的「音乐目录」两个并行入口，既乱又回不去上级。
    const roots = usable.filter((abs, index) => !usable.some((other, otherIndex) => otherIndex !== index && isInsideRoot(abs, other)));
    // 非 FPK 环境（本地开发）没有任何授权信息：退到用户主目录，至少能挑一个真实目录。
    // FPK 环境下必须返回空 —— 拿 home 顶替只会让「没授权」看起来像「有目录可选」，
    // 用户在应用内点到深处就撞 403，正是「授权了却说没授权」的来源。
    // 判据取 TRIM_APPDEST / 平台授权变量 / 配置文件任一存在即为打包环境。
    const isPackaged = Boolean(String(process.env.TRIM_APPDEST || platformList || CONF_FILE || '').trim());
    if (roots.length === 0 && !isPackaged) roots.push(os.homedir());
    return roots;
}

/** 目录下直接音频文件数（只读一层，用来在列表里标出「这个文件夹里有歌」）。 */
async function countAudioFiles(dirAbs) {
    try {
        const entries = await fsp.readdir(dirAbs, { withFileTypes: true });
        return entries.filter(entry => entry.isFile() && AUDIO_EXT.has(path.extname(entry.name).toLowerCase())).length;
    } catch {
        return 0;
    }
}

const rootEntriesOf = (roots) => Promise.all(roots.map(async root => ({
    name: path.basename(root) || root,
    path: root,
    audioCount: await countAudioFiles(root),
})));

/** 列目录：只回子文件夹（选的是音乐目录，不需要看到文件），带各自的直接音频数。 */
async function listSubDirectories(dirAbs) {
    const entries = await fsp.readdir(dirAbs, { withFileTypes: true });
    const dirNames = entries
        .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !IGNORED_DIR_NAMES.has(entry.name))
        .map(entry => entry.name)
        .sort((left, right) => left.localeCompare(right, 'zh-Hans-CN'));

    const children = await runWithConcurrency(dirNames, SCAN_CONCURRENCY, async (name) => {
        const childAbs = path.join(dirAbs, name);
        return { name, path: childAbs, audioCount: await countAudioFiles(childAbs) };
    });
    // 有歌的目录排前面，其余按名字
    return children.sort((left, right) => (
        Number(right.audioCount > 0) - Number(left.audioCount > 0)
        || left.name.localeCompare(right.name, 'zh-Hans-CN')
    ));
}

/** 可读目录判定：存在、是目录、且有 r+x（只有 r 列不出内容）。 */
function isReadableDir(abs) {
    try {
        if (!fs.statSync(abs).isDirectory()) return false;
        fs.accessSync(abs, fs.constants.R_OK | fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

/**
 * 平台「可访问文件」里真正授权给本应用的目录。
 * 只认平台注入的环境变量，不掺 os.homedir() 兜底 —— 兜底会把「还没授权」伪装成「有一个可读目录」，
 * 用户在应用内一路点下去只会撞到 403，表现出来就是「明明没得选，却说没授权」。
 */
function platformAuthorizedRoots() {
    const candidates = [
        ...splitPathList(process.env.YINYUE_FS_ROOTS),
        ...splitPathList(process.env.TRIM_DATA_ACCESSIBLE_PATHS || process.env.TRIM_DATA_SHARE_PATHS),
    ];
    const usable = [];
    for (const candidate of candidates) {
        const abs = path.resolve(candidate);
        if (!usable.includes(abs) && isReadableDir(abs)) usable.push(abs);
    }
    return normalizeRoots(usable);
}

/** 统一改根：MUSIC_ROOTS / ROOT_ENTRIES / MUSIC_ROOT / libraryState 一起动，避免状态各说各话。 */
function applyMusicRoots(next) {
    MUSIC_ROOTS = normalizeRoots(next || []);
    ROOT_ENTRIES = buildRootEntries(MUSIC_ROOTS);
    MUSIC_ROOT = MUSIC_ROOTS[0] || '';
    libraryState.root = MUSIC_ROOT;
    libraryState.roots = MUSIC_ROOTS.slice();
    libraryState.rootName = rootLabelOf(MUSIC_ROOTS);
}

/** 上次扫描写下的曲库根（library.json 里的 roots）：重装后 config 丢了，靠它把根找回来。 */
async function rememberedRootsFromCache() {
    for (const dir of [CACHE_DIR, LEGACY_CACHE_DIR]) {
        try {
            const cached = JSON.parse(await fsp.readFile(path.join(dir, 'library.json'), 'utf8'));
            const list = Array.isArray(cached.roots) && cached.roots.length
                ? cached.roots
                : (cached.root ? [cached.root] : []);
            const usable = list
                .map(item => path.resolve(String(item)))
                .filter(item => isReadableDir(item));
            if (usable.length > 0) return normalizeRoots(usable);
        } catch {
            // 这份缓存不存在或读不动，换下一个位置
        }
    }
    return [];
}

/**
 * 启动时修一次根目录。
 * 现实里最常见的情况：安装时按默认值写了 /vol1/1000/Music，而用户的音乐其实在 /vol1/1000/音乐，
 * 或者还没在平台里授权。旧逻辑会拿一个不存在的目录去扫，扫出 0 首；
 * 用户再点「导入文件夹」，可浏览范围里只剩兜底目录，稍微越界就是 403 —— 于是「授权了却提示没授权」。
 * 这里先把不存在的根剔掉；一根不剩时改用平台已授权的目录，并写回 conf，让下次启动直接对上。
 */
async function healMusicRoots() {
    const valid = MUSIC_ROOTS.filter(isReadableDir);
    const dropped = MUSIC_ROOTS.filter(item => !valid.includes(item));
    if (dropped.length) log(`忽略不可用的音乐目录：${dropped.join(' | ')}`);

    if (valid.length > 0) {
        applyMusicRoots(valid);
        return;
    }

    // 配置（yinyue.conf）在卸载重装 / 被清空后会丢，但上次扫描写下的曲库缓存里记着当时用的根。
    // 那份记录比「平台授权了哪些目录」更贴近用户的选择：先按它恢复，别让应用退回默认路径。
    const remembered = await rememberedRootsFromCache();
    if (remembered.length > 0) {
        applyMusicRoots(remembered);
        log(`配置里没有可用的曲库根，按上次扫描记录恢复：${remembered.join(' | ')}`);
        await persistMusicRoots(remembered);
        return;
    }

    const authorized = platformAuthorizedRoots();
    if (authorized.length > 0) {
        applyMusicRoots(authorized);
        log(`配置里的音乐目录都不可用，改用平台已授权目录：${authorized.join(' | ')}`);
        await persistMusicRoots(authorized);
        return;
    }

    applyMusicRoots([]);
    libraryState.error = 'no-music-root';
    log('没有可用的音乐目录：平台还没给音悦授权文件夹（系统设置 → 应用 → 音悦 → 可访问文件）');
}

/** 把曲库根切到指定的单个目录（应用内「音乐文件夹设置」点选），清掉按旧相对路径建的所有索引与缓存。 */
function switchMusicRoot(nextRoot) {
    MUSIC_ROOTS = [path.resolve(nextRoot)];
    ROOT_ENTRIES = buildRootEntries(MUSIC_ROOTS);
    MUSIC_ROOT = MUSIC_ROOTS[0];
    libraryState.root = MUSIC_ROOT;
    libraryState.roots = MUSIC_ROOTS.slice();
    libraryState.rootName = rootLabelOf(MUSIC_ROOTS);
    libraryState.songs = [];
    libraryState.scannedAt = 0;
    libraryState.error = null;
    libraryState.stats = { total: 0, parsed: 0, skipped: 0, failed: 0 };
    metaCache.clear();
    coverIndex.clear();
    lyricIndex.clear();
    fileIndex.clear();
    coverMimeByAssetId.clear();
}

/** 把曲库根写回配置文件（MUSIC_ROOT= / MUSIC_ROOTS= 行），让重启后仍停在同一批目录上。 */
async function persistMusicRoots(roots) {
    if (!CONF_FILE) return false;
    const list = normalizeRoots(roots || []);
    if (!list.length) return false;
    try {
        let text = '';
        try {
            text = await fsp.readFile(CONF_FILE, 'utf8');
        } catch {
            text = '';
        }
        const lines = [`MUSIC_ROOT=${list[0]}`, `MUSIC_ROOTS=${list.join(':')}`];
        // 容忍 fnpack / 编辑器把 key 与 = 之间排出空格：早前写死 ^MUSIC_ROOT= 会一条都改不到
        const confRootRe = /^[ \t]*MUSIC_ROOT[ \t]*=.*$/m;
        const confRootsRe = /^[ \t]*MUSIC_ROOTS[ \t]*=.*$/m;
        if (confRootRe.test(text)) {
            text = text.replace(confRootRe, lines[0]);
        } else {
            text = text ? `${text.replace(/\n*$/, '\n')}${lines[0]}\n` : `${lines[0]}\n`;
        }
        if (confRootsRe.test(text)) {
            text = text.replace(confRootsRe, lines[1]);
        } else {
            text = `${text.replace(/\n*$/, '\n')}${lines[1]}\n`;
        }
        await fsp.mkdir(path.dirname(CONF_FILE), { recursive: true });
        await fsp.writeFile(CONF_FILE, text, 'utf8');
        return true;
    } catch (error) {
        log(`写入配置文件失败（本次切换仍然生效，重启后会回到旧目录）：${error.message}`);
        return false;
    }
}

/**
 * 单目录版本：应用内点选「就用这个文件夹」。
 * 点选的就是「只这一个目录」，所以 MUSIC_ROOTS 一并收敛成单根，
 * 否则重启后 cmd/main 仍按旧的多根行恢复，用户的选择会被覆盖。
 */
const persistMusicRoot = (dirAbs) => persistMusicRoots([dirAbs]);

/** 读请求体（只用于小 JSON），超过 limit 直接拒绝。 */
function readJsonBody(req, limit = 8 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                reject(new Error('payload-too-large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (!chunks.length) {
                resolve({});
                return;
            }
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch (error) {
                reject(error);
            }
        });
        req.on('error', reject);
    });
}

// ---------------------------------------------------------------------------
// HTTP 工具
// ---------------------------------------------------------------------------

const STATIC_MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.mp3': 'audio/mpeg',
    '.wasm': 'application/wasm',
    '.map': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
}

function safeJoinInsideRoot(relPath) {
    const normalized = path.normalize(String(relPath || '')).replace(/^(\.\.(\/|\\|$))+/, '');
    const abs = absPathOfRelPath(normalized);
    if (!ROOT_ENTRIES.some(entry => isInsideRoot(abs, entry.abs))) return null;
    return abs;
}

async function serveFileWithRange(req, res, absPath, mime) {
    let stat;
    try {
        stat = await fsp.stat(absPath);
    } catch {
        res.writeHead(404).end('not found');
        return;
    }
    if (!stat.isFile()) {
        res.writeHead(404).end('not found');
        return;
    }

    const total = stat.size;
    const range = req.headers.range;
    const baseHeaders = {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=3600',
    };

    if (!range) {
        res.writeHead(200, { ...baseHeaders, 'Content-Length': total });
        fs.createReadStream(absPath).pipe(res);
        return;
    }

    const match = /bytes=(\d*)-(\d*)/.exec(range);
    if (!match) {
        res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` }).end();
        return;
    }
    let start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : total - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` }).end();
        return;
    }
    end = Math.min(end, total - 1);
    res.writeHead(206, {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': end - start + 1,
    });
    fs.createReadStream(absPath, { start, end }).pipe(res);
}

// 把曲库配置注入 index.html：前端的 NAS 模式开关就是 window.__NAS_MUSIC__ 是否存在
// mountPrefix：经飞牛网关进来时的外层前缀（/app/yinyue），前端据此把 API / 资源都挂回自己的门牌号下
function injectRuntimeConfig(html, mountPrefix = '') {
    const config = {
        root: libraryState.root,
        roots: libraryState.roots,
        rootName: libraryState.rootName,
        apiBase: `${mountPrefix}${API_PREFIX}`,
        basePath: BASE_PATH,
        mountPrefix,
    };
    const script = `<script>window.__NAS_MUSIC__=${JSON.stringify(config).replace(/</g, '\\u003c')};</script>`;
    if (html.includes('</head>')) return html.replace('</head>', `${script}</head>`);
    return script + html;
}

/**
 * dist 是按根路径（vite base '/'）构建的，资源引用写成 /assets/xxx。
 * 经网关访问时页面挂在 /app/yinyue/ 下，这些绝对路径会跑到网关根目录去，
 * 所以只在这一种入口下把 src/href 补上前缀 —— 直连 8099 时 HTML 原样返回。
 */
function rebaseHtmlAssetRefs(html, mountPrefix) {
    if (!mountPrefix) return html;
    // 若构建时已把 base 设为网关前缀（FOLIA_BASE_PATH=/app/yinyue/），HTML 里的资源
    // 已经是 ${mountPrefix}/assets/...，此处必须幂等跳过，否则会拼成双前缀。
    if (html.includes(`${mountPrefix}/assets/`) || html.includes(`${mountPrefix}/runtime-config.js`)) return html;
    return html.replace(/(\s(?:src|href)=")\/(?!\/)/g, `$1${mountPrefix}/`);
}

async function serveIndexHtml(res, mountPrefix = '') {
    const indexPath = path.join(DIST_DIR, 'index.html');
    try {
        const html = await fsp.readFile(indexPath, 'utf-8');
        const rebased = rebaseHtmlAssetRefs(html, mountPrefix);
        res.writeHead(200, { 'Content-Type': STATIC_MIME['.html'], 'Cache-Control': 'no-store' })
            .end(injectRuntimeConfig(rebased, mountPrefix));
    } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('dist/index.html 不存在，请先执行 npm run build');
    }
}

async function serveStatic(req, res, urlPath, mountPrefix = '') {
    let rel = urlPath.startsWith(BASE_PATH) ? urlPath.slice(BASE_PATH.length) : urlPath;
    if (rel.startsWith('/nas/')) {
        res.writeHead(404).end('not found');
        return;
    }
    if (!rel || rel === '/') rel = '/index.html';
    const abs = path.join(DIST_DIR, path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, ''));
    if (!abs.startsWith(DIST_DIR)) {
        res.writeHead(403).end('forbidden');
        return;
    }

    let stat = null;
    try {
        stat = await fsp.stat(abs);
    } catch {
        stat = null;
    }

    // SPA 回退：无扩展名的路径一律回 index.html
    if (!stat || !stat.isFile()) {
        if (path.extname(rel)) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found');
            return;
        }
        await serveIndexHtml(res, mountPrefix);
        return;
    }

    if (path.basename(abs) === 'index.html') {
        await serveIndexHtml(res, mountPrefix);
        return;
    }

    const mime = STATIC_MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size, 'Cache-Control': 'public, max-age=600' });
    fs.createReadStream(abs).pipe(res);
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

/**
 * 同一个请求处理逻辑要挂两个 listener：
 *   - TCP ${HOST}:${PORT}（直连 / PC 端 / 手机端 / 反代）：一律不信任 X-Trim-* 头
 *   - Unix ${TRIM_APPDEST}/app.sock（飞牛桌面入口）：才允许按网关身份免密登录
 * 所以用工厂函数带上 isGateway，而不是在请求里猜「是不是从网关来的」。
 */
function createRequestHandler({ isGateway }) {
    return async (req, res) => {
        const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        let pathname = decodeURIComponent(url.pathname);

        // 飞牛网关按 gatewayPrefix（/app/yinyue）转发，这里把外层前缀摘掉，
        // 后面的路由 / 静态托管仍然是「应用自己的根」。mountPrefix 还会写进
        // window.__NAS_MUSIC__.apiBase，让前端把 API 请求挂回同一个门牌号下。
        let mountPrefix = '';
        // 前缀剥离不再限定仅网关 socket：直连 8099 时首屏 HTML 里的资源也带 /app/yinyue/ 前缀
        // （构建 base 已固定为网关前缀），这里统一剥掉，两条访问路径都能命中同一套路由。
        if (GATEWAY_PREFIX && (pathname === GATEWAY_PREFIX || pathname.startsWith(`${GATEWAY_PREFIX}/`))) {
            mountPrefix = GATEWAY_PREFIX;
            pathname = pathname.slice(GATEWAY_PREFIX.length) || '/';
        }

        // 无尾斜杠的基础路径重定向，保证前端相对资源解析正确
        if (BASE_PATH && pathname === BASE_PATH) {
            res.writeHead(307, { Location: `${mountPrefix}${BASE_PATH}/${url.search}` }).end();
            return;
        }

        const isApi = pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);
        if (!isApi) {
            // 静态资源（前端 bundle、图标、字体）不需要登录，否则登录页本身都加载不出来
            await serveStatic(req, res, pathname, mountPrefix);
            return;
        }

        // ── 鉴权闸门 ───────────────────────────────────────────────────────
        let auth;
        try {
            auth = await authService.authenticate(req, res, { isGateway });
        } catch (error) {
            log(`会话解析失败: ${error.stack || error.message}`);
            sendError(res, 500, 'auth-error');
            return;
        }

        // /auth/* 自己判权限（status 匿名可读，设置/改密/用户管理在里面自己拦）
        if (await handleAuthRoute({ req, res, url, pathname, isGateway, auth })) return;

        // 除健康检查外，所有 /nas/api/* 都必须有会话；访客模式只放行曲库/音频流/封面/歌词
        if (!PUBLIC_API_PATHS.has(pathname) && !auth.user) {
            const subPath = pathname.slice(API_PREFIX.length);
            if (!(auth.guest && isGuestReadable(subPath))) {
                sendError(res, 401, 'unauthorized');
                return;
            }
        }

        // 前端启动时问一句「这是哪一次安装」：和上次记住的不一致，说明重装过，清掉浏览器里的旧曲库与歌单
        if (pathname === API_PREFIX + '/install-info') {
            sendJson(res, 200, { installId: await readInstallId() });
            return;
        }

        // 扫描进度单独一条轻量接口：前端扫描期间每秒探一次，不能每次都把整份曲库序列化一遍。
        if (pathname === API_PREFIX + '/scan-progress') {
            sendJson(res, 200, {
                scanning: libraryState.scanning,
                rootName: libraryState.rootName,
                progress: libraryState.progress,
            });
            return;
        }

        if (pathname === API_PREFIX + '/library') {
            if (url.searchParams.get('force') === '1') scanLibrary({ force: true }).catch(() => {});
            sendJson(res, 200, {
                root: libraryState.root,
                roots: libraryState.roots,
                rootName: libraryState.rootName,
                scannedAt: libraryState.scannedAt,
                scanning: libraryState.scanning,
                progress: libraryState.progress,
                error: libraryState.error,
                needsSetup: ROOT_ENTRIES.length === 0,
                // 平台「可访问文件」授权已丢失（典型于卸载重装）：曲库根可能还读得动，
                // 但应用内目录浏览的可选范围来自授权列表，界面要提示去重新授权而不是显示空白。
                needsAuth: platformAuthorizedRoots().length === 0,
                stats: libraryState.stats,
                songs: libraryState.songs,
            });
            return;
        }

        if (pathname === API_PREFIX + '/rescan') {
            scanLibrary({ force: true }).catch(() => {});
            sendJson(res, 200, { ok: true, scanning: true });
            return;
        }

        // 当前曲库根目录（GET）与切换（POST），供「选择音乐目录」弹窗使用
        if (pathname === API_PREFIX + '/library/root') {
            const roots = resolveAccessibleRoots();
            if (req.method === 'POST') {
                let body;
                try {
                    body = await readJsonBody(req);
                } catch {
                    sendError(res, 400, 'invalid-body');
                    return;
                }
                const requested = typeof body?.path === 'string' ? body.path.trim() : '';
                if (!requested) {
                    sendError(res, 400, 'path-required');
                    return;
                }
                let real;
                try {
                    real = await fsp.realpath(path.resolve(requested));
                } catch {
                    sendError(res, 404, 'path-not-found');
                    return;
                }
                let stat;
                try {
                    stat = await fsp.stat(real);
                } catch {
                    sendError(res, 404, 'path-not-found');
                    return;
                }
                if (!stat.isDirectory()) {
                    sendError(res, 400, 'not-a-directory');
                    return;
                }
                if (!roots.some(root => isInsideRoot(real, root))) {
                    sendError(res, 403, 'path-not-accessible');
                    return;
                }
                try {
                    await fsp.access(real, fs.constants.R_OK);
                } catch {
                    sendError(res, 403, 'path-not-readable');
                    return;
                }
                switchMusicRoot(real);
                const saved = await persistMusicRoot(real);
                // 旧根的曲库快照与封面缓存对新根没有意义
                await fsp.rm(path.join(CACHE_DIR, 'library.json'), { force: true }).catch(() => {});
                await fsp.rm(path.join(CACHE_DIR, 'covers'), { recursive: true, force: true }).catch(() => {});
                scanLibrary({ force: true }).catch(() => {});
                log(`曲库根目录已切换：${real}（写入配置：${saved ? CONF_FILE : '否'}）`);
                sendJson(res, 200, {
                    ok: true,
                    root: MUSIC_ROOT, roots: MUSIC_ROOTS.slice(),
                    rootName: libraryState.rootName,
                    saved,
                    scanning: true,
                });
                return;
            }
            sendJson(res, 200, {
                ok: true,
                root: MUSIC_ROOT,
                // roots 只放「可浏览的根」：早前这里写了两遍 roots，前一份（曲库根数组）被这一份覆盖，
                // 前端拿到的一直是目录条目，别再让两个含义挤在同一个键上。
                roots: await rootEntriesOf(roots),
                rootName: libraryState.rootName,
                configuredRoots: MUSIC_ROOTS.slice(),
                configurable: Boolean(CONF_FILE),
                needsAuth: platformAuthorizedRoots().length === 0,
                scanning: libraryState.scanning,
            });
            return;
        }

        // 目录浏览：只列子文件夹，且只允许在已授权根目录之内
        if (pathname === API_PREFIX + '/fs/list') {
            const roots = resolveAccessibleRoots();
            const requested = (url.searchParams.get('path') || '').trim();
            const rootEntries = await rootEntriesOf(roots);

            if (!requested) {
                if (roots.length === 0) {
                    // 平台还没授权任何文件夹：如实回「没有可浏览范围」，
                    // 别拿一个兜底目录冒充，否则用户点进去必然 403。
                    sendJson(res, 200, { ok: true, path: '', parent: null, entries: [], roots: [], root: MUSIC_ROOT, needsAuth: true });
                    return;
                }
                if (roots.length > 1) {
                    // 有多个授权位置：先让用户挑一个根
                    sendJson(res, 200, { ok: true, path: '', parent: null, entries: rootEntries, roots: rootEntries, root: MUSIC_ROOT });
                    return;
                }
                sendJson(res, 200, {
                    ok: true,
                    path: roots[0],
                    parent: null,
                    entries: await listSubDirectories(roots[0]).catch(() => []),
                    roots: rootEntries,
                    root: MUSIC_ROOT,
                });
                return;
            }

            let real;
            try {
                real = await fsp.realpath(path.resolve(requested));
            } catch {
                sendError(res, 404, 'path-not-found');
                return;
            }
            if (!roots.some(root => isInsideRoot(real, root))) {
                sendError(res, 403, 'path-not-accessible');
                return;
            }
            try {
                await fsp.access(real, fs.constants.R_OK);
            } catch {
                sendError(res, 403, 'path-not-readable');
                return;
            }
            const entries = await listSubDirectories(real).catch((error) => {
                log(`列目录失败 ${real}: ${error.message}`);
                return null;
            });
            if (!entries) {
                sendError(res, 403, 'path-not-readable');
                return;
            }
            const parent = roots.includes(real) ? null : path.dirname(real);
            sendJson(res, 200, { ok: true, path: real, parent, entries, roots: rootEntries, root: MUSIC_ROOT });
            return;
        }

        if (pathname.startsWith(API_PREFIX + '/stream/')) {
            const id = pathname.slice((API_PREFIX + '/stream/').length);
            const relPath = url.searchParams.get('path');
            const abs = relPath ? safeJoinInsideRoot(relPath) : fileIndex.get(id);
            if (!abs) {
                res.writeHead(404).end('not found');
                return;
            }
            const ext = path.extname(abs).toLowerCase();
            await serveFileWithRange(req, res, abs, audioMimeByExt[ext] || 'application/octet-stream');
            return;
        }

        if (pathname.startsWith(API_PREFIX + '/cover/')) {
            const id = pathname.slice((API_PREFIX + '/cover/').length);
            const entry = coverIndex.get(id);
            if (!entry) {
                res.writeHead(404).end('not found');
                return;
            }
            if (entry.assetId) {
                const coverFile = path.join(CACHE_DIR, 'covers', entry.assetId.replace(/^folder-/, ''));
                if (fs.existsSync(coverFile)) {
                    await serveFileWithRange(req, res, coverFile, entry.mime);
                    return;
                }
                // 内嵌封面缓存丢失：按需重新解析
                const song = libraryState.songs.find(item => item.id === id);
                if (song) {
                    try {
                        const metadata = await parseFile(absPathOfRelPath(song.relPath));
                        const picture = metadata?.common?.picture?.[0];
                        if (picture?.data) {
                            const buffer = Buffer.isBuffer(picture.data) ? picture.data : Buffer.from(picture.data);
                            res.writeHead(200, {
                                'Content-Type': picture.format || 'image/jpeg',
                                'Content-Length': buffer.length,
                            }).end(buffer);
                            return;
                        }
                    } catch (error) {
                        log(`封面重建失败 ${song.relPath}: ${error.message}`);
                    }
                }
            }
            if (entry.filePath) {
                await serveFileWithRange(req, res, entry.filePath, entry.mime);
                return;
            }
            res.writeHead(404).end('not found');
            return;
        }

        if (pathname.startsWith(API_PREFIX + '/lyric/')) {
            const id = pathname.slice((API_PREFIX + '/lyric/').length);
            const lyricPath = lyricIndex.get(id);
            if (!lyricPath) {
                sendJson(res, 200, { ok: true, text: null });
                return;
            }
            try {
                const text = await fsp.readFile(lyricPath, 'utf8');
                sendJson(res, 200, { ok: true, text, fileName: path.basename(lyricPath), format: path.extname(lyricPath).slice(1) });
            } catch (error) {
                sendJson(res, 200, { ok: false, text: null, error: error.message });
            }
            return;
        }

        if (pathname === API_PREFIX + '/health') {
            sendJson(res, 200, {
                ok: true,
                root: MUSIC_ROOT, roots: MUSIC_ROOTS.slice(),
                songs: libraryState.songs.length,
                scanning: libraryState.scanning,
                scannedAt: libraryState.scannedAt,
                // needsSetup：曲库根为空，需要先授权 / 设置音乐文件夹。
                // 公开接口，只回数量不回具体路径，避免把存储目录结构泄露给未认证请求。
                needsSetup: ROOT_ENTRIES.length === 0,
                authorizedRootCount: resolveAccessibleRoots().length,
                error: libraryState.error,
            });
            return;
        }

        // 到这儿还匹配不上，说明是 /nas/api/ 下的未知接口
        sendError(res, 404, 'not-found');
    };
}

// ---------------------------------------------------------------------------
// 启动：TCP 直连 + 飞牛网关 socket
// ---------------------------------------------------------------------------

const server = http.createServer(createRequestHandler({ isGateway: false }));
let gatewayServer = null;

/**
 * 挂上 ${TRIM_APPDEST}/app.sock。
 * socket 文件是上次运行残留时先删掉，否则 listen 会 EADDRINUSE；
 * 监听成功后 chmod 0666 —— 网关进程和本进程通常不是同一个用户，权限不够连不上。
 */
async function startGatewayListener(socketPath) {
    const socketServer = http.createServer(createRequestHandler({ isGateway: true }));

    const removeStaleSocket = async () => {
        try {
            const stat = await fsp.lstat(socketPath);
            if (stat.isSocket() || stat.isFile()) await fsp.rm(socketPath, { force: true });
        } catch {
            // 不存在就不用管
        }
    };

    const listenOnce = () => new Promise((resolve, reject) => {
        const onError = (error) => {
            socketServer.off('listening', onListening);
            reject(error);
        };
        const onListening = () => {
            socketServer.off('error', onError);
            resolve();
        };
        socketServer.once('error', onError);
        socketServer.once('listening', onListening);
        socketServer.listen(socketPath);
    });

    try {
        await listenOnce();
    } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error;
        log(`网关 socket 已被占用，清理残留后重试：${socketPath}`);
        await removeStaleSocket();
        await listenOnce();
    }

    // listen 回调不代表 socket 文件真的落地了（长路径在 macOS 上会报 EADDRINUSE，
    // 某些内核还会静默失败）。这里必须眼见为实，否则前端会误以为网关通道可用。
    if (!fs.existsSync(socketPath)) {
        socketServer.close();
        throw new Error(`socket 文件未生成：${socketPath}`);
    }

    try {
        await fsp.chmod(socketPath, 0o666);
    } catch (error) {
        log(`网关 socket 授权失败（可能不影响使用）：${error.message}`);
    }
    gatewayServer = socketServer;
    log(`网关入口已监听 ${socketPath}（X-Trim-* 身份头只在此入口生效）`);
}

// 先修根目录再引导曲库：配置里的目录可能早就不存在（换存储 / 中文目录名），
// 这一手能把「扫描 0 首 + 点导入又提示没授权」的循环在启动时就掐掉。
(async () => {
    await migrateLegacyCache();
    await healMusicRoots();
    await bootstrapLibrary();
})().finally(async () => {
    // 账号表 / 会话表先读起来，避免第一批请求撞上未初始化
    await ensureDir(AUTH_DATA_DIR).catch(() => {});
    await authService.init().catch((error) => {
        log(`账号数据加载失败: ${error.message}`);
    });

    server.listen(PORT, HOST, () => {
        log(`服务已启动 http://${HOST}:${PORT}${BASE_PATH}/`);
        log(`音乐根目录（${ROOT_ENTRIES.length} 个）: ${ROOT_ENTRIES.map(item => item.abs).join(' | ') || '（未设置，等待平台授权）'}`);
        log(`平台授权目录变量：TRIM_DATA_ACCESSIBLE_PATHS=${process.env.TRIM_DATA_ACCESSIBLE_PATHS || '（空）'} TRIM_DATA_SHARE_PATHS=${process.env.TRIM_DATA_SHARE_PATHS || '（空）'}`);
        log(`前端产物: ${DIST_DIR}`);
        log(`账号数据目录: ${AUTH_DATA_DIR}`);
        log(`登录通道: 应用内账号密码${GATEWAY_SOCKET_PATH ? ' + NAS 账号（网关）' : '（未挂网关入口，NAS 账号一键登录不可用）'}`);
    });

    if (GATEWAY_SOCKET_PATH) {
        startGatewayListener(GATEWAY_SOCKET_PATH).catch((error) => {
            log(`网关入口启动失败（TCP 直连不受影响）: ${error.message}`);
        });
    }
});

process.on('SIGTERM', () => {
    log('收到 SIGTERM，关闭服务');
    gatewayServer?.close();
    server.close(() => process.exit(0));
});
