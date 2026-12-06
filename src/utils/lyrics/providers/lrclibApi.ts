import type { AmllDbPlatform } from '../../../types';

// src/utils/lyrics/providers/lrclibApi.ts
// LRCLIB 客户端：https://lrclib.net/docs
//
// LRCLIB 是公开的开放歌词库（可自由取用，无需授权密钥），收录的是社区贡献的同步歌词，
// 不涉及任何商业音乐平台的授权歌词，因此 soundbox 只用它作公开歌词来源。
//
// 请求路径：
// - 网页版由浏览器直连（API 返回 CORS *，允许 lrclib-client / x-user-agent 请求头）。
// - Electron 走主进程代理，带上可识别的客户端标识：LRCLIB 要求调用方标明自己是谁。

const LRCLIB_API_BASE_URL = 'https://lrclib.net';
// 搜一次要返回整批条目（每条都带歌词正文，常见两百多 KB），比按 id 取一条慢得多：
// 实测单条取词 2-6 秒，搜索 3-30 秒不等，所以搜索等的比取词长。
export const LRCLIB_SEARCH_TIMEOUT_MS = 12000;
export const LRCLIB_LYRICS_TIMEOUT_MS = 12000;
const LRCLIB_CLIENT_HEADER = 'Lrclib-Client';

// 搜索与取歌词返回的是同一种条目。搜索接口不返回 lyricsfile，取歌词接口返回。
export interface LrclibSongItem {
    id: number;
    name?: string | null;
    trackName: string;
    artistName: string;
    albumName?: string | null;
    duration?: number | null;
    instrumental?: boolean | null;
    hasWordSync?: boolean | null;
    plainLyrics?: string | null;
    syncedLyrics?: string | null;
    /** 逐词歌词文件（LRCLIB 自己的格式），只有取歌词接口会给。 */
    lyricsfile?: string | null;
}

// q 同时匹配曲名、歌手、专辑和歌词正文；track_name / artist_name / album_name 分别按字段匹配。
export type LrclibSearchParams =
    | { q: string }
    | { track_name: string; artist_name?: string; album_name?: string };

// 按字段精确查找一条：曲名、歌手、专辑、时长都对上（时长允许 ±2 秒）才返回，否则 404。
// 它一次只返回一条，比搜索轻得多，自动匹配知道这首歌的完整信息时走它。
export type LrclibSignatureParams = {
    track_name: string;
    artist_name?: string;
    album_name?: string;
    /** 秒，可带小数。 */
    duration?: number;
};

export const buildLrclibSearchUrl = (params: LrclibSearchParams): string => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value) {
            search.set(key, value);
        }
    }
    return `${LRCLIB_API_BASE_URL}/api/search?${search}`;
};

const setSignatureParam = (search: URLSearchParams, key: string, value: string | number | undefined): void => {
    if (typeof value === 'number' && Number.isFinite(value)) {
        search.set(key, String(value));
        return;
    }
    if (typeof value === 'string' && value.trim()) {
        search.set(key, value.trim());
    }
};

export const buildLrclibSignatureUrl = (params: LrclibSignatureParams): string => {
    const search = new URLSearchParams();
    setSignatureParam(search, 'track_name', params.track_name);
    setSignatureParam(search, 'artist_name', params.artist_name);
    setSignatureParam(search, 'album_name', params.album_name);
    setSignatureParam(search, 'duration', params.duration);
    return `${LRCLIB_API_BASE_URL}/api/get?${search}`;
};

export const buildLrclibLyricsUrl = (id: number | string): string => (
    `${LRCLIB_API_BASE_URL}/api/get/${encodeURIComponent(String(id))}`
);

// 例：soundbox/1.0.0。单测等没有构建常量的环境用固定名。
const getLrclibClientName = (): string => {
    if (typeof __APP_VERSION__ === 'undefined') {
        return 'soundbox';
    }
    return `soundbox/${__APP_VERSION__}`;
};

// 网页版直连时自己掐表；Electron 走主进程代理，超时由主进程按用途给（见 electron/main.cjs）。
async function requestLrclibApi(url: string, timeoutMs: number): Promise<{ status: number; bodyText: string }> {
    const clientName = getLrclibClientName();
    const electronBridge = typeof window === 'undefined' ? undefined : window.electron;
    if (electronBridge?.fetchLyricProxy) {
        const response = await electronBridge.fetchLyricProxy(url, {
            method: 'GET',
            headers: { [LRCLIB_CLIENT_HEADER]: clientName },
        });
        return { status: response.status, bodyText: response.bodyText };
    }

    const response = await fetch(url, {
        credentials: 'omit',
        headers: { [LRCLIB_CLIENT_HEADER]: clientName },
        signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, bodyText: await response.text() };
}

// 超时和断线值得再试一次：lrclib.net 的延迟抖动很大，同一个请求实测出现过 1.4 秒命中和
// 20 秒不返回两种结果，多试一次比把等待拉长更划算。404/429 之类是明确答复，不重试。
const isRetryableRequestError = (error: unknown): boolean => {
    if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
        return error.name === 'TimeoutError' || error.name === 'AbortError';
    }
    return error instanceof TypeError;
};

// 未收录（404）、限流（429）和其他非 200 都返回 null，不重试；
// 网络错误、超时和响应体不是 JSON 时抛出，由调用方记日志。
export async function getLrclibData<T>(url: string, timeoutMs: number): Promise<T | null> {
    let response: { status: number; bodyText: string };
    try {
        response = await requestLrclibApi(url, timeoutMs);
    } catch (error) {
        if (!isRetryableRequestError(error)) throw error;
        console.warn('[LRCLIB] Request failed, retrying once:', error);
        response = await requestLrclibApi(url, timeoutMs);
    }
    const { status, bodyText } = response;
    if (status === 429) {
        console.warn('[LRCLIB] Rate limited by lrclib.net');
    }
    if (status !== 200) {
        return null;
    }
    return JSON.parse(bodyText) as T;
}

// 仅供类型对齐：LRCLIB 不按平台收录，取歌词时用它自己的 id。
export type LrclibLyricsPlatform = AmllDbPlatform;
