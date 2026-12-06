import type { LyricProviderSource } from '../../types';
import { LYRIC_SOURCE_IDS, isLyricProviderSource } from './lyricSources';

// src/utils/lyrics/sourcePriority.ts

// soundbox: AMLL DB stays the default; LRCLIB is the other public source and follows it in the
// order. Neither needs an account or a provider setup, so both are always on offer.
export const DEFAULT_PREFERRED_LYRIC_SOURCE: LyricProviderSource = 'amll';

// Places the user preference first while retaining every fallback source exactly once.
export const buildLyricSourceOrder = (
    preferredSource: LyricProviderSource = DEFAULT_PREFERRED_LYRIC_SOURCE,
): LyricProviderSource[] => [
    preferredSource,
    ...LYRIC_SOURCE_IDS.filter(source => source !== preferredSource),
];

export const migratePreferredLyricSource = (
    versionedValue: unknown,
    legacyValue: unknown,
): LyricProviderSource => {
    if (versionedValue !== null && versionedValue !== undefined) {
        return isLyricProviderSource(versionedValue) ? versionedValue : DEFAULT_PREFERRED_LYRIC_SOURCE;
    }
    // soundbox: a legacy provider preference only survives for a source that is still on offer.
    return legacyValue === 'amll' ? legacyValue : DEFAULT_PREFERRED_LYRIC_SOURCE;
};
