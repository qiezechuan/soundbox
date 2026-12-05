// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

// Stores read localStorage at import time, and Node's own experimental storage
// shadows jsdom's here, so an in-memory Storage goes in before any import runs.
vi.hoisted(() => {
    const items = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => { items.set(key, String(value)); },
            removeItem: (key: string) => { items.delete(key); },
            clear: () => items.clear(),
            key: (index: number) => Array.from(items.keys())[index] ?? null,
            get length() { return items.size; },
        },
    });
});
import type { ReactElement } from 'react';
import { motionValue } from 'framer-motion';
import monet from '@/components/visualizer/backgrounds/monet/entry';
import nomand from '@/components/visualizer/backgrounds/nomand/entry';
import type { VisualizerBackgroundRenderProps } from '@/components/visualizer/backgrounds/definition';
import { getSizedCoverUrl } from '@/utils/coverUrl';
import { DEFAULT_THEME } from '@/services/baseThemes';

// test/unit/visualizer/fullScreenCoverBackgrounds.test.ts
// Monet and Nomand fill the screen with the cover. soundbox：在线平台的重写规则没了，
// 封面的「原始地址」就是传进来的地址本身，所以它们只把背景用的那一级照原样铺满整屏。

// soundbox：只有本地与 Navidrome 的封面会被改尺寸，平台 CDN 的地址原样返回，所以拿能改的那两种来测。
const LOCAL = 'folia-cover:/song/album.jpg';
const NAVIDROME = 'http://192.168.0.110:4533/rest/getCoverArt?id=42';

const props = (coverUrl: string | null | undefined): VisualizerBackgroundRenderProps => ({
    config: {},
    theme: DEFAULT_THEME,
    isDaylight: false,
    coverUrl,
    audioPower: motionValue(0),
    audioBands: { bass: motionValue(0), lowMid: motionValue(0), mid: motionValue(0), vocal: motionValue(0), treble: motionValue(0) },
    staticMode: false,
    paused: false,
});

describe.each([['monet', monet], ['nomand', nomand]] as const)('%s background cover', (_name, entry) => {
    it.each([LOCAL, NAVIDROME])('fills the screen with %s as given', coverUrl => {
        const backdrop = getSizedCoverUrl(coverUrl, 1024);
        expect(backdrop).not.toBe(coverUrl);
        expect(entry.song?.(props(backdrop))).toEqual([backdrop]);
        const element = entry.render(props(backdrop)) as ReactElement<{ coverUrl?: string | null }>;
        expect(element.props.coverUrl).toBe(backdrop);
    });

    it('keeps no cover as no cover, so the uploaded image still stands in', () => {
        expect(entry.song?.(props(undefined))).toEqual([null]);
        const element = entry.render(props(null)) as ReactElement<{ coverUrl?: string | null }>;
        expect(element.props.coverUrl).toBeNull();
    });
});
