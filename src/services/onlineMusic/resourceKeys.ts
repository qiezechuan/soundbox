import type { SongResult } from '../../types';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';

// src/services/onlineMusic/resourceKeys.ts
// soundbox: no provider-specific key variant is left, so a resource key is just its kind and song.

export type SongResourceKind = 'audio' | 'lyric' | 'cover' | 'replayGain';

export const getSongResourceCacheKey = (kind: SongResourceKind, song: SongResult): string => (
    `${kind}_${getPlaybackSongKey(song)}`
);

// soundbox: the legacy provider keys are no longer written, so there is nothing to clean up.
export const getLegacySongResourceCacheKeys = (_kind: SongResourceKind, _song: SongResult): string[] => [];
