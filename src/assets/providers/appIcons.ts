import foliaIcon from './folia.svg';

// src/assets/providers/appIcons.ts
// soundbox: the online platforms are stripped, so only the app's own icon is left. The mapping and
// the accessor stay, so callers do not need to know that the table is empty.

export const PROVIDER_APP_ICONS: Record<string, string> = {};

/** 本地曲库等"自家人"来源统一用的图标 key。 */
export const FOLIA_ICON_KEY = 'folia';

/** 兜底图标：本应用本尊。 */
export const FOLIA_APP_ICON = foliaIcon;

/** 拿平台的应用图标；没登记的（含空值）一律回落本应用图标，调用方不必判空。 */
export const getProviderAppIcon = (providerId: string | null | undefined): string => (
    (providerId && PROVIDER_APP_ICONS[providerId]) || foliaIcon
);
