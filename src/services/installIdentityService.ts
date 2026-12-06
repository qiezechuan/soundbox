// src/services/installIdentityService.ts
// 「重新安装」检测。
//
// 卸载时选「删除应用数据」能删干净的是服务端的东西：var 下的账号/配置、target 下的曲库索引与
// 封面缓存（.nas-cache）。但曲库快照、歌单、缩略图还有一份在浏览器 IndexedDB 里，卸载钩子删不到，
// 于是重装后看起来「原来的还在」。
//
// 做法：install_callback 每次全新安装写一个 install-id（升级不动它），这里启动时问后端要这个值，
// 和上次记住的比对。不一致说明用户重装过 —— 把浏览器里上一份数据清掉，让「删除应用数据」名副其实。

import { APP_DATABASE_NAME, appDatabase } from './appDatabase';

const INSTALL_ID_STORAGE_KEY = 'soundbox.installId';

// 不 import nasLibrary：那边要反过来调本模块，绕成环会拖慢首屏。
// 这里自己解析同一个 apiBase（注入配置优先，其次 BASE_URL + /nas/api）。
const nasConfig = (): { apiBase?: string } | undefined => (
    typeof window === 'undefined'
        ? undefined
        : (window as unknown as { __NAS_MUSIC__?: { apiBase?: string } }).__NAS_MUSIC__
);

const API_BASE = (
    nasConfig()?.apiBase
    || `${import.meta.env.BASE_URL.replace(/\/+$/, '')}/nas/api`
).replace(/\/+$/, '');

/** 删掉整个本地库：Dexie 连接先关，再删库，避免残留句柄让 deleteDatabase 一直 blocked。 */
const wipeLocalDatabase = async (): Promise<void> => {
    try {
        await appDatabase.delete();
        return;
    } catch (error) {
        console.warn('[InstallIdentity] Dexie 删库失败，退回原生 deleteDatabase', error);
    }
    await new Promise<void>(resolve => {
        try {
            const request = indexedDB.deleteDatabase(APP_DATABASE_NAME);
            request.onsuccess = () => resolve();
            request.onerror = () => resolve();
            request.onblocked = () => resolve();
        } catch {
            resolve();
        }
    });
};

const readRememberedId = (): string => {
    try {
        return localStorage.getItem(INSTALL_ID_STORAGE_KEY) || '';
    } catch {
        return '';
    }
};

const rememberId = (installId: string) => {
    try {
        localStorage.setItem(INSTALL_ID_STORAGE_KEY, installId);
    } catch {
        // 无痕模式/存储被禁：下次还会再判一次，最坏是多清一次，不报错
    }
};

const runSync = async (): Promise<void> => {
    if (!nasConfig()) return;

    let installId = '';
    try {
        const response = await fetch(`${API_BASE}/install-info`);
        if (!response.ok) return;
        const data = await response.json() as { installId?: string };
        installId = String(data.installId || '').trim();
    } catch {
        return;
    }
    // 老包或接口异常时宁可不动作，也不能误清用户数据
    if (!installId) return;

    const remembered = readRememberedId();
    if (!remembered) {
        rememberId(installId);
        return;
    }
    if (remembered === installId) return;

    // 先记下新身份再清：清到一半被打断也不会在下次启动重复清
    rememberId(installId);
    await wipeLocalDatabase();
    console.log('[InstallIdentity] 检测到重新安装，已清空上一份本地曲库、歌单与缩略图');
    // 库实例刚被删掉，其它模块手里的旧连接已经失效，重载一次让它们拿到干净的新库
    window.location.reload();
};

let syncPromise: Promise<void> | null = null;

/** 幂等：一次启动里只会真正比对一次；在曲库灌入之前调用。 */
export const syncInstallIdentity = (): Promise<void> => {
    if (syncPromise) return syncPromise;
    syncPromise = runSync().catch(error => {
        console.warn('[InstallIdentity] 安装身份校验失败', error);
    });
    return syncPromise;
};
