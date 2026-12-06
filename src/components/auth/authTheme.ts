// src/components/auth/authTheme.ts
// 登录界面的配色。
//
// 登录页在 App 之前渲染，此时 buildAppStyle 算出的 --bg-color / --text-* 还没写到根节点上，
// 所以这里按同一套规则自己算一遍：取 services/baseThemes 的昼夜基准配色（与播放器默认主题完全
// 一致），再跟随「外观 → 跟随系统主题」这个开关。这样登录页和播放器是同一块黑、同一个强调色。

import { useEffect, useMemo, useState } from 'react';
import type React from 'react';
import { BASE_DUAL_THEME } from '../../services/baseThemes';
import {
    FOLLOW_SYSTEM_THEME_STORAGE_KEY,
    readSystemThemeIsDaylight,
} from '../../stores/useThemeSettingsStore';
import { getStoredBoolean } from '../../stores/storagePrimitives';

const DAYLIGHT_STORAGE_KEY = 'default_theme_daylight';

/** 和 useThemeSettingsStore 的初始值同规则：跟随时看系统，否则看本地存的默认主题。 */
export const resolveAuthIsDaylight = (): boolean => {
    const storedDaylight = getStoredBoolean(DAYLIGHT_STORAGE_KEY, false);
    if (getStoredBoolean(FOLLOW_SYSTEM_THEME_STORAGE_KEY, false)) {
        return readSystemThemeIsDaylight() ?? storedDaylight;
    }
    return storedDaylight;
};

/** 「跟随系统主题」开着时，系统切换昼夜要立刻反映到登录页上。 */
const useSystemDaylight = (enabled: boolean): boolean | null => {
    const [systemDaylight, setSystemDaylight] = useState<boolean | null>(() => readSystemThemeIsDaylight());

    useEffect(() => {
        if (!enabled || typeof window.matchMedia !== 'function') return;
        const query = window.matchMedia('(prefers-color-scheme: light)');
        const onChange = (event: MediaQueryListEvent) => setSystemDaylight(event.matches);
        setSystemDaylight(query.matches);
        query.addEventListener('change', onChange);
        return () => query.removeEventListener('change', onChange);
    }, [enabled]);

    return systemDaylight;
};

/** #rgb / #rrggbb → 相对亮度（0=黑, 1=白）；认不出来就当黑，宁可字变白也别糊成一片。 */
const relativeLuminance = (hex: string): number => {
    const raw = hex.trim().replace('#', '');
    const full = raw.length === 3 ? raw.split('').map(char => char + char).join('') : raw;
    if (!/^[0-9a-fA-F]{6}$/.test(full)) return 0;
    const channel = (offset: number): number => {
        const value = parseInt(full.slice(offset, offset + 2), 16) / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
};

const contrastRatio = (a: string, b: string): number => {
    const light = Math.max(relativeLuminance(a), relativeLuminance(b));
    const dark = Math.min(relativeLuminance(a), relativeLuminance(b));
    return (light + 0.05) / (dark + 0.05);
};

/** 强调色上的文字色：在主题的墨色与底色里挑对比度更高的那个（和播放器的 resolveTextOnAccent 同思路）。 */
const resolveOnAccent = (accent: string, ink: string, background: string): string => (
    contrastRatio(accent, ink) >= contrastRatio(accent, background) ? ink : background
);

export interface AuthSurfaceTheme {
    isDaylight: boolean;
    /** 登录页根节点上的 CSS 变量；auth.css 只认这些变量。 */
    style: React.CSSProperties;
}

/**
 * 登录 / 初始化向导的根节点样式。
 *
 * 变量名刻意不复用 --bg-color / --text-primary：登录页与播放器不同屏，但共用一个名字会让
 * 「这块颜色是谁设的」变难排查，也让登录页的深浅色切换有自己唯一的入口。
 */
export const useAuthSurfaceTheme = (): AuthSurfaceTheme => {
    const followSystem = useMemo(() => getStoredBoolean(FOLLOW_SYSTEM_THEME_STORAGE_KEY, false), []);
    const systemDaylight = useSystemDaylight(followSystem);
    const isDaylight = followSystem
        ? (systemDaylight ?? getStoredBoolean(DAYLIGHT_STORAGE_KEY, false))
        : resolveAuthIsDaylight();

    const theme = isDaylight ? BASE_DUAL_THEME.light : BASE_DUAL_THEME.dark;

    const style = {
        '--sb-bg': theme.backgroundColor,
        '--sb-ink': theme.primaryColor,
        '--sb-ink-soft': theme.secondaryColor,
        '--sb-accent': theme.accentColor,
        '--sb-on-accent': resolveOnAccent(theme.accentColor, theme.primaryColor, theme.backgroundColor),
        colorScheme: isDaylight ? 'light' : 'dark',
    } as React.CSSProperties;

    return { isDaylight, style };
};
