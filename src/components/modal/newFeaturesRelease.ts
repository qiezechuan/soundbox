import { DatabaseBackup, FolderCheck, Gauge, Mic, MousePointer2, Wand2, Zap } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

// src/components/modal/newFeaturesRelease.ts

type NewFeatureCard = {
    id: string;
    icon: LucideIcon;
};

type NewFeaturesRelease = {
    i18nKey: string;
    /** 重大更新：介绍上方显示「<代号> Update · 重大更新」标签；代号不翻译，文案在 help.majorUpdateLabel。
     *  servicePack：同一重大更新的热修复版，标签改成「<代号> Update SP<n> · 重大更新」，文案在 help.servicePackLabel。 */
    majorUpdate?: { codename: string; servicePack?: number };
    features: NewFeatureCard[];
};

// Defines the current release's cards; their localized text lives under i18nKey in every locale.
// 「我的音悦」定制版：这里写的是本仓自己的功能更新，不再沿用上游 Folia Web 的更新内容。
export const NEW_FEATURES_RELEASE: NewFeaturesRelease = {
    i18nKey: 'releaseNotes.v1_0_1',
    features: [
        { id: 'lyricMatch', icon: Mic },
        { id: 'scanProgress', icon: Gauge },
        { id: 'lyricCache', icon: DatabaseBackup },
        { id: 'fasterScan', icon: Zap },
        { id: 'reinstallRestore', icon: FolderCheck },
        { id: 'textCursor', icon: MousePointer2 },
    ],
};
