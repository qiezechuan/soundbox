// src/components/auth/LoginScreen.tsx
// 音舱的登录页：一张玻璃卡片里只有「应用账号」密码登录，允许访客播放时卡片脚部多一个「以访客身份进入」。
// NAS 免密登录入口已下线：端口直连 / PC / 手机端都拿不到飞牛身份头，那条通道注定走不通。
//
// 这里不判断会话、不发请求，所有状态都在 useAuthStore 里：本组件只负责画和收集输入。

import React, { useState } from 'react';
import { LockKeyhole, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/useAuthStore';
import { AuthAlert, AuthBrand, AuthPasswordField, AuthField, AuthScaffold, AuthSubmit } from './AuthParts';
import { authErrorMessage } from './authMessages';

const LoginScreen: React.FC = () => {
    const { t } = useTranslation();
    const status = useAuthStore(state => state.status);
    const busy = useAuthStore(state => state.busy);
    const errorCode = useAuthStore(state => state.errorCode);
    const loginWithPassword = useAuthStore(state => state.loginWithPassword);
    const continueAsGuest = useAuthStore(state => state.continueAsGuest);
    const clearError = useAuthStore(state => state.clearError);

    const guestAllowed = Boolean(status?.guestPlaybackAllowed);
    const hasNoAccount = (status?.userCount ?? 0) === 0;

    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [localError, setLocalError] = useState<string | null>(null);

    const message = localError ?? authErrorMessage(t, errorCode);

    const submitPassword = async (event: React.FormEvent) => {
        event.preventDefault();
        setLocalError(null);
        if (!username.trim() || !password) {
            setLocalError(t('auth.errors.required'));
            return;
        }
        await loginWithPassword({ username, password });
    };

    return (
        <AuthScaffold footer={`SOUNDBOX · ${t('auth.footerAccountStoredOnNas')}`}>
            <AuthBrand />

            {message ? <AuthAlert>{message}</AuthAlert> : null}

            {hasNoAccount ? (
                <div className="sbauth-note">
                    <strong>{t('auth.firstAccountTitle')}</strong>
                    <span>{t('auth.firstAccountHint')}</span>
                </div>
            ) : null}

            <form className="sbauth-form" onSubmit={submitPassword}>
                <AuthField
                    label={t('auth.username')}
                    value={username}
                    onChange={value => { setUsername(value); if (message) { setLocalError(null); clearError(); } }}
                    placeholder={t('auth.usernamePlaceholder')}
                    autoComplete="username"
                    autoFocus
                    disabled={busy}
                    invalid={Boolean(message)}
                    icon={<UserRound size={16} strokeWidth={1.7} aria-hidden="true" />}
                />
                <AuthPasswordField
                    label={t('auth.password')}
                    value={password}
                    onChange={value => { setPassword(value); if (message) { setLocalError(null); clearError(); } }}
                    placeholder={t('auth.passwordPlaceholder')}
                    autoComplete="current-password"
                    disabled={busy}
                    invalid={Boolean(message)}
                    icon={<LockKeyhole size={16} strokeWidth={1.7} aria-hidden="true" />}
                />
                <AuthSubmit
                    busy={busy}
                    idleLabel={hasNoAccount ? t('auth.createAccount') : t('auth.signIn')}
                    busyLabel={hasNoAccount ? t('auth.creatingAccount') : t('auth.signingIn')}
                    onClick={() => { /* 表单的 onSubmit 负责提交 */ }}
                />
            </form>

            <div className="sbauth-panel-foot">
                <span>{guestAllowed ? t('auth.guestHint') : t('auth.localAccountHint')}</span>
                {guestAllowed ? (
                    <button type="button" className="sbauth-link" onClick={continueAsGuest} disabled={busy}>
                        {t('auth.guestEnter')}
                    </button>
                ) : null}
            </div>
        </AuthScaffold>
    );
};

export default LoginScreen;
