// src/utils/appSplash.ts
// 控制 index.html 内联的首屏加载遮罩：React 挂载后淡出，动画结束再从 DOM 摘掉。

const SPLASH_ELEMENT_ID = 'app-splash';
// 与 index.html 中 #app-splash 的 transition 时长保持一致。
const FADE_OUT_MS = 320;
// 与 index.html 中音符动效（app-splash-note-rise / app-splash-glow / app-splash-sheen）时长一致：
// 每次启动都把这遍动效完整播完，React 挂载再快也不提前把遮罩切走。
const MIN_VISIBLE_MS = 1200;

declare global {
    interface Window {
        // index.html 内联脚本在遮罩绘制时写入的 performance.now() 时间戳。
        __APP_SPLASH_START__?: number;
    }
}

// 淡出并移除首屏加载遮罩；遮罩不存在（OBS 源已提前移除、或已经调用过）时是空操作。
export const hideAppSplash = (): void => {
    const splash = document.getElementById(SPLASH_ELEMENT_ID);
    if (!splash) {
        return;
    }
    const fadeOut = (): void => {
        splash.classList.add('is-hiding');
        window.setTimeout(() => splash.remove(), FADE_OUT_MS);
    };
    // 用户在系统里关掉动效时没有东西可看，立刻放行。
    const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
        fadeOut();
        return;
    }
    const startedAt =
        typeof window.__APP_SPLASH_START__ === 'number' ? window.__APP_SPLASH_START__ : 0;
    const remaining = startedAt > 0 ? MIN_VISIBLE_MS - (performance.now() - startedAt) : 0;
    if (remaining > 0) {
        window.setTimeout(fadeOut, remaining);
        return;
    }
    fadeOut();
};
