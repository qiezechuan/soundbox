import { describe, expect, it } from 'vitest';
import en from '@/i18n/locales/en';
import zhCN from '@/i18n/locales/zh-CN';
import ind from '@/i18n/locales/in';
import vi from '@/i18n/locales/vi';
import { listOnlineMusicProviders } from '@/services/onlineMusic/providerRegistry';

// test/unit/i18n/providerName.test.ts
// A provider names itself in the interface through `shortNameKey` (`onlineProviderName.<id>`), and the
// interface translates it. These pin that the bundles carry exactly the names of the providers that are
// actually registered —— soundbox 不注册任何在线平台，所以四份文案里也不该再留着平台名。

type Bundle = { onlineProviderName?: Record<string, string> };
const names = (bundle: unknown): Record<string, string> => (bundle as Bundle).onlineProviderName ?? {};

describe('provider names in the locale bundles', () => {
    it('carries a short name for every registered provider, in every language', () => {
        const ids = listOnlineMusicProviders().map(provider => provider.id).sort();
        for (const bundle of [en, zhCN, ind, vi]) {
            expect(Object.keys(names(bundle)).sort()).toEqual(ids);
        }
    });

    it('leaves no platform name behind now that no online provider is registered', () => {
        expect(listOnlineMusicProviders()).toHaveLength(0);
        for (const bundle of [en, zhCN, ind, vi]) {
            expect(names(bundle)).toEqual({});
        }
    });
});
