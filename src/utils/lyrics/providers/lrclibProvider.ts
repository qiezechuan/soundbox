import type { Line, LyricData, Word } from '../../../types';
import { finalizeParsedLyricLines, parseLyricsByFormat } from '../parserCore';
import {
    buildLrclibLyricsUrl,
    buildLrclibSearchUrl,
    buildLrclibSignatureUrl,
    getLrclibData,
    LRCLIB_LYRICS_TIMEOUT_MS,
    LRCLIB_SEARCH_TIMEOUT_MS,
    type LrclibSearchParams,
    type LrclibSignatureParams,
    type LrclibSongItem,
} from './lrclibApi';

// src/utils/lyrics/providers/lrclibProvider.ts
// LRCLIB 歌词：按它自己的条目 id 取歌词，按曲名/歌手搜条目。
//
// 一条条目可能同时给出两种歌词：
// - syncedLyrics：LRC 逐行时间轴，直接交给 lrc 解析器。
// - lyricsfile：LRCLIB 的逐词文件（YAML 风格），能解析出逐词时间轴时优先用它，
//   因为逐词渲染比逐行更贴合播放器；解析不出词级就退回 LRC。
// 只有文本没有时间轴（plainLyrics）的条目不用：播放器逐行逐词滚动，无时间轴无法渲染。

const LRCLIB_CACHE_LIMIT = 200;

export interface LrclibLyricFetch {
    lyrics: LyricData | null;
    /** 条目自报的纯音乐：只能说明这版录音可能没人声，不能据此断定整首歌没有歌词。 */
    isPureMusic: boolean;
}

// 取歌词的缓存：同一条目并发请求只发一次。超期淘汰最旧的一条。
const lyricsCache = new Map<number, Promise<LrclibLyricFetch>>();
// 精确查找的缓存：键是整条请求 URL，同一签名并发只发一次。
const signatureCache = new Map<string, Promise<LrclibSignatureFetch>>();

export const clearLrclibLyricsCache = (): void => {
    lyricsCache.clear();
    signatureCache.clear();
};

interface RawLyricsFileWord {
    text: string;
    startMs?: number;
}

interface RawLyricsFileLine {
    text: string;
    startMs?: number;
    endMs?: number;
    words: RawLyricsFileWord[];
}

const unquote = (raw: string): string => {
    const trimmed = raw.trim();
    const quote = trimmed[0];
    if ((quote === "'" || quote === '"') && trimmed.length > 1 && trimmed.endsWith(quote)) {
        const inner = trimmed.slice(1, -1);
        return quote === "'" ? inner.replace(/''/g, "'") : inner.replace(/\\(["\\])/g, '$1');
    }
    return trimmed;
};

const parseMs = (raw: string | undefined): number | undefined => {
    if (raw === undefined) return undefined;
    const value = Number.parseFloat(unquote(raw));
    return Number.isFinite(value) ? value : undefined;
};

const splitField = (body: string): [key: string, value: string] | null => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*):[ \t]?(.*)$/.exec(body);
    return match ? [match[1], match[2]] : null;
};

// 英文等以空格分词的语言，词条文本未必带尾随空格，拼接时按 ASCII 边界补一个。
const joinWordTexts = (texts: string[]): string => {
    let merged = '';
    for (const text of texts) {
        if (!merged) {
            merged = text;
            continue;
        }
        const needsSpace = /[A-Za-z0-9]$/.test(merged) && /^[A-Za-z0-9]/.test(text);
        merged += needsSpace ? ` ${text}` : text;
    }
    return merged.trim();
};

const toLines = (rawLines: RawLyricsFileLine[]): Line[] => {
    const lines: Line[] = [];
    for (let index = 0; index < rawLines.length; index += 1) {
        const raw = rawLines[index];
        if (raw.startMs === undefined) continue;

        const nextStartMs = rawLines.slice(index + 1).find(line => line.startMs !== undefined)?.startMs;
        const endMs = raw.endMs ?? nextStartMs ?? raw.startMs + Math.max(2000, raw.text.length * 200);
        const lineStart = raw.startMs / 1000;
        const lineEnd = Math.max(endMs, raw.startMs + 1) / 1000;

        const words: Word[] = [];
        const timedWords = raw.words.filter(word => word.startMs !== undefined && word.text.trim() !== '');
        timedWords.forEach((word, wordIndex) => {
            const wordStartMs = word.startMs as number;
            const wordEndMs = timedWords[wordIndex + 1]?.startMs ?? endMs;
            if (wordEndMs <= wordStartMs) return;
            words.push({ text: word.text, startTime: wordStartMs / 1000, endTime: wordEndMs / 1000 });
        });

        let fullText = joinWordTexts(words.map(word => word.text));
        if (!words.length) {
            fullText = raw.text.trim();
            if (!fullText) continue;
            words.push({ text: raw.text, startTime: lineStart, endTime: lineEnd });
        }
        if (!fullText) continue;

        lines.push({ words, startTime: lineStart, endTime: lineEnd, fullText });
    }
    return lines;
};

// 逐词文件是 LRCLIB 自定的 YAML 风格文本：lines 下每行 text/start_ms/end_ms，words 下每个词 text/start_ms。
// 字段缺失时按上下文的开始时间兜底，解析不出任何带时间轴的行就当没有。
export const parseLrclibLyricsFile = (content?: string | null): LyricData | null => {
    if (!content || !content.trim()) return null;

    const rawLines: RawLyricsFileLine[] = [];
    let inLines = false;
    let currentLine: RawLyricsFileLine | null = null;
    let currentWord: RawLyricsFileWord | null = null;

    for (const sourceLine of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const body = sourceLine.trim();
        if (!body) continue;
        const indent = sourceLine.length - sourceLine.trimStart().length;

        if (indent === 0) {
            currentLine = null;
            currentWord = null;
            if (!body.startsWith('- ')) {
                inLines = body.startsWith('lines:');
                continue;
            }
            if (!inLines) continue;

            const line: RawLyricsFileLine = { text: '', words: [] };
            rawLines.push(line);
            currentLine = line;
            const field = splitField(body.slice(2));
            if (field?.[0] === 'text') line.text = unquote(field[1]);
            else if (field?.[0] === 'start_ms') line.startMs = parseMs(field[1]);
            else if (field?.[0] === 'end_ms') line.endMs = parseMs(field[1]);
            continue;
        }

        if (!inLines || !currentLine) continue;

        if (indent <= 2 && body.startsWith('- ')) {
            const word: RawLyricsFileWord = { text: '' };
            currentLine.words.push(word);
            currentWord = word;
            const field = splitField(body.slice(2));
            if (field?.[0] === 'text') word.text = unquote(field[1]);
            else if (field?.[0] === 'start_ms') word.startMs = parseMs(field[1]);
            continue;
        }

        const field = splitField(body);
        if (!field) continue;
        const [key, value] = field;
        if (key === 'words') {
            currentWord = null;
            continue;
        }
        if (currentWord) {
            if (key === 'text') currentWord.text = unquote(value);
            else if (key === 'start_ms') currentWord.startMs = parseMs(value);
            continue;
        }
        if (key === 'text') currentLine.text = unquote(value);
        else if (key === 'start_ms') currentLine.startMs = parseMs(value);
        else if (key === 'end_ms') currentLine.endMs = parseMs(value);
    }

    const lines = toLines(rawLines);
    if (!lines.length) return null;
    return {
        lines: finalizeParsedLyricLines(lines),
        isWordByWord: lines.some(line => line.words.length > 1),
    };
};

const parseSyncedLyrics = (syncedLyrics?: string | null): LyricData | null => {
    const content = syncedLyrics?.trim();
    if (!content) return null;
    const parsed = parseLyricsByFormat('lrc', content);
    return parsed?.lines?.length ? parsed : null;
};

export const parseLrclibLyrics = (item: LrclibSongItem): LyricData | null => {
    const wordLevel = parseLrclibLyricsFile(item.lyricsfile);
    if (wordLevel?.isWordByWord) return wordLevel;
    return parseSyncedLyrics(item.syncedLyrics) ?? wordLevel;
};

const requestLrclibLyrics = async (id: number): Promise<LrclibLyricFetch> => {
    const item = await getLrclibData<LrclibSongItem>(buildLrclibLyricsUrl(id), LRCLIB_LYRICS_TIMEOUT_MS);
    if (!item) {
        return { lyrics: null, isPureMusic: false };
    }
    return {
        lyrics: parseLrclibLyrics(item),
        isPureMusic: item.instrumental === true,
    };
};

export const fetchLrclibLyrics = async (id: number): Promise<LrclibLyricFetch> => {
    const cached = lyricsCache.get(id);
    if (cached) return await cached;

    const request = requestLrclibLyrics(id).catch(error => {
        console.warn('[LRCLIB] Lyrics request failed:', error);
        lyricsCache.delete(id);
        return { lyrics: null, isPureMusic: false };
    });
    lyricsCache.set(id, request);
    if (lyricsCache.size > LRCLIB_CACHE_LIMIT) {
        const oldest = lyricsCache.keys().next();
        if (!oldest.done) lyricsCache.delete(oldest.value);
    }
    return await request;
};

// 搜不到（空结果）与没搜成分开：前者返回空数组，后者返回 null。
export const searchLrclibSongs = async (params: LrclibSearchParams): Promise<LrclibSongItem[] | null> => {
    try {
        const items = await getLrclibData<LrclibSongItem[]>(buildLrclibSearchUrl(params), LRCLIB_SEARCH_TIMEOUT_MS);
        return Array.isArray(items) ? items : null;
    } catch (error) {
        console.warn('[LRCLIB] Search failed:', error);
        return null;
    }
};

// 按完整信息精确查一条，比搜索轻得多：自动匹配知道曲名、歌手、专辑和时长时先走它。
// 没对上（404）就是没这一条，返回 null；网络错误与超时也只当没有，让调用方接着搜。
export interface LrclibSignatureFetch extends LrclibLyricFetch {
    /** 命中条目的 LRCLIB id，保存匹配记录时用；没命中为 null。 */
    id: number | null;
}

// 专辑名会让上游慢一个量级：实测「曲名+歌手+专辑」25 秒都不返回、「曲名+歌手+专辑+时长」
// 要 16.8 秒，而「曲名+歌手+时长」只要 4 秒。LRCLIB 对专辑写法又极挑，带上反而更容易 404。
// 所以先摘掉专辑查一次，真的 404 了再带着专辑试——命中效果一样，快的那次通常就够了。
const buildSignatureCandidates = (params: LrclibSignatureParams): string[] => {
    const ordered: LrclibSignatureParams[] = params.album_name
        ? [{ ...params, album_name: undefined }, params]
        : [params];
    return ordered.map(buildLrclibSignatureUrl);
};

export const findLrclibLyricsBySignature = async (params: LrclibSignatureParams): Promise<LrclibSignatureFetch> => {
    if (!params.track_name.trim()) {
        return { lyrics: null, isPureMusic: false, id: null };
    }
    const urls = buildSignatureCandidates(params);
    // 缓存键取第一个候选：同一首歌不管谁先查，命中的都是同一份结果。
    const cached = signatureCache.get(urls[0]);
    if (cached) return await cached;

    const request = (async (): Promise<LrclibSignatureFetch> => {
        for (const url of urls) {
            let item: LrclibSongItem | null = null;
            try {
                item = await getLrclibData<LrclibSongItem>(url, LRCLIB_LYRICS_TIMEOUT_MS);
            } catch (error) {
                // 超时或网络错误：换一种签名只会在下一个超时里再等一遍，直接收工。
                console.warn('[LRCLIB] Signature lookup failed:', error);
                break;
            }
            if (item) {
                return {
                    lyrics: parseLrclibLyrics(item),
                    isPureMusic: item.instrumental === true,
                    id: item.id,
                };
            }
        }
        return { lyrics: null, isPureMusic: false, id: null };
    })();

    signatureCache.set(urls[0], request);
    if (signatureCache.size > LRCLIB_CACHE_LIMIT) {
        const oldest = signatureCache.keys().next();
        if (!oldest.done) signatureCache.delete(oldest.value);
    }
    return await request;
};
