// src/services/nasLibrary.ts
// 把后端曲库接口（server/nas-server.mjs）接进前端本地曲库：
//
//   后端扫描 NAS 音乐目录 → 前端拿到歌曲列表 → 换成本地曲库的 LocalSong 记录存进 IndexedDB。
//   播放地址、封面地址、歌词文本全部走 HTTP，不再依赖 File System Access API，
//   所以手机浏览器与飞牛 WebView 里也能用。
//
// 只有在后端注入了 window.__NAS_MUSIC__（见 nas-server 的 index.html 注入）时才启用；
// 普通网页部署（原项目的浏览器文件夹导入）保持原样。

import type { LocalLibrarySnapshot, LocalLibrarySnapshotNode, LocalSong } from '../types';
import { deleteLocalSongs, getLocalSongs, saveLocalSongs } from './db';

// 与 localMusicService.ts 中的常量保持一致（不 import，避免循环依赖）
const LOCAL_MUSIC_UPDATED_EVENT = 'folia-local-music-updated';

interface NasLibraryResponse {
    root: string;
    rootName: string;
    scannedAt: number;
    scanning: boolean;
    songs: NasSongPayload[];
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

const API_BASE = `${import.meta.env.BASE_URL.replace(/\/+$/, '')}/nas/api`;

const coverUrlByAssetId = new Map<string, string>();
let nasSnapshots: LocalLibrarySnapshot[] | null = null;
let loadedRootName: string | null = null;
let loadPromise: Promise<void> | null = null;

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
const pruneLegacySongs = async () => {
    const songs = await getLocalSongs();
    const legacyIds = songs.filter(song => !song.id.startsWith('nas-')).map(song => song.id);
    if (legacyIds.length) {
        await deleteLocalSongs(legacyIds);
        console.log(`[NasLibrary] 已清理 ${legacyIds.length} 条旧曲库记录`);
    }
};

export const reloadNasLibrary = async (): Promise<void> => {
    if (!isNasLibraryMode()) return;
    const response = await fetch(`${API_BASE}/library?force=1`);
    if (!response.ok) throw new Error(`曲库接口返回 ${response.status}`);
    await applyLibrary(await response.json() as NasLibraryResponse);
};

const applyLibrary = async (data: NasLibraryResponse) => {
    const rootName = data.rootName || 'Music';
    loadedRootName = rootName;
    const addedAt = Date.now();
    const songs = data.songs.map(payload => toLocalSong(payload, rootName, addedAt));
    nasSnapshots = buildSnapshots(data.songs, rootName, data.scannedAt || Date.now());

    await pruneLegacySongs();
    for (let index = 0; index < songs.length; index += 500) {
        await saveLocalSongs(songs.slice(index, index + 500));
    }
    window.dispatchEvent(new Event(LOCAL_MUSIC_UPDATED_EVENT));
    console.log(`[NasLibrary] 已载入 ${songs.length} 首（根目录 ${rootName}）`);

    // 歌词单独补齐，避免拖慢首屏
    attachLyrics(songs, data.songs)
        .then(() => window.dispatchEvent(new Event(LOCAL_MUSIC_UPDATED_EVENT)))
        .catch(error => console.warn('[NasLibrary] 歌词补齐失败', error));
};

export const initNasLibrary = (): Promise<void> => {
    if (!isNasLibraryMode()) return Promise.resolve();
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
        try {
            const response = await fetch(`${API_BASE}/library`);
            if (!response.ok) throw new Error(`曲库接口返回 ${response.status}`);
            await applyLibrary(await response.json() as NasLibraryResponse);
        } catch (error) {
            console.error('[NasLibrary] 载入曲库失败', error);
            loadPromise = null;
        }
    })();
    return loadPromise;
};

/** NAS 模式下由后端决定曲库内容，界面上的“重新扫描”直接触发后端重扫。 */
export const rescanNasLibrary = async (): Promise<void> => {
    await reloadNasLibrary();
};
