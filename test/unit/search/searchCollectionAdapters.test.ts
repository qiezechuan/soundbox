import { describe, expect, it } from 'vitest';
import {
    createSearchAlbumCollection,
    createSearchArtistCollection,
} from '@/components/app/search/searchCollectionAdapters';
import type { UnifiedSong } from '@/types';

// Verifies all search sources produce GridView-native collection descriptors.

const baseTrack = (): UnifiedSong => ({
    id: 1,
    name: 'Track',
    artists: [{ id: 2, name: 'Artist' }],
    album: { id: 3, name: 'Album', coverUrl: 'https://example.com/cover.jpg' },
    durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '1' },
});

describe('search collection adapters', () => {
    it('creates NetEase artist and album descriptors', async () => {
        const track = baseTrack();
        await expect(createSearchArtistCollection(track, 'Artist', 2)).resolves.toEqual(expect.objectContaining({
            source: 'online',
            providerId: 'netease',
            id: 2,
            type: 'artist',
        }));
        await expect(createSearchAlbumCollection(track, 'Album', 3)).resolves.toEqual(expect.objectContaining({
            source: 'online',
            providerId: 'netease',
            id: 3,
            type: 'album',
        }));
    });

    it('uses stable local entity ids and refuses unresolved local links', async () => {
        const track: UnifiedSong = {
            ...baseTrack(),
            isLocal: true,
            localRef: { songId: 'song-1' },
            sourceRef: { kind: 'local', mediaId: 'song-1' },
        };
        await expect(createSearchArtistCollection(track, 'Artist', 0, 'artist-1')).resolves.toEqual(expect.objectContaining({
            source: 'local',
            id: 'artist-1',
            entityId: 'artist-1',
            songIds: ['song-1'],
        }));
        await expect(createSearchAlbumCollection(track, 'Album')).resolves.toBeNull();
    });

    it('uses Navidrome source ids from the playback carrier', async () => {
        const track: UnifiedSong = {
            ...baseTrack(),
            isNavidrome: true,
            sourceRef: { kind: 'navidrome', mediaId: 'song-1' },
            navidromeData: {
                ...baseTrack(),
                id: 'song-1',
                isNavidrome: true,
                artistId: 'artist-1',
                albumId: 'album-1',
            } as any,
        };
        await expect(createSearchArtistCollection(track, 'Artist')).resolves.toEqual(expect.objectContaining({
            source: 'navidrome',
            id: 'artist-1',
        }));
        await expect(createSearchAlbumCollection(track, 'Album')).resolves.toEqual(expect.objectContaining({
            source: 'navidrome',
            id: 'album-1',
        }));
    });

    // soundbox：没有在线平台可问，在线歌曲的集合只能用歌曲自己带的显示 id 拼出来，
    // 平台名照 sourceRef 原样带过，不再有平台侧解析这一步。
    it('makes an online collection from the display ids while no platform is registered', async () => {
        const track: UnifiedSong = {
            ...baseTrack(),
            id: 'HASH',
            artists: [{ id: 'display-artist', name: 'Artist' }],
            album: { id: 'display-album', name: 'Album' },
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'HASH' },
        };

        await expect(createSearchArtistCollection(track, 'Artist', 'display-artist')).resolves.toMatchObject({
            source: 'online', providerId: 'netease', id: 'display-artist', type: 'artist',
        });
        await expect(createSearchAlbumCollection(track, 'Album', 'display-album')).resolves.toMatchObject({
            source: 'online', providerId: 'netease', id: 'display-album', type: 'album',
        });
    });
});
