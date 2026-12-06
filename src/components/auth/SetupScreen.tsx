// src/components/auth/SetupScreen.tsx
// 首次部署的初始化向导：一个用户都没有时出现，就地创建一个管理员，并把「允许未登录访客仅播放」定下来。
//
// 密码长度在这里先挡一道（后端也挡），好处是用户不用等一次往返才知道自己少打了几个字。

import React, { useState } from 'react';
import { LockKeyhole, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/useAuthStore';
import { AuthAlert, AuthBrand, AuthPasswordField, AuthField, AuthScaffold, AuthSubmit } from './AuthParts';
import { authErrorMessage } from './authMessages';

/** 与 server/auth/password.mjs 的 PASSWORD_MIN_LENGTH 保持一致。 */
const PASSWORD_MIN_LENGTH = 8;

const SetupScreen: React.FC = () => {
    const { t } = useTranslation();
    const busy = useAuthStore(state => state.busy);
    const errorCode = useAuthStore(state => state.errorCode);
    const submitSetup = useAuthStore(state => state.submitSetup);
    const clearError = useAuthStore(state => state.clearError);

    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [allowGuestPlayback, setAllowGuestPlayback] = useState(false);
    const [localError, setLocalError] = useState<string | null>(null);

    const message = localError ?? authErrorMessage(t, errorCode);

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        setLocalError(null);

        if (!username.trim()) {
            setLocalError(t('auth.errors.username-too-short'));
            return;
        }
        if (password.length < PASSWORD_MIN_LENGTH) {
            setLocalError(t('auth.errors.password-too-short'));
            return;
        }
        if (password !== confirmPassword) {
            setLocalError(t('auth.errors.password-mismatch'));
            return;
        }

        await submitSetup({ username, password, confirmPassword, allowGuestPlayback });
    };

    const resetMessage = () => {
        if (message) {
            setLocalError(null);
            clearError();
        }
    };

    return (
        <AuthScaffold footer={`SOUNDBOX · ${t('auth.setupFooter')}`}>
            <AuthBrand note={t('auth.setupTagline')} />

            {message ? <AuthAlert>{message}</AuthAlert> : null}

            <form className="sbauth-form" onSubmit={submit}>
                <AuthField
                    label={t('auth.username')}
                    value={username}
                    onChange={value => { setUsername(value); resetMessage(); }}
                    placeholder={t('auth.setupUsernamePlaceholder')}
                    autoComplete="username"
                    autoFocus
                    disabled={busy}
                    invalid={Boolean(message)}
                    icon={<UserRound size={16} strokeWidth={1.7} aria-hidden="true" />}
                />
                <AuthPasswordField
                    label={t('auth.password')}
                    value={password}
                    onChange={value => { setPassword(value); resetMessage(); }}
                    placeholder={t('auth.setupPasswordPlaceholder')}
                    autoComplete="new-password"
                    disabled={busy}
                    invalid={Boolean(message)}
                    icon={<LockKeyhole size={16} strokeWidth={1.7} aria-hidden="true" />}
                />
                <p className="sbauth-hint">{t('auth.passwordRule', { count: PASSWORD_MIN_LENGTH })}</p>
                <AuthPasswordField
                    label={t('auth.confirmPassword')}
                    value={confirmPassword}
                    onChange={value => { setConfirmPassword(value); resetMessage(); }}
                    placeholder={t('auth.confirmPasswordPlaceholder')}
                    autoComplete="new-password"
                    disabled={busy}
                    invalid={Boolean(message)}
                    icon={<LockKeyhole size={16} strokeWidth={1.7} aria-hidden="true" />}
                />

                <button
                    type="button"
                    className="sbauth-option"
                    role="switch"
                    aria-checked={allowGuestPlayback}
                    disabled={busy}
                    onClick={() => setAllowGuestPlayback(current => !current)}
                >
                    <span className="sbauth-option-text">
                        <span className="sbauth-option-title">{t('auth.allowGuestPlayback')}</span>
                        <span className="sbauth-option-desc">{t('auth.allowGuestPlaybackHint')}</span>
                    </span>
                    <span className="sbauth-track" data-on={allowGuestPlayback ? 'true' : 'false'} aria-hidden="true" />
                </button>

                <div className="sbauth-actions">
                    <AuthSubmit
                        busy={busy}
                        idleLabel={t('auth.setupSubmit')}
                        busyLabel={t('auth.setupSubmitting')}
                        onClick={() => { /* 表单的 onSubmit 负责提交 */ }}
                    />
                </div>
            </form>

            <div className="sbauth-panel-foot">
                <span>{t('auth.setupFootnote')}</span>
            </div>
        </AuthScaffold>
    );
};

export default SetupScreen;
