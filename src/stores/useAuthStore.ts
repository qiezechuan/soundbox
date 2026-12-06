// src/stores/useAuthStore.ts
// 音舱账号体系的唯一状态源：当前是谁、要不要先登录、登录失败为什么。
//
// 相位（phase）是这一个 store 的核心：
//   disabled — 不是音舱后端（没有注入 window.__NAS_MUSIC__），账号体系整体不存在，界面照常进
//   loading  — 正在问后端「初始化过没有 / 我是不是已经登录了」
//   setup    — 一个用户都没有：走首次部署初始化向导
//   login    — 有用户但没会话：走登录页
//   ready    — 有会话（或访客模式）：放进主界面
//
// 之所以要这个相位而不是「登录成功就渲染」：<audio>/<img> 这类直连资源靠 Cookie 鉴权，
// 没登录时拉曲库只会拿到 401，先挡在门外比进去看一堆空列表体面。

import { create } from 'zustand';
import {
    AuthError,
    changeOwnPassword,
    createUser,
    deleteUser,
    fetchAuthStatus,
    fetchCurrentUser,
    fetchUsers,
    isAccountAuthEnabled,
    loginWithNasAccount,
    loginWithPassword as requestPasswordLogin,
    logoutSession,
    saveGuestPlayback,
    setupAccount,
    updateUser,
    type AuthErrorCode,
    type AuthRole,
    type AuthStatus,
    type AuthUser,
    type AuthUserStatus,
} from '../services/auth/authClient';

export type AuthPhase = 'disabled' | 'loading' | 'setup' | 'login' | 'ready';

interface AuthStoreState {
    phase: AuthPhase;
    status: AuthStatus | null;
    user: AuthUser | null;
    /** 允许未登录播放时，用户可以主动选择「以访客身份进入」。 */
    isGuest: boolean;
    busy: boolean;
    errorCode: AuthErrorCode | null;
    retryAfterMs: number | null;

    bootstrap: () => Promise<void>;
    refreshStatus: () => Promise<void>;
    refreshUser: () => Promise<void>;
    loginWithPassword: (input: { username: string; password: string }) => Promise<boolean>;
    loginWithNas: () => Promise<boolean>;
    submitSetup: (input: { username: string; password: string; confirmPassword: string; allowGuestPlayback: boolean }) => Promise<boolean>;
    continueAsGuest: () => void;
    logout: () => Promise<void>;
    /** 会话被别人作废（改密码 / 管理员禁用 / 30 天到期）时退回登录页。 */
    handleSessionExpired: () => void;
    clearError: () => void;

    changePassword: (input: { currentPassword: string; newPassword: string; confirmPassword: string }) => Promise<boolean>;
    setGuestPlayback: (allow: boolean) => Promise<boolean>;
    loadUsers: () => Promise<AuthUser[]>;
    adminCreateUser: (input: { username: string; password: string; displayName?: string; role: AuthRole }) => Promise<boolean>;
    adminUpdateUser: (userId: string, patch: { displayName?: string; role?: AuthRole; status?: AuthUserStatus; password?: string }) => Promise<boolean>;
    adminDeleteUser: (userId: string) => Promise<boolean>;
}

const GUEST_STORAGE_KEY = 'soundbox_guest_mode';

const readGuestPreference = (): boolean => {
    try {
        return window.localStorage.getItem(GUEST_STORAGE_KEY) === '1';
    } catch {
        return false;
    }
};

const writeGuestPreference = (value: boolean): void => {
    try {
        if (value) window.localStorage.setItem(GUEST_STORAGE_KEY, '1');
        else window.localStorage.removeItem(GUEST_STORAGE_KEY);
    } catch {
        // 隐私模式下写不进去就退化成「只在本次会话里有效」
    }
};

const errorCodeOf = (error: unknown): AuthErrorCode => {
    if (error instanceof AuthError) return error.code;
    return 'unknown';
};

export const useAuthStore = create<AuthStoreState>((set, get) => {
    /** 统一把「请求失败」翻译成界面要的两样东西：错误码 + 可选的重试等待。 */
    const fail = (error: unknown): boolean => {
        const code = errorCodeOf(error);
        const retryAfterMs = error instanceof AuthError && code === 'too-many-attempts'
            ? Number((error as AuthError & { retryAfterMs?: number }).retryAfterMs) || null
            : null;
        set({ busy: false, errorCode: code, retryAfterMs });
        return false;
    };

    const enterWithUser = (user: AuthUser): void => {
        writeGuestPreference(false);
        set({ phase: 'ready', user, isGuest: false, busy: false, errorCode: null, retryAfterMs: null });
    };

    return {
        phase: 'loading',
        status: null,
        user: null,
        isGuest: false,
        busy: false,
        errorCode: null,
        retryAfterMs: null,

        bootstrap: async () => {
            if (!isAccountAuthEnabled()) {
                set({ phase: 'disabled', status: null, user: null, isGuest: false, busy: false, errorCode: null });
                return;
            }

            set({ phase: 'loading', errorCode: null, retryAfterMs: null });
            try {
                const status = await fetchAuthStatus();
                if (status.user) {
                    enterWithUser(status.user);
                    set({ status });
                    return;
                }

                // 允许未登录播放 + 用户上次就是访客 → 直接放进去，不用每次点一遍「访客进入」
                const guestAllowed = Boolean(status.guestPlaybackAllowed);
                const guest = guestAllowed && readGuestPreference();
                set({
                    status,
                    user: null,
                    isGuest: guest,
                    phase: guest ? 'ready' : (status.initialized ? 'login' : 'setup'),
                    busy: false,
                    errorCode: null,
                    retryAfterMs: null,
                });
            } catch (error) {
                // 后端连不上不该把整个应用锁死：给一个可重试的登录页，错误码由界面说明。
                set({ phase: 'login', busy: false, errorCode: errorCodeOf(error), retryAfterMs: null });
            }
        },

        refreshStatus: async () => {
            try {
                const status = await fetchAuthStatus();
                set(state => ({
                    status,
                    user: status.user ?? state.user,
                    isGuest: status.guestPlaybackAllowed ? state.isGuest : false,
                }));
            } catch {
                // 状态探针失败不影响当前界面
            }
        },

        refreshUser: async () => {
            try {
                const result = await fetchCurrentUser();
                if (result.user) set({ user: result.user });
            } catch {
                // 401 已经由 authClient 广播会话失效，这里静默
            }
        },

        loginWithPassword: async ({ username, password }) => {
            set({ busy: true, errorCode: null, retryAfterMs: null });
            try {
                const result = await requestPasswordLogin({ username: username.trim(), password });
                enterWithUser(result.user);
                return true;
            } catch (error) {
                return fail(error);
            }
        },

        loginWithNas: async () => {
            set({ busy: true, errorCode: null, retryAfterMs: null });
            try {
                const result = await loginWithNasAccount();
                enterWithUser(result.user);
                // 首次经网关进来可能刚建档（provisioned=true），刷新一次状态让用户数 / 开关同步
                void get().refreshStatus();
                return true;
            } catch (error) {
                return fail(error);
            }
        },

        submitSetup: async ({ username, password, confirmPassword, allowGuestPlayback }) => {
            if (password !== confirmPassword) {
                set({ errorCode: 'password-mismatch', busy: false, retryAfterMs: null });
                return false;
            }
            set({ busy: true, errorCode: null, retryAfterMs: null });
            try {
                const result = await setupAccount({
                    username: username.trim(),
                    password,
                    displayName: username.trim(),
                    allowGuestPlayback,
                });
                enterWithUser(result.user);
                void get().refreshStatus();
                return true;
            } catch (error) {
                return fail(error);
            }
        },

        continueAsGuest: () => {
            const status = get().status;
            if (!status?.guestPlaybackAllowed) return;
            writeGuestPreference(true);
            set({ phase: 'ready', isGuest: true, user: null, errorCode: null, retryAfterMs: null });
        },

        logout: async () => {
            set({ busy: true });
            try {
                await logoutSession();
            } catch {
                // 会话已经失效也算登出成功，本地照样退回登录页
            }
            writeGuestPreference(false);
            const status = get().status;
            set({
                phase: status && !status.initialized ? 'setup' : 'login',
                user: null,
                isGuest: false,
                busy: false,
                errorCode: null,
                retryAfterMs: null,
            });
            void get().refreshStatus();
        },

        handleSessionExpired: () => {
            const state = get();
            if (state.phase !== 'ready' || state.isGuest) return;
            writeGuestPreference(false);
            set({ phase: 'login', user: null, isGuest: false, busy: false, errorCode: null, retryAfterMs: null });
            void get().refreshStatus();
        },

        clearError: () => set({ errorCode: null, retryAfterMs: null }),

        changePassword: async ({ currentPassword, newPassword, confirmPassword }) => {
            if (newPassword !== confirmPassword) {
                set({ errorCode: 'password-mismatch', busy: false, retryAfterMs: null });
                return false;
            }
            set({ busy: true, errorCode: null, retryAfterMs: null });
            try {
                const result = await changeOwnPassword({ currentPassword, newPassword });
                // 后端改完密码会给当前设备换新会话，其它设备全部作废
                set({ busy: false, user: result.user ?? get().user });
                return true;
            } catch (error) {
                return fail(error);
            }
        },

        setGuestPlayback: async (allow) => {
            set({ busy: true, errorCode: null, retryAfterMs: null });
            try {
                const result = await saveGuestPlayback(allow);
                const status = get().status;
                set({
                    busy: false,
                    status: status ? { ...status, guestPlaybackAllowed: result.allowGuestPlayback } : status,
                });
                return true;
            } catch (error) {
                return fail(error);
            }
        },

        loadUsers: async () => {
            try {
                const result = await fetchUsers();
                return result.users ?? [];
            } catch (error) {
                fail(error);
                return [];
            }
        },

        adminCreateUser: async ({ username, password, displayName, role }) => {
            set({ busy: true, errorCode: null, retryAfterMs: null });
            try {
                await createUser({ username: username.trim(), password, displayName: displayName?.trim() || username.trim(), role });
                set({ busy: false });
                return true;
            } catch (error) {
                return fail(error);
            }
        },

        adminUpdateUser: async (userId, patch) => {
            set({ busy: true, errorCode: null, retryAfterMs: null });
            try {
                const result = await updateUser(userId, patch);
                set(state => ({
                    busy: false,
                    user: state.user && state.user.id === userId ? result.user : state.user,
                }));
                return true;
            } catch (error) {
                return fail(error);
            }
        },

        adminDeleteUser: async (userId) => {
            set({ busy: true, errorCode: null, retryAfterMs: null });
            try {
                await deleteUser(userId);
                set({ busy: false });
                return true;
            } catch (error) {
                return fail(error);
            }
        },
    };
});

/** 会话有效 / 访客模式都算「可以进主界面」。 */
export const selectCanEnterApp = (state: AuthStoreState): boolean => state.phase === 'disabled' || state.phase === 'ready';
