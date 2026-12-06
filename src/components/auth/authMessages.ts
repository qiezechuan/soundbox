// src/components/auth/authMessages.ts
// 后端错误码 → 当前语言的说明。码是契约，文案在 i18n 里；这里只负责「认不出来的码别把 key 念给用户」。

import type { TFunction } from 'i18next';
import type { AuthErrorCode } from '../../services/auth/authClient';

/** 把错误码翻成一句话；没有码就没有话（界面据此决定要不要画错误条）。 */
export const authErrorMessage = (t: TFunction, code: AuthErrorCode | null | undefined): string => {
    if (!code) return '';
    return t(`auth.errors.${code}`, { defaultValue: t('auth.errors.unknown') });
};
