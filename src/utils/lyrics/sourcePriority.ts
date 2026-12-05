import type { LyricProviderSource } from '../../types';
import { LYRIC_SOURCE_IDS, isLyricProviderSource } from './lyricSources';

// src/utils/lyrics/sourcePriority.ts

// soundbox: AMLL DB is the only lyric source left, so it is the default.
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
    // soundbox: a legacy provider preference falls back to the only source that is left.
    return legacyValue === 'amll' ? legacyValue : DEFAULT_PREFERRED_LYRIC_SOURCE;
};
