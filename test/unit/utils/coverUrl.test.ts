import { describe, expect, it } from 'vitest';
import {
    COVER_MAX_SIZE,
    COVER_SIZE_STEPS,
    LOCAL_COVER_THUMBNAIL_SIZES,
    describeCoverUrl,
    getCoverIdentity,
    getOriginalCoverUrl,
    getSizedCoverUrl,
    resolveCoverSizeStep,
    resolveLocalCoverThumbnailSize,
} from '../../../src/utils/coverUrl';

// test/unit/utils/coverUrl.test.ts
// 封面地址只剩两种来源：本地（folia-cover: / __folia_cover）和 Navidrome（getCoverArt），
// 别的地址原样返回。原先各在线平台 CDN 的重写规则随在线层一起删掉了，对应的用例也一并去掉。

describe('cover sizing', () => {
    it('asks a local thumbnail for the smallest step that covers the box', () => {
        expect(getSizedCoverUrl('folia-cover://song/a.jpg', 300)).toBe('folia-cover://song/a.jpg?size=512');
        expect(getSizedCoverUrl('folia-cover:/song/a.jpg', 600)).toBe('folia-cover:/song/a.jpg?size=1024');
        expect(getSizedCoverUrl('/__folia_cover/song/a.jpg', 100)).toBe('/__folia_cover/song/a.jpg?size=512');
    });

    it('puts the requested size on a Navidrome cover', () => {
        expect(getSizedCoverUrl('http://nas.local/rest/getCoverArt?id=42', 400))
            .toBe('http://nas.local/rest/getCoverArt?id=42&size=400');
    });

    it('leaves any other url alone, and leaves data/blob urls alone as well', () => {
        expect(getSizedCoverUrl('https://example.com/a.jpg', 512)).toBe('https://example.com/a.jpg');
        expect(getSizedCoverUrl('data:image/png;base64,AAA', 512)).toBe('data:image/png;base64,AAA');
        expect(getSizedCoverUrl('', 512)).toBe('');
    });

    it('caps local thumbnails at the largest step and has no step past the top', () => {
        expect(LOCAL_COVER_THUMBNAIL_SIZES).toEqual([512, 1024]);
        expect(resolveLocalCoverThumbnailSize(10)).toBe(512);
        expect(resolveLocalCoverThumbnailSize(4096)).toBe(1024);
        expect(COVER_SIZE_STEPS).toEqual([256, 512, 1024]);
        expect(resolveCoverSizeStep(1024)).toBe(1024);
        expect(resolveCoverSizeStep(1100)).toBe(Number.POSITIVE_INFINITY);
        expect(COVER_MAX_SIZE).toBe(1200);
    });

    it('has no provider rewrite left to undo', () => {
        expect(getOriginalCoverUrl('  https://example.com/a.jpg?size=512  ')).toBe('https://example.com/a.jpg?size=512');
        expect(getOriginalCoverUrl(null)).toBe('');
    });
});

describe('cover identity', () => {
    it('gives one identity to the same local artwork whatever size is asked for', () => {
        expect(getCoverIdentity('folia-cover:/song/a.jpg?size=512')).toBe(getCoverIdentity('folia-cover:/song/a.jpg?size=1024'));
    });

    it('keys a Navidrome cover by its id, and any other url by path only', () => {
        expect(getCoverIdentity('http://nas.local/rest/getCoverArt?id=42&size=512')).toBe('navidrome:/rest/getCoverArt42');
        expect(getCoverIdentity('https://example.com/a.jpg?size=512#x')).toBe('https://example.com/a.jpg');
        expect(getCoverIdentity('')).toBe('');
    });
});

describe('describing a cover url', () => {
    it('reads back the size a url asks for', () => {
        expect(describeCoverUrl('folia-cover:/song/a.jpg?size=1024')).toEqual({ provider: 'local', requestedSize: 1024 });
        expect(describeCoverUrl('http://nas.local/rest/getCoverArt?id=42&size=400')).toEqual({ provider: 'navidrome', requestedSize: 400 });
        expect(describeCoverUrl('https://example.com/a.jpg')).toEqual({ provider: 'other', requestedSize: null });
    });

    it('reports nothing for an empty url or one that is not resizable', () => {
        expect(describeCoverUrl('')).toBeNull();
        expect(describeCoverUrl('data:image/png;base64,AAA')).toBeNull();
    });
});
