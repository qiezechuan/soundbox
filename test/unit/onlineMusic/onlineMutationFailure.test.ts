import { afterAll, describe, expect, it } from 'vitest';
import i18n from '../../../src/i18n/config';
import { onlineMutationFailureText } from '../../../src/services/onlineMusic/failure/onlineMutationFailure';
import { registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '../../../src/services/onlineMusic/providerRegistry';
import { OnlineProviderError, type OnlineMusicProvider } from '../../../src/types/onlineMusic';

// A refused like or playlist addition says what failed and, where the error tells it, why.
// soundbox 不注册内置平台：平台名来自 provider 自己的 displayName，这里挂一个来验文案。
const providerId = 'mutation-test';
const platform = 'Test Platform';
registerOnlineMusicProvider({
    id: providerId,
    displayName: platform,
    capabilities: {
        search: false, playback: false, lyrics: false, auth: false, userLibrary: false, playlists: false,
        albums: false, artists: false, recommendations: false, mutations: true, wordByWordLyrics: false,
    },
    normalizeSong: (raw: unknown) => ({ id: String((raw as { id?: string }).id || '') }),
} as unknown as OnlineMusicProvider);
afterAll(() => unregisterOnlineMusicProvider(providerId));

const t = (key: string, values?: Record<string, string | number>) => i18n.t(key, { ...values, lng: 'en' });
const text = (error: unknown) => onlineMutationFailureText(error, 'Failed', t);

describe('online mutation failure text', () => {
    it('names the reason from the shared error code and HTTP status', () => {
        expect(text(new OnlineProviderError('auth-required', 'x', providerId))).toBe(`Failed: ${platform} sign-in expired`);
        expect(text(new OnlineProviderError('unsupported', 'x', providerId))).toBe(`Failed: ${platform} does not support this for this song`);
        expect(text(new OnlineProviderError('network', 'x', providerId))).toBe(`Failed: Cannot connect to ${platform}`);
        expect(text(new OnlineProviderError('unavailable', 'x', providerId, 'upstream-error', 403))).toBe(`Failed: Request refused by ${platform} (HTTP 403)`);
        expect(text(new OnlineProviderError('unavailable', 'x', providerId, 'upstream-error', 429))).toBe(`Failed: ${platform}: try again later`);
    });
    it('keeps the caller\'s text alone when the error says nothing usable', () => {
        expect(text(new Error('boom'))).toBe('Failed');
        expect(text(new OnlineProviderError('invalid-response', 'x', providerId))).toBe('Failed');
        expect(text(new OnlineProviderError('auth-required', 'x'))).toBe('Failed');
    });
});
