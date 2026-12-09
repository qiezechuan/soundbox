import type { TFunction } from 'i18next';
import type { PerfCheckSettings } from './perfCheckTypes';

// src/components/perfCheck/perfCheckText.ts
// How the check names a set of settings, the same in its progress card and its results.

/** Just the two switches that ride along with a set of settings, apart from the measured three. */
type LighterSwitches = Pick<PerfCheckSettings, 'staticMode' | 'disableHomeDynamicBackground'>;

/** The three settings as short labels: frame-rate cap, canvas resolution as a percentage, anti-aliasing. */
export const settingLabels = (t: TFunction, settings: PerfCheckSettings): string[] => [
    settings.frameRate === 'off' ? t('perfCheck.frameRateOff') : t('perfCheck.frameRateCap', { fps: settings.frameRate }),
    t('perfCheck.scale', { percent: Math.round(settings.scale * 100) }),
    t(`perfCheck.antialias_${settings.antialias}`),
];

/** The three labels in one line. */
export const settingsLine = (t: TFunction, settings: PerfCheckSettings): string => settingLabels(t, settings).join(t('perfCheck.listSeparator'));

/**
 * The lighter switches these settings turn on beside the measured three, as labels: static mode and
 * the home background still. Kept out of `settingLabels` so the rows of the results table stay about
 * what the check measured; the results name them once, beside the recommendation.
 */
export const lighterLabels = (t: TFunction, settings: LighterSwitches): string[] => [
    ...(settings.staticMode ? [t('perfCheck.lighterStaticMode')] : []),
    ...(settings.disableHomeDynamicBackground ? [t('perfCheck.lighterHomeBackground')] : []),
];

/** What a set of settings also turns on, one line for the results; null when it turns on none. */
export const lighterLine = (t: TFunction, settings: LighterSwitches): string | null => {
    const labels = lighterLabels(t, settings);
    return labels.length ? t('perfCheck.lighterOn', { settings: labels.join(t('perfCheck.listSeparator')) }) : null;
};
