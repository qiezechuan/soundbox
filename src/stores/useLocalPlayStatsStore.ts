// src/stores/useLocalPlayStatsStore.ts
// Local-library play statistics: how many times each song was started and when it was last
// started. The homepage "recommended" tab derives "recently played" and "most played" from it.
//
// Kept in localStorage (not IndexedDB): it is a view hint, and losing it costs nothing beyond an
// empty recommendation row. Playback calls recordPlay once per start (playback/start/
// useLibraryPlaybackController.onPlayLocalSong), so resuming and seeking do not count.

import { create } from 'zustand';
import { browserLocalStorage } from './storagePrimitives';

const STORAGE_KEY = 'local_play_stats_v1';
/** Only the newest records survive once the map outgrows the cap. */
const MAX_TRACKED_SONGS = 5000;

export type LocalPlayStat = {
    /** How many times the song was started. */
    count: number;
    /** Epoch ms of the last start. */
    lastPlayedAt: number;
};

export type LocalPlayStats = Record<string, LocalPlayStat>;

const readStoredStats = (): LocalPlayStats => {
    const storage = browserLocalStorage();
    if (!storage) return {};
    try {
        const raw = storage.getItem(STORAGE_KEY);
        if (!raw) return {};
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return {};
        const stats: LocalPlayStats = {};
        Object.entries(parsed as Record<string, unknown>).forEach(([songId, value]) => {
            const record = value as Partial<LocalPlayStat> | null;
            const count = Number(record?.count);
            const lastPlayedAt = Number(record?.lastPlayedAt);
            if (songId && Number.isFinite(count) && count > 0 && Number.isFinite(lastPlayedAt)) {
                stats[songId] = { count, lastPlayedAt };
            }
        });
        return stats;
    } catch (error) {
        console.warn('[localPlayStats] Failed to read play statistics', error);
        return {};
    }
};

const writeStoredStats = (stats: LocalPlayStats) => {
    const storage = browserLocalStorage();
    if (!storage) return;
    try {
        storage.setItem(STORAGE_KEY, JSON.stringify(stats));
    } catch (error) {
        console.warn('[localPlayStats] Failed to persist play statistics', error);
    }
};

/** Drops the least recently played records once the map outgrows the cap. */
const trimStats = (stats: LocalPlayStats): LocalPlayStats => {
    const entries = Object.entries(stats);
    if (entries.length <= MAX_TRACKED_SONGS) return stats;
    entries.sort((a, b) => b[1].lastPlayedAt - a[1].lastPlayedAt);
    return Object.fromEntries(entries.slice(0, MAX_TRACKED_SONGS));
};

export type LocalPlayStatsState = {
    stats: LocalPlayStats;
    /** Counts one start of a local song. */
    recordPlay: (songId: string, at?: number) => void;
    clearStats: () => void;
};

export const useLocalPlayStatsStore = create<LocalPlayStatsState>((set, get) => ({
    stats: readStoredStats(),
    recordPlay: (songId, at = Date.now()) => {
        if (!songId) return;
        const current = get().stats;
        const next = trimStats({
            ...current,
            [songId]: { count: (current[songId]?.count ?? 0) + 1, lastPlayedAt: at },
        });
        writeStoredStats(next);
        set({ stats: next });
    },
    clearStats: () => {
        writeStoredStats({});
        set({ stats: {} });
    },
}));

/** Counts one start of a local song from outside React (the playback controller). */
export const recordLocalPlay = (songId: string): void => {
    useLocalPlayStatsStore.getState().recordPlay(songId);
};

/**
 * Song ids ordered by most recent play (newest first), limited to songs still in the library —
 * a deleted song keeps its statistics but must not resurface in the recommendation row.
 */
export const selectRecentlyPlayedSongIds = (
    stats: LocalPlayStats,
    knownSongIds: ReadonlySet<string>,
    limit: number,
): string[] => Object.entries(stats)
    .filter(([songId]) => knownSongIds.has(songId))
    .sort((a, b) => b[1].lastPlayedAt - a[1].lastPlayedAt)
    .slice(0, limit)
    .map(([songId]) => songId);

/** Song ids ordered by play count (most played first, ties broken by the more recent play). */
export const selectMostPlayedSongIds = (
    stats: LocalPlayStats,
    knownSongIds: ReadonlySet<string>,
    limit: number,
    minPlays = 1,
): string[] => Object.entries(stats)
    .filter(([songId, stat]) => stat.count >= minPlays && knownSongIds.has(songId))
    .sort((a, b) => (b[1].count - a[1].count) || (b[1].lastPlayedAt - a[1].lastPlayedAt))
    .slice(0, limit)
    .map(([songId]) => songId);
