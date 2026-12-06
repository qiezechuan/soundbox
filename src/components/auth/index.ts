// src/components/auth/index.ts
// 账号体系的界面出口：外面只关心「守门人」和「设置页里的账号页」。

export { default as AuthGate } from './AuthGate';
export { default as LoginScreen } from './LoginScreen';
export { default as SetupScreen } from './SetupScreen';
export { useAuthSurfaceTheme, resolveAuthIsDaylight } from './authTheme';
