// src/components/auth/AuthGate.tsx
// 音舱的守门人：包在主界面外面，按相位决定「放进去 / 先登录 / 先初始化」。
//
// 相位在 useAuthStore 里维护，这里只做三件事：
//   1. 挂载时问一次后端状态（bootstrap）；
//   2. 订阅 authClient 广播的会话失效事件，把用户退回登录页；
//   3. 按相位渲染。
// phase === 'disabled' 时整层透明：浏览器里跑纯前端构建（没有注入 window.__NAS_MUSIC__）照旧直进。

import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AUTH_REQUIRED_EVENT } from '../../services/auth/authClient';
import { useAuthStore } from '../../stores/useAuthStore';
import { AuthBrand, AuthScaffold } from './AuthParts';
import LoginScreen from './LoginScreen';
import SetupScreen from './SetupScreen';

/** 探状态的这一两百毫秒：给一个同款卡片，不要白屏。 */
const AuthLoadingScreen: React.FC = () => {
    const { t } = useTranslation();

    return (
        <AuthScaffold footer="SOUNDBOX · FOLIA">
            <AuthBrand />
            <div className="sbauth-form" style={{ marginTop: 24, alignItems: 'center' }}>
                <span className="sbauth-spinner" aria-hidden="true" />
                <p className="sbauth-tagline" role="status">{t('auth.checkingSession')}</p>
            </div>
        </AuthScaffold>
    );
};

const AuthGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const phase = useAuthStore(state => state.phase);
    const bootstrap = useAuthStore(state => state.bootstrap);
    const handleSessionExpired = useAuthStore(state => state.handleSessionExpired);

    useEffect(() => {
        void bootstrap();
    }, [bootstrap]);

    useEffect(() => {
        const onSessionExpired = () => handleSessionExpired();
        window.addEventListener(AUTH_REQUIRED_EVENT, onSessionExpired);
        return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onSessionExpired);
    }, [handleSessionExpired]);

    if (phase === 'disabled' || phase === 'ready') return <>{children}</>;
    if (phase === 'setup') return <SetupScreen />;
    if (phase === 'login') return <LoginScreen />;
    return <AuthLoadingScreen />;
};

export default AuthGate;
