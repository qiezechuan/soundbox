import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatchSearchTrackAction } from '@/components/app/search/searchTrackActions';
import {
    registerOnlineMusicProvider,
    unregisterOnlineMusicProvider,
} from '@/services/onlineMusic/providerRegistry';
import type { OnlineMusicProvider } from '@/types/onlineMusic';
import type { LocalSong, UnifiedSong } from '@/types';

// Verifies search playback and queue actions dispatch to the matching source.

const localSong: LocalSong = {
    id: 'local-1',
    fileName: 'local.mp3',
    filePath: '/local.mp3',
    duration: 1000,
    fileSize: 1,
    mimeType: 'audio/mpeg',
    addedAt: 1,
    title: 'Local',
    titleOrigin: 'import',
    importedMetadata: { title: 'Local', titleSource: 'filename', artistNames: [], albumName: '' },
};

const track = (patch: Partial<UnifiedSong> = {}): UnifiedSong => ({
    id: 1,
    name: 'Track',
    artists: [],
    album: { id: 1, name: 'Album' },
    durationMs: 1000,
    ...patch,
    sourceRef: patch.sourceRef ?? { kind: 'online', providerId: 'netease', mediaId: '1' },
});

describe('dispatchSearchTrackAction', () => {
    it.each([
        ['local', track({ isLocal: true, localRef: { songId: localSong.id }, sourceRef: { kind: 'local', mediaId: localSong.id } })],
        ['netease', track()],
    ])('dispatches %s tracks to the matching action', (source, song) => {
        const onLocal = vi.fn();
        const onNavidrome = vi.fn();
        const onOnline = vi.fn();

        expect(dispatchSearchTrackAction(song, {
            localSongs: [localSong],
            onLocal,
            onNavidrome,
            onOnline,
        })).toBe(true);

        expect(onLocal).toHaveBeenCalledTimes(source === 'local' ? 1 : 0);
        expect(onOnline).toHaveBeenCalledTimes(source === 'netease' ? 1 : 0);
    });

    it('dispatches Navidrome tracks through their playback carrier', () => {
        const onNavidrome = vi.fn();
        const navidromeData = {
            ...track(),
            id: 'navi-1',
            isNavidrome: true,
        } as any;

        dispatchSearchTrackAction(track({ isNavidrome: true, navidromeData }), {
            localSongs: [],
            onLocal: vi.fn(),
            onNavidrome,
            onOnline: vi.fn(),
        });

        expect(onNavidrome).toHaveBeenCalledWith(navidromeData);
    });

    // soundbox 没有一个在线平台，所以「这首歌下架了」只能由某个平台自己说；
    // 这里挂一个临时平台，钉住这条路还在：平台说下架，播放与入队都不发生。
    it('blocks the songs a platform reports as taken down', () => {
        const provider: OnlineMusicProvider = {
            id: 'availability-wire-test',
            displayName: 'Availability Wire Test',
            capabilities: {
                search: false, playback: true, lyrics: false, auth: false, userLibrary: false,
                playlists: false, albums: false, artists: false, recommendations: false,
                mutations: false, wordByWordLyrics: false,
            } as OnlineMusicProvider['capabilities'],
            normalizeSong: (raw: unknown) => raw as UnifiedSong,
            playback: {
                async getSongDetail() { return track(); },
                async getAudioSource() { return null; },
                getAvailability: () => ({ state: 'unavailable', label: 'Blocked by provider' }),
            },
        };
        registerOnlineMusicProvider(provider);
        const actions = { localSongs: [], onLocal: vi.fn(), onNavidrome: vi.fn(), onOnline: vi.fn() };

        const didDispatch = dispatchSearchTrackAction(track({
            sourceRef: { kind: 'online', providerId: 'availability-wire-test', mediaId: '1' },
        }), actions);

        expect(didDispatch).toBe(false);
        expect(actions.onOnline).not.toHaveBeenCalled();
    });
});

afterEach(() => {
    unregisterOnlineMusicProvider('availability-wire-test');
});
