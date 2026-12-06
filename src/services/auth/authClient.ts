// src/services/auth/authClient.ts
// 音舱账号体系的前端 HTTP 客户端（对应 server/auth/router.mjs 的 /nas/api/auth/*）。
//
// 三条约定：
//   1. 一律 credentials: 'include' —— 会话是 HttpOnly Cookie，<audio> / <img> 直连的资源只能靠它。
//   2. 每个设备一个稳定 deviceId（localStorage），会话绑定它，浏览器与 PC / 手机端各自独立。
//   3. 失败应答统一是 { ok:false, error:{ code, message } }，界面按 code 翻 i18n。

const DEVICE_ID_STORAGE_KEY = 'soundbox_device_id';
const AUTH_API_SUFFIX = '/auth';

/** 会话失效（401）时在 window 上广播，界面据此退回登录页。 */
export const AUTH_REQUIRED_EVENT = 'soundbox-auth-required';

export type AuthSource = 'nas' | 'local';
export type AuthRole = 'admin' | 'user';
export type AuthUserStatus = 'active' | 'disabled';

/** 后端 toPublicUser 的镜像；password_hash 永不出现在这里。 */
export interface AuthUser {
    id: string;
    source: AuthSource;
    nasUid: string | null;
    username: string;
    displayName: string;
    role: AuthRole;
    status: AuthUserStatus;
    createdAt: string;
    lastLoginAt: string | null;
    hasPassword: boolean;
}

/** GET /auth/status：登录页与初始化向导靠它决定显示哪个界面。 */
export interface AuthStatus {
    ok: boolean;
    initialized: boolean;
    user: AuthUser | null;
    guestPlaybackAllowed: boolean;
    /** NAS 账号通道是否可用（后端是否监听了网关 socket）。 */
    gatewayAvailable: boolean;
    /** 本次请求是否来自飞牛统一网关。 */
    viaGateway: boolean;
    gatewayIdentity: { present: boolean; username: string | null };
    userCount: number;
}

/** 后端错误码；界面翻成各自语言的文案。 */
export type AuthErrorCode =
    | 'unauthorized'
    | 'forbidden'
    | 'invalid-credentials'
    | 'account-disabled'
    | 'too-many-attempts'
    | 'already-initialized'
    | 'username-taken'
    | 'too-many-users'
    | 'last-admin'
    | 'cannot-delete-self'
    | 'not-found'
    | 'gateway-unavailable'
    | 'not-via-gateway'
    | 'no-nas-identity'
    | 'payload-too-large'
    | 'invalid-json'
    | 'wrong-password'
    | 'password-too-short'
    | 'password-too-long'
    | 'password-mismatch'
    | 'username-too-short'
    | 'username-too-long'
    | 'username-invalid'
    | 'network'
    | 'unknown';

export class AuthError extends Error {
    readonly code: AuthErrorCode;
    readonly status: number;

    constructor(code: AuthErrorCode, status = 0, message: string = code) {
        super(message);
        this.name = 'AuthError';
        this.code = code;
        this.status = status;
    }
}

/** 后端注入的 apiBase 带网关前缀（/app/soundbox/nas/api），否则退回构建期 base。 */
const resolveAuthBase = (): string => {
    if (typeof window !== 'undefined') {
        const injected = window.__NAS_MUSIC__?.apiBase;
        if (typeof injected === 'string' && injected) return injected.replace(/\/+$/, '');
    }
    const base = import.meta.env.BASE_URL || '/';
    return `${base.replace(/\/+$/, '')}/nas/api`;
};

/** 账号体系只在音舱后端（注入 window.__NAS_MUSIC__）下启用。 */
export const isAccountAuthEnabled = (): boolean => (
    typeof window !== 'undefined' && Boolean(window.__NAS_MUSIC__)
);

const readStoredDeviceId = (): string | null => {
    try {
        return window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    } catch {
        return null;
    }
};

const randomDeviceId = (): string => {
    const cryptoApi = typeof window !== 'undefined' ? window.crypto : undefined;
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return `dev_${cryptoApi.randomUUID()}`;
    const bytes = new Uint8Array(16);
    if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') cryptoApi.getRandomValues(bytes);
    else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
    let hex = '';
    for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
    return `dev_${hex}`;
};

/** 这台设备的稳定标识：会话绑定它，改密码后其它设备会被踢下线。 */
export const getDeviceId = (): string => {
    const stored = readStoredDeviceId();
    if (stored) return stored;
    const created = randomDeviceId();
    try {
        window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    } catch {
        // 隐私模式下写不进去，本次会话内仍可用（后端只是拿它做绑定）
    }
    return created;
};

const isAuthErrorCode = (value: unknown): value is AuthErrorCode => typeof value === 'string' && value.length > 0;

interface RequestOptions {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    /** 会话失效时是否广播 AUTH_REQUIRED_EVENT（status 探针不广播）。 */
    announceUnauthorized?: boolean;
}

const request = async <T>(path: string, options: RequestOptions = {}): Promise<T> => {
    const { method = 'GET', body, announceUnauthorized = true } = options;
    const headers: Record<string, string> = { 'X-Soundbox-Device': getDeviceId() };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    let response: Response;
    try {
        response = await fetch(`${resolveAuthBase()}${AUTH_API_SUFFIX}${path}`, {
            method,
            credentials: 'include',
            cache: 'no-store',
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new AuthError('network', 0);
    }

    let payload: unknown = null;
    try {
        payload = await response.json();
    } catch {
        payload = null;
    }

    if (!response.ok) {
        const errorNode = (payload as { error?: { code?: string; message?: string } } | null)?.error;
        const rawCode = errorNode?.code;
        const code: AuthErrorCode = isAuthErrorCode(rawCode) ? rawCode : 'unknown';
        if (response.status === 401 && announceUnauthorized) {
            window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT));
        }
        throw new AuthError(code, response.status, errorNode?.message || code);
    }

    return payload as T;
};

export const fetchAuthStatus = (): Promise<AuthStatus> => (
    request<AuthStatus>('/status', { announceUnauthorized: false })
);

export const loginWithPassword = (input: { username: string; password: string }): Promise<{ ok: boolean; user: AuthUser }> => (
    request('/login', { method: 'POST', body: { ...input, deviceId: getDeviceId() } })
);

/** NAS 账号一键登录：只有经飞牛统一网关进来的请求能成功，直连端口会拿到 not-via-gateway。 */
export const loginWithNasAccount = (): Promise<{ ok: boolean; user: AuthUser; provisioned: boolean }> => (
    request('/nas-login', { method: 'POST', body: {} })
);

export const setupAccount = (input: {
    username: string;
    password: string;
    displayName?: string;
    allowGuestPlayback?: boolean;
}): Promise<{ ok: boolean; user: AuthUser }> => (
    request('/setup', { method: 'POST', body: input })
);

export const logoutSession = (): Promise<{ ok: boolean }> => (
    request('/logout', { method: 'POST', body: {} })
);

export const fetchCurrentUser = (): Promise<{ ok: boolean; user: AuthUser }> => (
    request('/me')
);

export const changeOwnPassword = (input: { currentPassword: string; newPassword: string }): Promise<{ ok: boolean; user: AuthUser }> => (
    request('/password', { method: 'POST', body: input })
);

export const fetchUsers = (): Promise<{ ok: boolean; users: AuthUser[] }> => (
    request('/users')
);

export const createUser = (input: {
    username: string;
    password: string;
    displayName?: string;
    role?: AuthRole;
}): Promise<{ ok: boolean; user: AuthUser }> => (
    request('/users', { method: 'POST', body: input })
);

export const updateUser = (
    userId: string,
    patch: { displayName?: string; role?: AuthRole; status?: AuthUserStatus; password?: string },
): Promise<{ ok: boolean; user: AuthUser }> => (
    request(`/users/${encodeURIComponent(userId)}`, { method: 'PATCH', body: patch })
);

export const deleteUser = (userId: string): Promise<{ ok: boolean; user: AuthUser }> => (
    request(`/users/${encodeURIComponent(userId)}`, { method: 'DELETE' })
);

export const saveGuestPlayback = (allowGuestPlayback: boolean): Promise<{ ok: boolean; allowGuestPlayback: boolean }> => (
    request('/settings', { method: 'PUT', body: { allowGuestPlayback } })
);
