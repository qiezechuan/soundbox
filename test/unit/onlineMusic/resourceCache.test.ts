import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getFromCache, removeFromCache } from '@/services/db';
import { hasCachedAudio, removeAudioBlob } from '@/services/audioCache';
import {
    deleteCachedSongAudio,
    getCachedSongAudioBlob,
    getSongCacheWithLegacyMigration,
    saveSongAudioLevel,
} from '@/services/onlineMusic/resourceCache';
import { getSongResourceCacheKey } from '@/services/onlineMusic/resourceKeys';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import type { SongResult } from '@/types';

// test/unit/onlineMusic/resourceCache.test.ts
// soundbox：资源缓存的 key 只剩「类型 + 歌曲」一种，旧的平台专用 key 不再写入也没有可迁移的东西，
// 所以这里钉的是「只认这一个 key」和「另一档位的副本仍然让路」。

vi.mock('@/services/db', () => ({
    getFromCache: vi.fn(),
    removeFromCache: vi.fn(),
    saveToCache: vi.fn(),
}));

vi.mock('@/services/audioCache', () => ({
    getCachedAudioBlob: vi.fn(),
    hasCachedAudio: vi.fn(),
    saveAudioBlob: vi.fn(),
    removeAudioBlob: vi.fn(),
}));

vi.mock('@/services/coverCache', () => ({
    getCachedCoverUrl: vi.fn(),
    hasCachedCover: vi.fn(),
    saveCoverBlob: vi.fn(),
}));

const song: SongResult = {
    id: 42,
    name: 'Legacy',
    artists: [],
    album: { id: 1, name: 'Album' },
    durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '42' },
};

const songKey = getPlaybackSongKey(song);

describe('song resource cache', () => {
    beforeEach(() => vi.clearAllMocks());

    it('reads a lyric under the one key a song has', async () => {
        const lyric = { lines: [{ fullText: 'current' }] };
        vi.mocked(getFromCache).mockImplementation(async (key: string) => (key === `lyric_${songKey}` ? lyric : null));

        await expect(getSongCacheWithLegacyMigration('lyric', song)).resolves.toEqual(lyric);
        expect(vi.mocked(getFromCache).mock.calls.map(([key]) => key)).toEqual([`lyric_${songKey}`]);
    });

    it('asks for no other key than the song resource key', async () => {
        vi.mocked(getFromCache).mockResolvedValue(null);

        await expect(getSongCacheWithLegacyMigration('audio', song)).resolves.toBeNull();
        expect(vi.mocked(getFromCache).mock.calls.map(([key]) => key)).toEqual([`audio_${songKey}`]);
    });

    it('passes over a copy that was fetched at another level', async () => {
        vi.mocked(getFromCache).mockResolvedValue('high');
        vi.mocked(hasCachedAudio).mockResolvedValue(true);

        await expect(getCachedSongAudioBlob(song, 'standard')).resolves.toBeNull();
    });

    it('clears the level along with the copy playback read', async () => {
        vi.mocked(removeAudioBlob).mockResolvedValue(true);

        await expect(deleteCachedSongAudio(song, 5)).resolves.toBe(true);
        expect(vi.mocked(removeAudioBlob).mock.calls).toEqual([[`audio_${songKey}`, 5]]);
        expect(vi.mocked(removeFromCache).mock.calls).toEqual([[`audioLevel_${songKey}`]]);
        expect(getSongResourceCacheKey('audio', song)).toBe(`audio_${songKey}`);
    });
});
