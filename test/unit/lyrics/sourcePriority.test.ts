import { describe, expect, it } from 'vitest';
import {
    buildLyricSourceOrder,
    migratePreferredLyricSource,
} from '@/utils/lyrics/sourcePriority';

// test/unit/lyrics/sourcePriority.test.ts

describe('lyric source priority', () => {
    it('defaults to AMLL DB and retains every fallback exactly once', () => {
        // soundbox 只剩 AMLL DB 一个歌词源，所以它既是默认也是首选。
        expect(buildLyricSourceOrder()).toEqual(['amll', 'netease', 'qq', 'kugou', 'qishui', 'spotify', 'appleMusic']);
        expect(buildLyricSourceOrder('amll')).toEqual(['amll', 'netease', 'qq', 'kugou', 'qishui', 'spotify', 'appleMusic']);
        expect(buildLyricSourceOrder('qq')).toEqual(['qq', 'netease', 'amll', 'kugou', 'qishui', 'spotify', 'appleMusic']);
        expect(buildLyricSourceOrder('netease')).toEqual(['netease', 'amll', 'qq', 'kugou', 'qishui', 'spotify', 'appleMusic']);
    });

    it('migrates missing, invalid, and legacy platform preferences to AMLL DB', () => {
        expect(migratePreferredLyricSource(null, null)).toBe('amll');
        expect(migratePreferredLyricSource(null, 'netease')).toBe('amll');
        expect(migratePreferredLyricSource(null, 'invalid')).toBe('amll');
        expect(migratePreferredLyricSource('invalid', 'kugou')).toBe('amll');
        expect(migratePreferredLyricSource(null, 'qq')).toBe('amll');
    });

    it('trusts the versioned preference thereafter', () => {
        expect(migratePreferredLyricSource('amll', null)).toBe('amll');
        expect(migratePreferredLyricSource('netease', 'qq')).toBe('netease');
        expect(migratePreferredLyricSource('qq', 'amll')).toBe('qq');
    });
});
