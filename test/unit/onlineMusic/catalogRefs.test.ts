import { describe, expect, it } from 'vitest';
import type { UnifiedSong } from '@/types';
import type { OnlineMusicProvider } from '@/types/onlineMusic';
import { registerOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import {
    canResolveSongCatalogRef,
    resolveCollectionArtistCatalogId,
    resolveSongCatalogRef,
} from '@/services/onlineMusic/catalogRefs';

const onlineSongWithoutCatalogMetadata = {
    sourceRef: { kind: 'online', providerId: 'missing-provider' },
} as unknown as UnifiedSong;

describe('online catalog references', () => {
    it('does not throw when deployed provider data omits album metadata', async () => {
        expect(canResolveSongCatalogRef(
            onlineSongWithoutCatalogMetadata,
            'album',
            undefined,
        )).toBe(false);

        await expect(resolveSongCatalogRef(
            onlineSongWithoutCatalogMetadata,
            'album',
            undefined,
        )).resolves.toBeNull();
    });
});

// #1058：专辑页头的歌手只有真能打开的才可点；拿不到真实 id 时填的占位 id 不当真。
// soundbox：哪个平台「只认 ref」现在由 provider 自己声明的 catalog 能力决定，不再按平台名写死，
// 所以这里用两个假 provider 把两条分支各走一遍。
describe('collection artist catalog ids', () => {
    const provider = (id: string, catalog?: unknown) => registerOnlineMusicProvider({
        id,
        displayName: id,
        capabilities: { artist: false, search: false, playback: false, lyrics: false, auth: false, userLibrary: false, playlists: false, albums: false, artists: false, recommendations: false, mutations: false, wordByWordLyrics: false },
        normalizeSong: (raw: unknown) => ({ id: String((raw as { id?: string }).id || '') }),
        ...(catalog ? { catalog } : {}),
    } as unknown as OnlineMusicProvider);

    it('opens a provider that keeps catalog refs only through its ref', () => {
        provider('refs-only', { resolveSongCatalogRefs: async () => null });

        expect(resolveCollectionArtistCatalogId('refs-only', { id: 'mid', catalogRef: { providerId: 'refs-only', kind: 'artist', id: 'mid' } })).toBe('mid');
        // 占位 id（下标、名字）不当真。
        expect(resolveCollectionArtistCatalogId('refs-only', { id: 1 })).toBeUndefined();
        expect(resolveCollectionArtistCatalogId('refs-only', { id: 'artist-0-Name' })).toBeUndefined();
        // 别的平台的 ref 也不算数。
        expect(resolveCollectionArtistCatalogId('refs-only', { id: 'x', catalogRef: { providerId: 'other', kind: 'artist', id: 'x' } })).toBeUndefined();
    });

    it('opens a provider without catalog refs by its own id, where 0 means none', () => {
        provider('plain');

        expect(resolveCollectionArtistCatalogId('plain', { id: 12138 })).toBe(12138);
        expect(resolveCollectionArtistCatalogId('plain', { id: 0 })).toBeUndefined();
        expect(resolveCollectionArtistCatalogId('plain', { id: '' })).toBeUndefined();
    });
});
