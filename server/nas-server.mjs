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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.resolve(process.env.FOLIA_DIST || path.join(PROJECT_ROOT, 'dist'));
const CACHE_DIR = path.resolve(process.env.FOLIA_CACHE_DIR || path.join(PROJECT_ROOT, '.nas-cache'));

const PORT = Number(process.env.PORT || 8099);
const HOST = process.env.HOST || '127.0.0.1';
const BASE_PATH = normalizeBasePath(process.env.FOLIA_BASE_PATH || '/music');
const API_PREFIX = `${BASE_PATH}/nas/api`;

const MUSIC_ROOT_RAW = process.env.NAS_MUSIC_ROOT || path.join(os.homedir(), 'Music');
const MUSIC_ROOT = path.resolve(MUSIC_ROOT_RAW);

const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.wav', '.ogg', '.opus', '.aac']);
// 与前端 src/services/localMusicService.ts 的歌词格式优先级保持一致
const LYRIC_EXT = ['.lrc', '.vtt', '.ttml', '.qrc', '.yrc', '.krc'];
const COVER_NAMES = ['cover.png', 'cover.jpg', 'cover.jpeg'];
const SCAN_CONCURRENCY = 8;

function normalizeBasePath(value) {
    const trimmed = String(value || '').trim();
    if (!trimmed || trimmed === '/') return '';
    return `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
}

const log = (...args) => console.log('[NAS-Music]', ...args);

// ---------------------------------------------------------------------------
// 曲库扫描
// ---------------------------------------------------------------------------

/** @type {Map<string, {size:number, mtimeMs:number, song:object}>} relPath → 已解析结果 */
const metaCache = new Map();
/** @type {Map<string, {filePath:string, mime:string, assetId:string}>} 歌曲 id → 封面来源 */
const coverIndex = new Map();
/** @type {Map<string, string>} 歌曲 id → 歌词文件绝对路径 */
const lyricIndex = new Map();
/** @type {Map<string, string>} id → 音频绝对路径 */
const fileIndex = new Map();

const libraryState = {
    root: MUSIC_ROOT,
    rootName: path.basename(MUSIC_ROOT),
    scannedAt: 0,
    scanning: false,
    error: null,
    songs: [],
    stats: { total: 0, parsed: 0, skipped: 0, failed: 0 },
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

/** 递归收集音频文件与同目录歌词 / 封面文件。 */
async function walk(dirAbs, dirRel, out, ignoredDirs, walkStats) {
    let entries;
    try {
        entries = await fsp.readdir(dirAbs, { withFileTypes: true });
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

    for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const childAbs = path.join(dirAbs, entry.name);
        if (entry.isDirectory()) {
            const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
            if (ignoredDirs.has(childRel)) continue;
            await walk(childAbs, childRel, out, ignoredDirs, walkStats);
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

async function parseOne(entry, coverAssetDir) {
    const stat = await fsp.stat(entry.absPath);
    const cached = metaCache.get(entry.relPath);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
        return cached.song;
    }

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
    const picture = collectPicture(metadata, entry.folderCover);
    if (picture) {
        if (picture.buffer) {
            // 内嵌封面：内容寻址落盘，前端按 assetId 取图
            coverAssetId = crypto.createHash('sha1').update(picture.buffer).digest('hex').slice(0, 16);
            const coverFile = path.join(coverAssetDir, coverAssetId);
            try {
                await fsp.writeFile(coverFile, picture.buffer);
            } catch (error) {
                if (error.code !== 'EEXIST') log(`封面落盘失败 ${entry.relPath}: ${error.message}`);
            }
            coverIndex.set(id, { assetId: coverAssetId, mime: picture.mime });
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

    metaCache.set(entry.relPath, { size: stat.size, mtimeMs: stat.mtimeMs, song });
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
        try {
            await fsp.mkdir(CACHE_DIR, { recursive: true });
            const coverAssetDir = path.join(CACHE_DIR, 'covers');
            await fsp.mkdir(coverAssetDir, { recursive: true });

            const entries = [];
            const walkStats = { unreadable: 0, firstError: '' };
            await walk(MUSIC_ROOT, '', entries, new Set(), walkStats);
            log(`发现 ${entries.length} 个音频文件，开始解析元数据…`);

            // 目录读不到（权限 / 不存在）时不能静默当成"空曲库"，否则用户只看到"扫描不出来"。
            if (entries.length === 0 && walkStats.unreadable > 0) {
                libraryState.error = `音乐目录无法读取（${walkStats.firstError}），请确认路径存在、且已在应用设置里给音舱授权该文件夹`;
                log(`警告：${libraryState.error}`);
            }

            if (walkStats.unreadable > 0) {
                log(`共 ${walkStats.unreadable} 个目录不可读，首个：${walkStats.firstError}`);
            }

            coverIndex.clear();
            lyricIndex.clear();
            fileIndex.clear();

            const songs = [];
            let failed = 0;
            await runWithConcurrency(entries, SCAN_CONCURRENCY, async (entry) => {
                try {
                    songs.push(await parseOne(entry, coverAssetDir));
                } catch (error) {
                    failed += 1;
                    log(`解析失败 ${entry.relPath}: ${error.message}`);
                }
            });

            songs.sort((left, right) => left.relPath.localeCompare(right.relPath, 'zh-Hans-CN'));
            libraryState.songs = songs;
            libraryState.scannedAt = Date.now();
            libraryState.stats = { total: songs.length, parsed: songs.length, skipped: entries.length - songs.length, failed };
            log(`扫描完成：${songs.length} 首，失败 ${failed}，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);

            await fsp.writeFile(
                path.join(CACHE_DIR, 'library.json'),
                JSON.stringify({ scannedAt: libraryState.scannedAt, root: MUSIC_ROOT, songs }),
            );
        } catch (error) {
            libraryState.error = error.message;
            log(`扫描失败: ${error.stack || error.message}`);
        } finally {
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
        const cachedRoot = cached.root ? path.resolve(cached.root) : '';
        // 换了音乐目录后，旧索引里的 relPath 全部失效（拼出来的绝对路径指向旧目录），
        // 继续复用只会让界面显示一堆点不开的歌，所以根目录一变就丢弃缓存并清掉封面。
        if (cachedRoot && cachedRoot !== MUSIC_ROOT) {
            log(`曲库根目录已变更（${cachedRoot} → ${MUSIC_ROOT}），丢弃旧缓存并全量重扫`);
            await fsp.rm(path.join(CACHE_DIR, 'library.json'), { force: true });
            await fsp.rm(path.join(CACHE_DIR, 'covers'), { recursive: true, force: true });
        } else if (Array.isArray(cached.songs)) {
            libraryState.songs = cached.songs;
            libraryState.scannedAt = cached.scannedAt || 0;
            libraryState.stats = { total: cached.songs.length, parsed: cached.songs.length, skipped: 0, failed: 0 };
            cached.songs.forEach(song => fileIndex.set(song.id, path.join(MUSIC_ROOT, song.relPath)));
            log(`载入缓存曲库 ${cached.songs.length} 首`);
        }
    } catch {
        // 首次运行没有缓存，忽略
    }
    scanLibrary().catch(() => {});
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
    const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const abs = path.resolve(MUSIC_ROOT, normalized);
    if (abs !== MUSIC_ROOT && !abs.startsWith(MUSIC_ROOT + path.sep)) return null;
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
function injectRuntimeConfig(html) {
    const config = {
        root: libraryState.root,
        rootName: libraryState.rootName,
        apiBase: API_PREFIX,
        basePath: BASE_PATH,
    };
    const script = `<script>window.__NAS_MUSIC__=${JSON.stringify(config).replace(/</g, '\\u003c')};</script>`;
    if (html.includes('</head>')) return html.replace('</head>', `${script}</head>`);
    return script + html;
}

async function serveIndexHtml(res) {
    const indexPath = path.join(DIST_DIR, 'index.html');
    try {
        const html = await fsp.readFile(indexPath, 'utf-8');
        res.writeHead(200, { 'Content-Type': STATIC_MIME['.html'], 'Cache-Control': 'no-store' }).end(injectRuntimeConfig(html));
    } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('dist/index.html 不存在，请先执行 npm run build');
    }
}

async function serveStatic(req, res, urlPath) {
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
        await serveIndexHtml(res);
        return;
    }

    if (path.basename(abs) === 'index.html') {
        await serveIndexHtml(res);
        return;
    }

    const mime = STATIC_MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size, 'Cache-Control': 'public, max-age=600' });
    fs.createReadStream(abs).pipe(res);
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);

    // 无尾斜杠的基础路径重定向，保证前端相对资源解析正确
    if (BASE_PATH && pathname === BASE_PATH) {
        res.writeHead(307, { Location: `${BASE_PATH}/${url.search}` }).end();
        return;
    }

    if (pathname === API_PREFIX + '/library') {
        if (url.searchParams.get('force') === '1') scanLibrary({ force: true }).catch(() => {});
        sendJson(res, 200, {
            root: libraryState.root,
            rootName: libraryState.rootName,
            scannedAt: libraryState.scannedAt,
            scanning: libraryState.scanning,
            error: libraryState.error,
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
                    const metadata = await parseFile(path.join(MUSIC_ROOT, song.relPath));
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
            root: MUSIC_ROOT,
            songs: libraryState.songs.length,
            scanning: libraryState.scanning,
            scannedAt: libraryState.scannedAt,
        });
        return;
    }

    await serveStatic(req, res, pathname);
});

bootstrapLibrary().finally(() => {
    server.listen(PORT, HOST, () => {
        log(`服务已启动 http://${HOST}:${PORT}${BASE_PATH}/`);
        log(`音乐根目录: ${MUSIC_ROOT}`);
        log(`前端产物: ${DIST_DIR}`);
    });
});

process.on('SIGTERM', () => {
    log('收到 SIGTERM，关闭服务');
    server.close(() => process.exit(0));
});
