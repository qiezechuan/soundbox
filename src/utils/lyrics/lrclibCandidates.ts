import type { SongResult } from '../../types';
import type { LrclibSearchParams, LrclibSongItem } from './providers/lrclibApi';

// src/utils/lyrics/lrclibCandidates.ts
// LRCLIB 搜索结果到歌词匹配候选的纯映射。

const QUERY_SEPARATOR = /\s+-\s+/u;
// 带空格的斜杠才是分隔符：AC/DC 里的斜杠是名字的一部分
const ARTIST_SEPARATOR = /\s+[/／]\s+|\s*[,，、&]\s*|\s+(?:feat\.?|ft\.?)\s+/iu;

// 去掉歌名末尾的括号说明，如「Idol (TV Size)」→「Idol」。
const stripTitleSuffix = (title: string): string => (
    title.replace(/(?:\s*[(\[（【][^)\]）】]*[)\]）】])+\s*$/u, '').trim() || title
);

// 默认查询是「歌名 - 歌手 - 专辑」，按结构化字段搜，有结果就停：
//   曲名 + 第一位歌手 → 去掉括号后缀的曲名 + 第一位歌手 → 只用去掉后缀的曲名。
// track_name / artist_name 按字段匹配，不像 q 那样也匹配歌词正文，短歌名不会搜出一堆正文里有这个字的歌。
// 不含「 - 」的输入（只有歌名，或匹配窗口里手敲的关键词）整体用 q 搜。
export function buildLrclibSearchQueries(query: string): LrclibSearchParams[] {
    const parts = query.split(QUERY_SEPARATOR).map(part => part.trim()).filter(Boolean);
    if (parts.length === 0) {
        return [];
    }
    if (parts.length === 1) {
        return [{ q: parts[0] }];
    }

    const [trackName, artist] = parts;
    const artistName = artist.split(ARTIST_SEPARATOR).map(name => name.trim()).filter(Boolean)[0];
    const baseName = stripTitleSuffix(trackName);
    if (!artistName) {
        return [{ q: query.trim() }];
    }
    const queries: LrclibSearchParams[] = [{ track_name: trackName, artist_name: artistName }];
    if (baseName !== trackName) {
        queries.push({ track_name: baseName, artist_name: artistName });
    }
    queries.push({ track_name: baseName });
    return queries;
}

const splitArtistNames = (artistName: string): string[] => (
    artistName.split(ARTIST_SEPARATOR).map(name => name.trim()).filter(Boolean)
);

const toDurationMs = (duration?: number | null): number => (
    typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) : 0
);

// 候选的 id 是 LRCLIB 自己的条目 id，取歌词、已保存的匹配记录都用它。
// LRCLIB 不收录封面、专辑 id 和译名：album 只带名称，评分时时长项可能缺席（按未知处理）。
// 它是歌词库条目而不是歌曲元数据来源，匹配到后只写歌词（见 sourceProvidesSongMetadata）。
export function toLrclibSongResult(item: LrclibSongItem): SongResult | null {
    if (!Number.isSafeInteger(item.id) || item.id <= 0) {
        return null;
    }
    const name = (item.trackName || item.name || '').trim();
    if (!name) {
        return null;
    }
    const artists = splitArtistNames(item.artistName ?? '');
    return {
        id: item.id,
        name,
        artists: (artists.length ? artists : [item.artistName ?? '']).map((artist, index) => ({ id: index, name: artist })),
        album: { id: 0, name: (item.albumName ?? '').trim() },
        durationMs: toDurationMs(item.duration),
    };
}

// 同一首歌在 LRCLIB 可能有多个版本（不同时长、不同专辑），各有各的 id：
// 只按 id 去重，让时长评分去挑最合适的一条。
export function toLrclibSongResults(items: readonly LrclibSongItem[]): SongResult[] {
    const seen = new Set<number>();
    const results: SongResult[] = [];
    for (const item of items) {
        const result = toLrclibSongResult(item);
        if (!result || seen.has(Number(result.id))) {
            continue;
        }
        seen.add(Number(result.id));
        results.push(result);
    }
    return results;
}
