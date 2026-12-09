// src/services/localLibraryAutoMatch.ts
// 曲库入库后的一次性补全：扫描刚写完记录时，把「缺歌词/缺封面」的歌在后台统一匹配一遍。
//
// 以前这一步只发生在切歌那一下（useLibraryPlaybackController 的 handleLocalSongMatch），
// 于是每次点上一首/下一首都停下来等一次在线检索，还要弹「正在匹配歌词和封面」。
// 匹配结果本来就要落库，那就挪到入库之后一次做完：切歌时只读库，命中即显示。

import { getLocalSongs } from './db';
import { LOCAL_MUSIC_UPDATED_EVENT, matchLyrics } from './localMusicService';
import { putLocalSong } from './repositories/localSongRepository';
import { useLyricSettingsStore } from '../stores/useLyricSettingsStore';
import { AUTO_MATCH_POLICY_VERSION, needsLocalSongAutomaticMatch } from '../utils/lyrics/localSongMatchContext';
import type { LocalSong } from '../types';

const ENABLED_STORAGE_KEY = 'local_library_auto_match_enabled';
/** 单轮最多补这么多首：库很大时宁可分几轮，也不要一次排上几百个在线请求。 */
const SONGS_PER_SWEEP = 500;
/** 两首之间留一点间隔，别把在线歌词源打出限流。 */
const GAP_BETWEEN_SONGS_MS = 120;
/** 每补这么多首通知一次界面刷新，而不是每首都刷。 */
const FLUSH_EVERY = 5;

let sweeping = false;
let resweepRequested = false;
let scheduledTimer: number | null = null;

export const isLocalLibraryAutoMatchEnabled = (): boolean => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem(ENABLED_STORAGE_KEY) !== '0';
};

export const setLocalLibraryAutoMatchEnabled = (enabled: boolean): void => {
    if (typeof window === 'undefined') return;
    localStorage.setItem(ENABLED_STORAGE_KEY, enabled ? '1' : '0');
};

const wait = (ms: number): Promise<void> => new Promise(resolve => {
    window.setTimeout(resolve, ms);
});

/** matchLyrics 会直接改传进去的对象，按它最后被写成什么样判断这首有没有捞到东西。 */
const songHasMatchedSomething = (song: LocalSong): boolean => (
    Boolean(song.matchedLyrics)
    || song.matchedIsPureMusic === true
    || Boolean(song.localCoverAssetId)
    || Boolean(song.onlineMetadata?.coverUrl)
);

const runSweep = async (): Promise<void> => {
    const onlineFirst = useLyricSettingsStore.getState().localLyricsPriority === 'online';
    const songs = await getLocalSongs();
    const targets = songs
        .filter(song => needsLocalSongAutomaticMatch(song, onlineFirst))
        .slice(0, SONGS_PER_SWEEP);

    if (targets.length === 0) {
        return;
    }

    console.log(`[LocalAutoMatch] 入库补全开始：${targets.length} 首待匹配（曲库共 ${songs.length} 首）`);
    let done = 0;
    let hit = 0;
    let missed = 0;

    for (const song of targets) {
        if (!isLocalLibraryAutoMatchEnabled()) {
            break;
        }
        try {
            await matchLyrics(song);
        } catch (error) {
            console.warn('[LocalAutoMatch] 匹配出错', song.fileName, error);
        }

        if (songHasMatchedSomething(song)) {
            hit += 1;
        } else {
            missed += 1;
            // 记下「这首确实没找到」，切歌时就不再为它反复发请求、反复提示。
            song.autoMatchMissedAt = Date.now();
            song.autoMatchPolicyVersion = AUTO_MATCH_POLICY_VERSION;
            try {
                await putLocalSong(song);
            } catch (error) {
                console.warn('[LocalAutoMatch] 记录未命中状态失败', song.id, error);
            }
        }

        done += 1;
        if (done % FLUSH_EVERY === 0) {
            window.dispatchEvent(new Event(LOCAL_MUSIC_UPDATED_EVENT));
        }
        await wait(GAP_BETWEEN_SONGS_MS);
    }

    window.dispatchEvent(new Event(LOCAL_MUSIC_UPDATED_EVENT));
    console.log(`[LocalAutoMatch] 入库补全完成：处理 ${done} 首，命中 ${hit} 首，未找到 ${missed} 首`);
};

/**
 * 跑一轮入库补全。补全途中又有一次入库（扫描完成、换根目录）时排到下一轮，
 * 不用两个循环同时对着同一份曲库发请求。
 */
export const sweepLocalLibraryAutoMatch = async (): Promise<void> => {
    if (typeof window === 'undefined') return;
    if (!isLocalLibraryAutoMatchEnabled()) return;
    if (sweeping) {
        resweepRequested = true;
        return;
    }
    sweeping = true;
    try {
        do {
            resweepRequested = false;
            await runSweep();
        } while (resweepRequested);
    } finally {
        sweeping = false;
    }
};

/** 入库后延迟一会儿再开始，把首屏和播放让出来。重复调用只保留最后一次。 */
export const scheduleLocalLibraryAutoMatch = (delayMs = 1500): void => {
    if (typeof window === 'undefined') return;
    if (!isLocalLibraryAutoMatchEnabled()) return;
    if (scheduledTimer !== null) {
        window.clearTimeout(scheduledTimer);
    }
    scheduledTimer = window.setTimeout(() => {
        scheduledTimer = null;
        void sweepLocalLibraryAutoMatch();
    }, delayMs);
};
