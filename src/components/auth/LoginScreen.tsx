// src/components/auth/LoginScreen.tsx
// 音舱的登录页：一张玻璃卡片里放两个 Tab —— 经飞牛网关进来时是「NAS 账号」一键进，
// 直连端口 / PC / 手机端是「应用账号」密码登录；允许访客播放时卡片脚部多一个「以访客身份进入」。
//
// 这里不判断会话、不发请求，所有状态都在 useAuthStore 里：本组件只负责画和收集输入。

import React, { useRef, useState } from 'react';
import { KeyRound, LockKeyhole, RefreshCw, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/useAuthStore';
import { AuthAlert, AuthBrand, AuthPasswordField, AuthField, AuthScaffold, AuthSubmit } from './AuthParts';
import { authErrorMessage } from './authMessages';

type LoginTab = 'nas' | 'local';

const TABS: readonly LoginTab[] = ['nas', 'local'];

const LoginScreen: React.FC = () => {
    const { t } = useTranslation();
    const status = useAuthStore(state => state.status);
    const busy = useAuthStore(state => state.busy);
    const errorCode = useAuthStore(state => state.errorCode);
    const loginWithPassword = useAuthStore(state => state.loginWithPassword);
    const loginWithNas = useAuthStore(state => state.loginWithNas);
    const refreshStatus = useAuthStore(state => state.refreshStatus);
    const continueAsGuest = useAuthStore(state => state.continueAsGuest);
    const clearError = useAuthStore(state => state.clearError);

    const identityPresent = Boolean(status?.gatewayIdentity?.present);
    const nasUsername = status?.gatewayIdentity?.username ?? '';
    const gatewayAvailable = Boolean(status?.gatewayAvailable);
    const guestAllowed = Boolean(status?.guestPlaybackAllowed);
    const firstVisitor = identityPresent && (status?.userCount ?? 0) === 0;

    // 用户点过 Tab 之后以他的选择为准；没点过就按「这次请求是不是从网关来的」自动落位。
    const [manualTab, setManualTab] = useState<LoginTab | null>(null);
    const activeTab: LoginTab = manualTab ?? (identityPresent ? 'nas' : 'local');
    const tabRefs = useRef<Partial<Record<LoginTab, HTMLButtonElement | null>>>({});

    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [localError, setLocalError] = useState<string | null>(null);

    const message = localError ?? authErrorMessage(t, errorCode);

    const selectTab = (next: LoginTab, focus = false) => {
        setManualTab(next);
        setLocalError(null);
        clearError();
        if (focus) tabRefs.current[next]?.focus();
    };

    const onTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const index = TABS.indexOf(activeTab);
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault();
            const step = event.key === 'ArrowRight' ? 1 : -1;
            selectTab(TABS[(index + step + TABS.length) % TABS.length], true);
        } else if (event.key === 'Home') {
            event.preventDefault();
            selectTab(TABS[0], true);
        } else if (event.key === 'End') {
            event.preventDefault();
            selectTab(TABS[TABS.length - 1], true);
        }
    };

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

            <div className="sbauth-tabs" role="tablist" aria-label={t('auth.tabsLabel')} onKeyDown={onTabKeyDown}>
                {TABS.map(tab => (
                    <button
                        key={tab}
                        ref={node => { tabRefs.current[tab] = node; }}
                        type="button"
                        role="tab"
                        id={`sbauth-tab-${tab}`}
                        className="sbauth-tab"
                        aria-selected={activeTab === tab}
                        aria-controls={`sbauth-panel-${tab}`}
                        tabIndex={activeTab === tab ? 0 : -1}
                        onClick={() => selectTab(tab)}
                    >
                        {tab === 'nas' ? <KeyRound size={15} strokeWidth={1.8} aria-hidden="true" /> : <UserRound size={15} strokeWidth={1.8} aria-hidden="true" />}
                        <span>{tab === 'nas' ? t('auth.tabNas') : t('auth.tabLocal')}</span>
                    </button>
                ))}
            </div>

            {message ? <AuthAlert>{message}</AuthAlert> : null}

            {activeTab === 'nas' ? (
                <div className="sbauth-form" role="tabpanel" id="sbauth-panel-nas" aria-labelledby="sbauth-tab-nas">
                    {identityPresent ? (
                        <>
                            <AuthAlert calm>{t('auth.nasDetectedHint', { username: nasUsername })}</AuthAlert>
                            <AuthSubmit
                                busy={busy}
                                idleLabel={t('auth.nasEnterAs', { username: nasUsername })}
                                busyLabel={t('auth.signingIn')}
                                icon={<KeyRound size={16} strokeWidth={1.8} aria-hidden="true" />}
                                onClick={() => { void loginWithNas(); }}
                            />
                            {firstVisitor ? (
                                <div className="sbauth-note">
                                    <strong>{t('auth.nasFirstAdminTitle')}</strong>
                                    <span>{t('auth.nasFirstAdminHint')}</span>
                                </div>
                            ) : null}
                        </>
                    ) : (
                        <>
                            <AuthAlert calm>{gatewayAvailable ? t('auth.nasNotDetectedHint') : t('auth.nasUnavailableHint')}</AuthAlert>
                            <button type="button" className="sbauth-ghost" onClick={() => { void refreshStatus(); }}>
                                <RefreshCw size={15} strokeWidth={1.8} aria-hidden="true" />
                                <span>{t('auth.nasRecheck')}</span>
                            </button>
                            <button type="button" className="sbauth-link" onClick={() => selectTab('local')}>
                                {t('auth.useLocalInstead')}
                            </button>
                        </>
                    )}
                </div>
            ) : (
                <form className="sbauth-form" role="tabpanel" id="sbauth-panel-local" aria-labelledby="sbauth-tab-local" onSubmit={submitPassword}>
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
                        idleLabel={t('auth.signIn')}
                        busyLabel={t('auth.signingIn')}
                        onClick={() => { /* 表单的 onSubmit 负责提交 */ }}
                    />
                </form>
            )}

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
