import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '../../../../dev/dedicatus/ipcChannels.mjs';

// test/unit/dedicatus/contracts/providerRegistration.test.ts
// D122：soundbox 是纯本地曲库播放器，不登记任何在线平台。这条契约因此反过来守：
// providerRegistry.ts 里不许再出现 `registerOnlineMusicProvider(xxxProvider);` 这种平台注册，
// 桌面端也不许再出现 electron/<平台>/ 的桥、<平台>-api-request 通道或 src 里指向平台实现的 import。
// 原来“登记了就要到处都登记”的那套在零平台下是空转，改成这样才拦得住平台悄悄回来。

const ROOT = path.resolve(__dirname, '../../../..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

/** 曾经内置、soundbox 不再要的平台 id。 */
const PLATFORM_IDS = ['netease', 'kugou', 'qq', 'spotify', 'ytm', 'qishui', 'bodian', 'appleMusic', 'fnmusic'];

/** providerRegistry.ts 里仍在按平台写法注册的 id（`registerOnlineMusicProvider(neteaseProvider)` → netease）。 */
const registeredIds = () => [...read('src/services/onlineMusic/providerRegistry.ts').matchAll(/^registerOnlineMusicProvider\((\w+)Provider\);/gm)]
    .map(match => match[1]);

describe('D122 no online platform is registered anywhere', () => {
    it('registers no platform in providerRegistry.ts', () => {
        expect(registeredIds()).toEqual([]);
    });

    it('keeps no desktop bridge and no request channel for a platform', () => {
        const bridges = PLATFORM_IDS.filter(id => existsSync(path.join(ROOT, 'electron', id)));
        const channels = Object.keys(IPC_CHANNELS).filter(channel => PLATFORM_IDS.some(id => channel.startsWith(`${id}-`)));

        expect(bridges).toEqual([]);
        expect(channels).toEqual([]);
    });

    it('imports no platform implementation from src', () => {
        const imports = PLATFORM_IDS.flatMap(id => [`onlineMusic/${id}`, `${id}Transport`, `${id}/signIn`]
            .filter(spelling => read('src/services/onlineMusic/providerRegistry.ts').includes(spelling)));

        expect(imports).toEqual([]);
    });
});
