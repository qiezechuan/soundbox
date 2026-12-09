// src/services/nasLibrary.ts
// 把后端曲库接口（server/nas-server.mjs）接进前端本地曲库：
//
//   后端扫描 NAS 音乐目录 → 前端拿到歌曲列表 → 换成本地曲库的 LocalSong 记录存进 IndexedDB。
//   播放地址、封面地址、歌词文本全部走 HTTP，不再依赖 File System Access API，
//   所以手机浏览器与飞牛 WebView 里也能用。
//
// 只有在后端注入了 window.__NAS_MUSIC__（见 nas-server 的 index.html 注入）时才启用；
// 普通网页部署（原项目的浏览器文件夹导入）保持原样。

import { syncInstallIdentity } from './installIdentityService';
import { updateNasScanProgress } from './nasScanProgress';
import type { LocalLibrarySnapshot, LocalLibrarySnapshotNode, LocalSong } from '../types';
import { deleteLocalSongs, getLocalSongs, saveLocalSongs } from './db';

// 与 localMusicService.ts 中的常量保持一致（不 import，避免循环依赖）
const LOCAL_MUSIC_UPDATED_EVENT = 'folia-local-music-updated';

/** 后端扫描进度：walk 阶段还不知道总量，parse 阶段才有 total。 */
interface NasScanProgressPayload {
    phase?: 'walk' | 'parse' | 'idle';
    total?: number;
    done?: number;
    cached?: number;
    failed?: number;
    startedAt?: number;
    elapsedMs?: number;
}

interface NasLibraryResponse {
    root: string;
    rootName: string;
    scannedAt: number;
    scanning: boolean;
    /** 扫描进度（后端 libraryState.progress），进度条据此渲染。 */
    progress?: NasScanProgressPayload;
    songs: NasSongPayload[];
    /** 后端没有任何可扫描的根目录（平台还没授权）时为 true。 */
    needsSetup?: boolean;
    error?: string | null;
}

interface NasSongPayload {
    id: string;
    relPath: string;
    fileName: string;
    folderName?: string;
    albumContextKey?: string;
    mimeType: string;
    fileSize: number;
    lastModified: number;
    duration: number;
    bitrate?: number;
    sampleRate?: number;
    bitDepth?: number;
    channels?: number;
    codec?: string;
    title: string;
    artist: string;
    album?: string;
    albumArtist?: string;
    trackNumber?: number;
    discNumber?: number;
    year?: number;
    genre?: string;
    replayGain?: number;
    replayGainTrackGain?: number;
    replayGainTrackPeak?: number;
    replayGainAlbumGain?: number;
    replayGainAlbumPeak?: number;
    coverAssetId?: string;
    lyricFileName?: string;
    hasLyric?: boolean;
}

export interface NasLibraryConfig {
    root: string;
    rootName: string;
    apiBase: string;
}

declare global {
    interface Window {
        __NAS_MUSIC__?: NasLibraryConfig;
    }
}

const API_BASE = (
    (typeof window !== 'undefined' ? window.__NAS_MUSIC__?.apiBase : undefined)
    || `${import.meta.env.BASE_URL.replace(/\/+$/, '')}/nas/api`
).replace(/\/+$/, '');

const coverUrlByAssetId = new Map<string, string>();
let nasSnapshots: LocalLibrarySnapshot[] | null = null;
let loadedRootName: string | null = null;
let loadPromise: Promise<void> | null = null;
/**
 * 后端是否存在可扫描的音乐根目录。
 * false：平台还没给本应用授权任何文件夹 —— 界面不该显示「导入文件夹 / 扫描」，
 * 而应该直接引导去系统设置授权，否则用户点哪个按钮都只会得到「没权限」。
 */
let nasNeedsSetup = false;

export const isNasLibraryUnconfigured = (): boolean => nasNeedsSetup;

export const isNasLibraryMode = (): boolean => (
    typeof window !== 'undefined' && Boolean(window.__NAS_MUSIC__)
);

export const getNasApiBase = (): string => API_BASE;

/** 64 位十六进制伪摘要：只为满足曲库 assetId 的格式要求，后端封面地址才是真正的身份。 */
const hash64 = (input: string): string => {
    let out = '';
    for (let seed = 1; seed <= 4; seed += 1) {
        let low = (0x811c9dc5 ^ (seed * 0x9e3779b1)) >>> 0;
        let high = (0x01000193 * seed) >>> 0;
        for (let index = 0; index < input.length; index += 1) {
            const code = input.charCodeAt(index);
            low = Math.imul(low ^ code, 16777619) >>> 0;
            high = Math.imul(high + code, 2654435761) >>> 0;
        }
        out += low.toString(16).padStart(8, '0') + high.toString(16).padStart(8, '0');
    }
    return out;
};

const nasAssetIdOf = (songPayloadId: string): string => `sha256:${hash64(songPayloadId)}`;

/** 曲库记录里的 filePath = `<rootName>/<relPath>`，反向剥掉根名即得后端相对路径。 */
export const getNasRelPath = (song: LocalSong): string | null => {
    const rootName = loadedRootName || window.__NAS_MUSIC__?.rootName || null;
    const filePath = song.filePath || '';
    if (!rootName || !filePath.startsWith(`${rootName}/`)) return null;
    return filePath.slice(rootName.length + 1);
};

export const getNasStreamUrl = (song: LocalSong): string | null => {
    const relPath = getNasRelPath(song);
    if (!relPath) return null;
    return `${API_BASE}/stream/${encodeURIComponent(song.id)}?path=${encodeURIComponent(relPath)}`;
};

export const resolveNasCoverUrl = (assetId: string | undefined): string | null => (
    assetId ? coverUrlByAssetId.get(assetId) || null : null
);

export const getNasSnapshots = (): LocalLibrarySnapshot[] | null => nasSnapshots;

const lyricFormatOf = (fileName: string | undefined): LocalSong['localLyricsFormat'] => {
    const ext = (fileName || '').slice(fileName ? fileName.lastIndexOf('.') + 1 : 0).toLowerCase();
    switch (ext) {
        case 'vtt': return 'vtt';
        case 'ttml': return 'ttml';
        case 'yrc': return 'yrc';
        case 'qrc': return 'qrc';
        case 'krc': return 'krc';
        default: return undefined; // .lrc 及无后缀按默认 LRC 处理
    }
};

const toLocalSong = (payload: NasSongPayload, rootName: string, addedAt: number): LocalSong => {
    const coverAssetId = payload.coverAssetId ? nasAssetIdOf(payload.id) : undefined;
    if (coverAssetId) {
        coverUrlByAssetId.set(coverAssetId, `${API_BASE}/cover/${encodeURIComponent(payload.id)}`);
    }

    return {
        // nas- 前缀用于区分本机文件夹导入的旧记录
        id: `nas-${payload.id}`,
        fileName: payload.fileName,
        filePath: `${rootName}/${payload.relPath}`,
        duration: payload.duration,
        fileSize: payload.fileSize,
        fileLastModified: payload.lastModified,
        fileSignature: `${payload.fileSize}:${payload.lastModified}`,
        mimeType: payload.mimeType,
        bitrate: payload.bitrate,
        addedAt,
        title: payload.title || payload.fileName,
        titleOrigin: 'import',
        importedMetadata: {
            title: payload.title || payload.fileName,
            titleSource: payload.title && payload.title !== payload.fileName.replace(/\.[^.]+$/, '') ? 'embedded' : 'filename',
            artistNames: payload.artist ? [payload.artist] : [],
            albumName: payload.album || undefined,
        },
        trackNumber: payload.trackNumber,
        discNumber: payload.discNumber,
        albumContextKey: payload.albumContextKey,
        replayGain: payload.replayGain ?? payload.replayGainTrackGain,
        replayGainTrackGain: payload.replayGainTrackGain ?? payload.replayGain,
        replayGainTrackPeak: payload.replayGainTrackPeak,
        replayGainAlbumGain: payload.replayGainAlbumGain,
        replayGainAlbumPeak: payload.replayGainAlbumPeak,
        genre: payload.genre || undefined,
        folderName: payload.folderName || rootName,
        localCoverAssetId: coverAssetId,
        hasLocalLyrics: Boolean(payload.hasLyric),
    };
};

// 扫描回答的是「文件是什么」，匹配结果和用户选择回答的是「这首歌被认成了什么」，两者分开存：
// 每次 /library 都按扫描结果全量重建记录，若不把后者接过来，匹配好的歌词与封面会被下一次入库清空，
// 于是每切一首歌又从头匹配一遍（表现为反复提示「正在匹配歌词和封面」）。
const CARRIED_MATCH_FIELDS = [
    'matchedLyrics',
    'matchedIsPureMusic',
    'matchedLyricsSongId',
    'matchedLyricsSource',
    'matchedLyricsProviderPlatform',
    'hasManualLyricSelection',
    'markedPureMusic',
    'noAutoMatch',
    'onlineMetadata',
    'useOnlineCover',
    'lyricsSource',
    'autoMatchMissedAt',
    'autoMatchPolicyVersion',
] as const;

/** 把上一次入库后产生、扫描无法重建的字段接到新记录上。文件本身变了就作废重来。 */
const carryOverMatchedMetadata = (next: LocalSong, previous?: LocalSong): LocalSong => {
    if (!previous || previous.fileSignature !== next.fileSignature) {
        return next;
    }
    const carried: Record<string, unknown> = {};
    for (const field of CARRIED_MATCH_FIELDS) {
        const value = (previous as unknown as Record<string, unknown>)[field];
        if (value !== undefined) {
            carried[field] = value;
        }
    }
    return { ...next, ...carried } as LocalSong;
};

/** 由歌曲相对路径聚合出目录树，供库的文件夹视图使用。 */
const buildSnapshots = (payloads: NasSongPayload[], rootName: string, scannedAt: number): LocalLibrarySnapshot[] => {
    const root: LocalLibrarySnapshotNode = {
        name: rootName,
        relativePath: rootName,
        hash: '',
        files: [],
        children: [],
    };
    const dirNodeCache = new Map<string, LocalLibrarySnapshotNode>([[rootName, root]]);

    const ensureDir = (dirRelPath: string): LocalLibrarySnapshotNode => {
        const fullPath = dirRelPath ? `${rootName}/${dirRelPath}` : rootName;
        const cached = dirNodeCache.get(fullPath);
        if (cached) return cached;

        const segments = (dirRelPath || '').split('/').filter(Boolean);
        let node = root;
        let walked = '';
        for (const segment of segments) {
            walked = walked ? `${walked}/${segment}` : segment;
            const nodePath = `${rootName}/${walked}`;
            let child = dirNodeCache.get(nodePath);
            if (!child) {
                child = {
                    name: segment,
                    relativePath: nodePath,
                    hash: '',
                    files: [],
                    children: [],
                };
                node.children.push(child);
                dirNodeCache.set(nodePath, child);
            }
            node = child;
        }
        return node;
    };

    for (const payload of payloads) {
        const dirRelPath = payload.relPath.includes('/') ? payload.relPath.slice(0, payload.relPath.lastIndexOf('/')) : '';
        ensureDir(dirRelPath).files.push({
            name: payload.fileName,
            relativePath: `${rootName}/${payload.relPath}`,
            kind: 'audio',
            size: payload.fileSize,
            lastModified: payload.lastModified,
            signature: `${payload.fileSize}:${payload.lastModified}`,
        });
    }

    return [{
        rootFolderName: rootName,
        scannedAt,
        tree: root,
    }];
};

/** 后端返回的歌词文本写进曲库记录，供歌词面板直接使用。 */
const attachLyrics = async (songs: LocalSong[], payloads: NasSongPayload[]) => {
    const lyricPayloads = payloads.filter(payload => payload.hasLyric);
    if (!lyricPayloads.length) return;
    const songById = new Map(songs.map(song => [song.id, song]));
    const updated: LocalSong[] = [];
    const concurrency = 6;
    let cursor = 0;

    const worker = async () => {
        while (cursor < lyricPayloads.length) {
            const payload = lyricPayloads[cursor++];
            const song = songById.get(`nas-${payload.id}`);
            if (!song) continue;
            try {
                const response = await fetch(`${API_BASE}/lyric/${encodeURIComponent(payload.id)}`);
                const data = await response.json() as { text?: string | null };
                if (!data?.text) continue;
                song.localLyricsContent = data.text;
                song.localLyricsFormat = lyricFormatOf(payload.lyricFileName);
                song.localLyricsOrigin = 'sidecar';
                song.hasLocalLyrics = true;
                updated.push(song);
            } catch {
                // 歌词缺失不影响播放
            }
        }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, lyricPayloads.length) }, worker));
    if (updated.length) await saveLocalSongs(updated);
};

/** 清掉原浏览器文件夹导入留下的旧记录（只动曲库索引，不碰任何音频文件）。 */
const pruneStaleSongs = async (keepIds: Set<string>) => {
    const songs = await getLocalSongs();
    const staleIds = songs.filter(song => !keepIds.has(song.id)).map(song => song.id);
    if (staleIds.length) {
        await deleteLocalSongs(staleIds);
        console.log(`[NasLibrary] 已清理 ${staleIds.length} 条失效曲库记录`);
    }
};

/** 进度轮询只需要这三个字段：扫完之前不必把整份曲库搬过来。 */
type NasScanProbe = Pick<NasLibraryResponse, 'scanning' | 'progress' | 'rootName'>;

/** 把 /library 的 scanning + progress 灌进进度 store；扫描一结束就收起进度条。 */
const syncNasProgress = (data: NasScanProbe): void => {
    const raw: NasScanProgressPayload = data.progress || {};
    updateNasScanProgress({
        active: Boolean(data.scanning),
        phase: raw.phase,
        total: raw.total,
        done: raw.done,
        cached: raw.cached,
        failed: raw.failed,
        startedAt: raw.startedAt,
        elapsedMs: raw.elapsedMs,
        rootName: data.rootName || undefined,
    });
};

export const reloadNasLibrary = async (): Promise<void> => {
    if (!isNasLibraryMode()) return;
    const response = await fetch(`${API_BASE}/library?force=1`);
    if (!response.ok) throw new Error(`曲库接口返回 ${response.status}`);
    const data = await response.json() as NasLibraryResponse;
    syncNasProgress(data);
    await applyLibrary(data);
    // force=1 只是「开始扫」，返回的是扫描前的旧快照：继续盯着后端，扫完再灌一次，顺便喂进度条
    if (data.scanning) watchNasScanInBackground();
};

const applyLibrary = async (data: NasLibraryResponse) => {
    nasNeedsSetup = Boolean(data.needsSetup);
    syncNasProgress(data);
    const rootName = data.rootName || 'Music';
    loadedRootName = rootName;
    const addedAt = Date.now();
    // 一台一首歌的匹配结果得在多次入库之间活下来，见 carryOverMatchedMetadata。
    const previousById = new Map((await getLocalSongs()).map(song => [song.id, song]));
    const songs = data.songs.map(payload => {
        const next = toLocalSong(payload, rootName, addedAt);
        return carryOverMatchedMetadata(next, previousById.get(next.id));
    });
    nasSnapshots = buildSnapshots(data.songs, rootName, data.scannedAt || Date.now());

    // 切根或删歌后旧记录会留下「幽灵歌曲」：播放时 404、封面空。按本次快照 id 全量对齐。
    await pruneStaleSongs(new Set(songs.map(song => song.id)));
    for (let index = 0; index < songs.length; index += 500) {
        await saveLocalSongs(songs.slice(index, index + 500));
    }
    window.dispatchEvent(new Event(LOCAL_MUSIC_UPDATED_EVENT));
    console.log(`[NasLibrary] 已载入 ${songs.length} 首（根目录 ${rootName}）`);

    // 歌词单独补齐，避免拖慢首屏
    attachLyrics(songs, data.songs)
        .then(async () => {
            window.dispatchEvent(new Event(LOCAL_MUSIC_UPDATED_EVENT));
            // 补齐本地歌词后再统一跑在线匹配：把「每切一首等一次」挪到入库之后一次性做完。
            const { scheduleLocalLibraryAutoMatch } = await import('./localLibraryAutoMatch');
            scheduleLocalLibraryAutoMatch(1500);
        })
        .catch(error => console.warn('[NasLibrary] 歌词补齐失败', error));
};

export const initNasLibrary = (): Promise<void> => {
    if (!isNasLibraryMode()) return Promise.resolve();
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
        try {
            // 先判「是不是重装过」：重装后上一份浏览器曲库与歌单要清掉，才不会出现「删了数据又还在」
            await syncInstallIdentity();
            const response = await fetch(`${API_BASE}/library`);
            if (!response.ok) throw new Error(`曲库接口返回 ${response.status}`);
            const data = await response.json() as NasLibraryResponse;
            syncNasProgress(data);
            await applyLibrary(data);
            // 首启动时后端往往正扫着（返回的是空库或上次的旧快照）：盯着它，扫完自动刷新 + 走进度条
            if (data.scanning) watchNasScanInBackground();
        } catch (error) {
            console.error('[NasLibrary] 载入曲库失败', error);
            loadPromise = null;
        }
    })();
    return loadPromise;
};

/** NAS 模式下由后端决定曲库内容，界面上的“重新扫描”直接触发后端重扫。 */
export const rescanNasLibrary = async (): Promise<void> => {
    if (!isNasLibraryMode()) return;
    // 面板模式的「刷新」：先让后端真的重扫，再等它扫完把新曲库灌进索引。
    // 只发一次 /library?force=1 不行——那个接口立即返回扫描前的旧快照，界面就看不到新歌。
    await fetch(`${API_BASE}/rescan`, { method: 'POST' }).catch(() => undefined);
    await pollNasLibraryUntilScanned({ waitForStart: true });
};

// ---------------------------------------------------------------------------
// 目录浏览与曲库根目录切换（「选择音乐目录」弹窗，参考飞牛音乐的音乐文件夹设置）
// ---------------------------------------------------------------------------

export interface NasDirectoryEntry {
    name: string;
    path: string;
    /** 该目录下直接放着几首音频：列表里用来把有歌的目录排前面。 */
    audioCount: number;
}

export interface NasDirectoryListing {
    /** 当前列出的目录；空串表示还没有进入任何根（先让用户挑起始位置）。 */
    path: string;
    /** 上一级；null 表示已经到了可浏览范围的顶端。 */
    parent: string | null;
    entries: NasDirectoryEntry[];
    roots: NasDirectoryEntry[];
    /** 后端当前使用的曲库根目录。 */
    root: string;
    /**
     * true 表示平台还没给本应用授权任何文件夹（可浏览范围为空）。
     * 这不是「读不到」，界面上要引导去授权，而不是显示「没有权限」让用户反复重试。
     */
    needsAuth?: boolean;
}

export type NasDirectoryErrorCode = 'forbidden' | 'missing' | 'failed';

/** 目录接口的失败原因：UI 据此给出「先去授权这个文件夹」之类的提示。 */
export class NasDirectoryError extends Error {
    code: NasDirectoryErrorCode;

    constructor(code: NasDirectoryErrorCode, message: string) {
        super(message);
        this.name = 'NasDirectoryError';
        this.code = code;
    }
}

const directoryErrorOf = (status: number): NasDirectoryError => {
    // 403 只可能来自「越出可访问范围」：音悦以独立用户运行，NAS 目录必须由平台授权后才可读。
    // 文案要指向真正能解决问题的地方（系统设置里的应用授权），否则用户会以为应用自己就能开权限。
    if (status === 403) return new NasDirectoryError('forbidden', '这个文件夹不在音悦的可访问范围内，需要先在「系统设置 → 应用 → 音悦 → 可访问文件」里授权');
    if (status === 404) return new NasDirectoryError('missing', '文件夹不存在或已被移除');
    return new NasDirectoryError('failed', '读取文件夹失败，请稍后重试');
};

/** 列出可浏览的目录（只列子文件夹）。不传 path 时先回起始位置。 */
export const listNasDirectories = async (dirPath?: string): Promise<NasDirectoryListing> => {
    const query = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
    const response = await fetch(`${API_BASE}/fs/list${query}`);
    if (!response.ok) throw directoryErrorOf(response.status);
    const data = await response.json() as Partial<NasDirectoryListing>;
    return {
        path: data.path || '',
        parent: data.parent ?? null,
        entries: Array.isArray(data.entries) ? data.entries : [],
        roots: Array.isArray(data.roots) ? data.roots : [],
        root: data.root || '',
        needsAuth: Boolean((data as { needsAuth?: boolean }).needsAuth),
    };
};

export interface NasRootSwitchResult {
    root: string;
    rootName: string;
    /** 是否写进了应用配置（写进去重启后仍生效）。 */
    saved: boolean;
}

/** 切换曲库根目录；后端会清缓存并重新扫描，这里随后轮询到扫描结束再刷新曲库。 */
export const switchNasLibraryRoot = async (rootPath: string): Promise<NasRootSwitchResult> => {
    const response = await fetch(`${API_BASE}/library/root`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: rootPath }),
    });
    if (!response.ok) throw directoryErrorOf(response.status);
    const data = await response.json() as Partial<NasRootSwitchResult>;
    if (!data.root || !data.rootName) throw new NasDirectoryError('failed', '切换音乐目录失败');
    void pollNasLibraryUntilScanned();
    return { root: data.root, rootName: data.rootName, saved: Boolean(data.saved) };
};

/** 切根后重扫可能很久：轮询到扫描结束再把新曲库灌进本地索引（不阻塞调用方）。 */
const pollNasLibraryUntilScanned = async (options?: { waitForStart?: boolean }) => {
    const deadline = Date.now() + 10 * 60 * 1000;
    // 首轮要确认扫描真的开始了：/library 在扫描未置位时立刻返回旧快照，把它当结果就等于没刷新。
    // 但扫描也可能在两次探测之间就跑完，所以只给「等它开始」15 秒，超时以当时的结果为准。
    const startDeadline = Date.now() + 15 * 1000;
    let sawScanning = options?.waitForStart !== true;
    while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, sawScanning ? 1000 : 500));
        try {
            // 扫描期间只探进度：整份曲库在大库上就是几 MB，一秒搬一次等于自己给自己限速。
            const probe = await fetch(`${API_BASE}/scan-progress`);
            if (!probe.ok) continue;
            const scanState = await probe.json() as NasScanProbe;
            syncNasProgress(scanState);
            if (scanState.scanning) {
                sawScanning = true;
                continue;
            }
            if (!sawScanning && Date.now() < startDeadline) continue;
            // 扫完了（或本来就空闲）再拉一次全量，灌进本地索引
            const response = await fetch(`${API_BASE}/library`);
            if (!response.ok) continue;
            const data = await response.json() as NasLibraryResponse;
            syncNasProgress(data);
            await applyLibrary(data);
            return;
        } catch {
            // 后端还在扫描或暂时不可达：继续等
        }
    }
};

let backgroundScanWatch: Promise<void> | null = null;

/**
 * 后端正在扫描时挂一个后台轮询：既是进度条唯一的数据来源，也负责扫完自动把新曲库灌进来
 * （首启动最常见的场景就是「界面先拿到空库，后台还在扫」）。重复调用不会叠加轮询。
 */
const watchNasScanInBackground = (): void => {
    if (backgroundScanWatch) return;
    backgroundScanWatch = pollNasLibraryUntilScanned({ waitForStart: false })
        .catch(() => undefined)
        .finally(() => { backgroundScanWatch = null; });
};
