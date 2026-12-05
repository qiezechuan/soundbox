import { describe, expect, it } from 'vitest';
import { toSafePlaybackUrl, toSafeRemoteUrl } from '@/utils/appPlaybackHelpers';

// test/unit/onlineMusic/audioUrlNormalization.test.ts
// soundbox：平台 CDN 的 http→https 改写随在线层一起删了，这里只剩两件还在做的事 ——
// 合并过候选地址的旧缓存只留第一个，以及播放地址就是安全地址。

describe('media URL normalization', () => {
    it('leaves a plain media URL exactly as it was handed in', () => {
        const url = 'http://192.168.0.110:4533/rest/stream?id=42';
        expect(toSafeRemoteUrl(url)).toBe(url);
    });

    it('keeps only the first candidate of a cached comma-joined URL', () => {
        expect(toSafeRemoteUrl('http://nas.local/primary.mp3,http://nas.local/backup.mp3'))
            .toBe('http://nas.local/primary.mp3');
    });

    it('hands the playback URL through the same normalization', () => {
        const url = 'http://nas.local/primary.mp3,http://nas.local/backup.mp3';
        expect(toSafePlaybackUrl(url, true)).toBe('http://nas.local/primary.mp3');
        expect(toSafePlaybackUrl(url, false)).toBe('http://nas.local/primary.mp3');
    });

    it('passes empty values through untouched', () => {
        expect(toSafeRemoteUrl('')).toBe('');
        expect(toSafeRemoteUrl(null)).toBeNull();
        expect(toSafePlaybackUrl(undefined)).toBeUndefined();
    });
});
