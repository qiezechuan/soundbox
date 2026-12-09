import type { LocalSong } from '../../types';
import { getPlatformLyricSource, type PlatformLyricSource } from './lyricSources';

// src/utils/lyrics/localSongMatchContext.ts

export interface LocalSongMetadataLyricCandidate {
    source: PlatformLyricSource;
    songId: number | string;
}

export interface LocalSongLyricMatchContext {
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    metadataCandidate?: LocalSongMetadataLyricCandidate;
}

export interface ResolvedLocalSongLyricMetadata {
    artistNames: string[];
    albumName?: string;
}

const stripAudioExtension = (fileName: string): string => (
    fileName.replace(/\.(mp3|flac|m4a|wav|ogg|opus|aac)$/i, '')
);

// Uses the canonical title for scoring and the latest provider identity only as a lookup accelerator.
export const buildLocalSongLyricMatchContext = (
    song: LocalSong,
    resolvedMetadata?: ResolvedLocalSongLyricMetadata,
): LocalSongLyricMatchContext => {
    const title = song.title || stripAudioExtension(song.fileName);
    const artist = resolvedMetadata?.artistNames.join(', ')
        || song.onlineMetadata?.artists.map(item => item.name).join(', ')
        || song.importedMetadata.artistNames.join(', ');
    const album = resolvedMetadata?.albumName
        || song.onlineMetadata?.album?.name
        || song.importedMetadata.albumName
        || '';
    const source = getPlatformLyricSource(song.onlineMetadata?.source);
    const songId = song.onlineMetadata?.songId;
    const hasSelectedIdentity = source?.localMetadataIdentity === true
        && songId !== undefined
        && songId !== null
        && String(songId).trim() !== '';

    return {
        title,
        artist,
        album,
        durationMs: song.duration || 0,
        ...(hasSelectedIdentity ? {
            metadataCandidate: {
                source: source.id,
                songId,
            },
        } : {}),
    };
};

// Explicit metadata identity may accelerate lookup without bypassing the normal lyric scoring pipeline.
export const shouldRunLocalSongAutomaticMatch = (song: LocalSong): boolean => (
    !song.noAutoMatch || Boolean(buildLocalSongLyricMatchContext(song).metadataCandidate)
);

// Legacy automatic lyric records have no provider-scoped lyric ID and are refreshed once against the selected metadata.
// A song the user marked as instrumental is never refreshed.
export const shouldRefreshLocalSongLyricsFromMetadata = (song: LocalSong): boolean => (
    !song.markedPureMusic
    && !song.hasManualLyricSelection
    && Boolean(buildLocalSongLyricMatchContext(song).metadataCandidate)
    && Boolean(song.matchedLyrics || song.matchedIsPureMusic)
    && song.matchedLyricsSongId === undefined
);

// A song nothing was found for stays quiet for a while instead of being asked again on every track change.
// It expires: an offline scanner or a provider outage must not bury a song's lyrics forever.
const AUTO_MATCH_MISS_QUIET_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 「未命中」记录的规则版本。改动自动匹配的选源/回退顺序后加一：旧版本的未命中记录直接作废，
 * 让那批歌重新走一遍新规则。
 * 2：LRCLIB 的精确签名不再因为 AMLL 已给出逐行歌词而被跳过（见 autoMatchBestLyric 的 tryLrclib）。
 */
export const AUTO_MATCH_POLICY_VERSION = 2;

// Whether an automatic match still has anything to fetch for this song: lyrics missing (or stale against
// the selected metadata) and/or no cover at all. Playback asks this per song and the post-scan sweep asks
// it for the whole library, so both move on the same rule.
export const needsLocalSongAutomaticMatch = (song: LocalSong, onlineFirst: boolean): boolean => {
    // Instrumental by the user's own mark: neither lyrics nor cover are matched, so nothing to fetch.
    if (song.markedPureMusic) {
        return false;
    }
    // 未命中记录只在它出自当前规则版本时才静默：换了规则就该重试一遍。
    const missedRecently = song.autoMatchMissedAt !== undefined
        && (song.autoMatchPolicyVersion ?? 1) >= AUTO_MATCH_POLICY_VERSION
        && !song.matchedLyrics
        && !song.matchedIsPureMusic
        && Date.now() - song.autoMatchMissedAt < AUTO_MATCH_MISS_QUIET_MS;
    if (missedRecently) {
        return false;
    }
    const needsLyricsMatch = (
        (onlineFirst || (!song.hasLocalLyrics && !song.hasEmbeddedLyrics))
        && (!song.matchedLyrics && !song.matchedIsPureMusic
            || shouldRefreshLocalSongLyricsFromMetadata(song))
    );
    const needsCoverMatch = !Boolean(song.localCoverAssetId) && !song.onlineMetadata?.coverUrl;
    return (needsLyricsMatch || needsCoverMatch) && shouldRunLocalSongAutomaticMatch(song);
};
