// server/auth/service.mjs
// 账号体系的门面：把账号表、会话表、密码哈希、网关身份拼成「一次请求是谁」。
//
// 两条登录通道：
//   1. NAS 账号：请求经飞牛统一网关（app.sock）进来时带 X-Trim-* 头，首次自动建档并免密直进；
//      首个经网关访问的用户成为管理员。
//   2. 应用内账号：用户名 + 密码，给没有 NAS 账号的家人、端口直连、将来的 PC/手机端用。
//
// 出口只有一个：自签发会话（token 存哈希、30 天、绑 deviceId），下发给 HttpOnly Cookie，
// 同时接受 Authorization: Bearer。

import { AccountStore, validateUsername } from './accounts.mjs';
import { SessionStore, SESSION_TTL_MS } from './sessions.mjs';
import { burnPasswordCompare, validatePassword, verifyPassword } from './password.mjs';
import { readGatewayIdentity } from './gateway.mjs';
import { appendSetCookie, clientIpOf, readBearerToken } from './http.mjs';
import { SESSION_COOKIE_NAME, isSecureRequest, parseCookieHeader, serializeClearedSessionCookie, serializeSessionCookie } from './cookies.mjs';

// 登录失败节奏限制：同一「IP + 用户名」10 分钟内 8 次失败，就锁 5 分钟
const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const FAILURE_LIMIT = 8;
const FAILURE_LOCK_MS = 5 * 60 * 1000;

const MAX_DEVICE_ID_LENGTH = 128;

/** 对外暴露的账号形状（永不含 password_hash）。 */
export const toPublicUser = (user) => {
    if (!user) return null;
    return {
        id: user.id,
        source: user.source,
        nasUid: user.nas_uid ?? null,
        username: user.username,
        displayName: user.display_name,
        role: user.role,
        status: user.status,
        createdAt: user.created_at,
        lastLoginAt: user.last_login_at ?? null,
        hasPassword: Boolean(user.password_hash),
    };
};

const deviceIdOf = (req, override) => {
    const raw = typeof override === 'string' && override.trim()
        ? override
        : String(req.headers['x-soundbox-device'] || '');
    const value = raw.trim();
    return value ? value.slice(0, MAX_DEVICE_ID_LENGTH) : null;
};

const isAdmin = (user) => user?.role === 'admin' && user?.status === 'active';

export class AuthService {
    constructor({ dataDir, gatewayEnabled = false, sessionTtlMs = SESSION_TTL_MS }) {
        this.dataDir = dataDir;
        // gatewayEnabled：本进程是否真的挂了 app.sock 监听。没挂时前端不该显示「NAS 账号一键登录」。
        this.gatewayEnabled = Boolean(gatewayEnabled);
        this.accounts = new AccountStore({ dataDir });
        this.sessions = new SessionStore({ dataDir, ttlMs: sessionTtlMs });
        this.failures = new Map();
        this.initialized = null;
    }

    async init() {
        if (!this.initialized) {
            this.initialized = (async () => {
                await this.accounts.load();
                await this.sessions.load();
            })();
        }
        return this.initialized;
    }

    // ---------------------------------------------------------------------
    // 会话
    // ---------------------------------------------------------------------

    /** Bearer 优先（PC/手机端），其次 Cookie（浏览器、<audio>/<img> 直连）。 */
    tokenOf(req) {
        const bearer = readBearerToken(req);
        if (bearer) return bearer;
        const cookies = parseCookieHeader(req.headers.cookie);
        return cookies[SESSION_COOKIE_NAME] || '';
    }

    /** 内部签发：写 Cookie + 记 last_login_at，返回明文 token（Bearer 客户端要用）。 */
    async issueSession(req, res, user, { deviceId, via }) {
        const { token } = await this.sessions.issue({ userId: user.id, deviceId: deviceIdOf(req, deviceId), via });
        appendSetCookie(res, serializeSessionCookie(token, {
            maxAgeSeconds: Math.floor(this.sessions.ttlMs / 1000),
            secure: isSecureRequest(req),
        }));
        await this.accounts.markLogin(user.id);
        return token;
    }

    /**
     * 判定这次请求是谁。返回 { user, session, guest }。
     * 网关内且没有会话时，带着 X-Trim-* 的请求会免密建会话（首次即建账号）。
     */
    async authenticate(req, res, { isGateway = false } = {}) {
        await this.init();
        const token = this.tokenOf(req);

        if (token) {
            const session = this.sessions.find(token);
            if (session) {
                const user = this.accounts.findById(session.user_id);
                if (user && user.status === 'active') {
                    return { user, session, guest: false, viaGateway: isGateway };
                }
                // 账号被删/停用：会话立刻作废
                await this.sessions.revoke(token);
            }
        }

        if (isGateway && this.gatewayEnabled) {
            const identity = readGatewayIdentity(req.headers);
            if (identity.present) {
                const result = this.accounts.upsertNasUser(identity);
                const user = result?.user ?? null;
                if (user && user.status === 'active') {
                    const freshToken = await this.issueSession(req, res, user, { via: 'gateway' });
                    return {
                        user,
                        session: this.sessions.find(freshToken),
                        guest: false,
                        viaGateway: true,
                        // 首次建档时前端可以提示一句「已用 NAS 账号自动登录」
                        provisioned: Boolean(result.created),
                    };
                }
            }
        }

        // 没有任何账号时不允许访客：必须先走初始化向导
        const guest = this.accounts.hasUsers() ? this.accounts.allowGuestPlayback : false;
        return { user: null, session: null, guest, viaGateway: isGateway };
    }

    async logout(req, res) {
        await this.init();
        const token = this.tokenOf(req);
        if (token) await this.sessions.revoke(token);
        appendSetCookie(res, serializeClearedSessionCookie({ secure: isSecureRequest(req) }));
        return { ok: true };
    }

    // ---------------------------------------------------------------------
    // 登录节奏限制
    // ---------------------------------------------------------------------

    failureKey(req, username) {
        return `${clientIpOf(req)}|${String(username ?? '').trim().toLowerCase()}`;
    }

    lockedFor(key) {
        const entry = this.failures.get(key);
        if (!entry) return 0;
        const now = Date.now();
        if (entry.lockedUntil > now) return entry.lockedUntil - now;
        if (now - entry.firstAt > FAILURE_WINDOW_MS) {
            this.failures.delete(key);
            return 0;
        }
        return 0;
    }

    recordFailure(key) {
        const now = Date.now();
        const entry = this.failures.get(key);
        if (!entry || now - entry.firstAt > FAILURE_WINDOW_MS) {
            this.failures.set(key, { count: 1, firstAt: now, lockedUntil: 0 });
            return;
        }
        entry.count += 1;
        if (entry.count >= FAILURE_LIMIT) {
            entry.lockedUntil = now + FAILURE_LOCK_MS;
            entry.count = 0;
            entry.firstAt = now;
        }
    }

    // ---------------------------------------------------------------------
    // 初始化（首次部署向导）
    // ---------------------------------------------------------------------

    async setup({ username, password, displayName, allowGuestPlayback }) {
        await this.init();
        if (this.accounts.hasUsers()) return { error: 'already-initialized' };
        const nameError = validateUsername(username);
        if (nameError) return { error: `username-${nameError}` };
        const passwordError = validatePassword(password);
        if (passwordError) return { error: `password-${passwordError}` };
        const result = await this.accounts.createLocalUser({
            username,
            password,
            role: 'admin',
            displayName,
        });
        if (result.error) return result;
        await this.accounts.setAllowGuestPlayback(Boolean(allowGuestPlayback));
        return { user: result.user };
    }

    // ---------------------------------------------------------------------
    // 通道 2：应用内账号密码
    // ---------------------------------------------------------------------

    async login(req, { username, password, deviceId }) {
        await this.init();
        const key = this.failureKey(req, username);
        const lockedMs = this.lockedFor(key);
        if (lockedMs > 0) return { error: 'too-many-attempts', retryAfterMs: lockedMs };

        const user = this.accounts.findLocalByUsername(username);
        if (!user || !user.password_hash) {
            // 账号不存在时也走一次等价耗时的哈希，避免用响应时间探测账号是否存在
            await burnPasswordCompare(password);
            this.recordFailure(key);
            return { error: 'invalid-credentials' };
        }
        if (user.status !== 'active') return { error: 'account-disabled' };

        const ok = await verifyPassword(password, user.password_hash);
        if (!ok) {
            this.recordFailure(key);
            return { error: 'invalid-credentials' };
        }
        this.failures.delete(key);
        return { user, deviceId };
    }

    // ---------------------------------------------------------------------
    // 通道 1：NAS 账号一键登录（只在网关 listener 上有效）
    // ---------------------------------------------------------------------

    async nasLogin(req, { isGateway }) {
        await this.init();
        if (!this.gatewayEnabled) return { error: 'gateway-unavailable' };
        if (!isGateway) return { error: 'not-via-gateway' };
        const identity = readGatewayIdentity(req.headers);
        if (!identity.present) return { error: 'no-nas-identity' };
        const result = this.accounts.upsertNasUser(identity);
        if (!result?.user) return { error: 'no-nas-identity' };
        if (result.user.status !== 'active') return { error: 'account-disabled' };
        return { user: result.user, provisioned: Boolean(result.created) };
    }

    // ---------------------------------------------------------------------
    // 账号自助
    // ---------------------------------------------------------------------

    async changePassword(user, { currentPassword, newPassword }, req, res) {
        await this.init();
        if (!user) return { error: 'unauthorized' };
        const record = this.accounts.findById(user.id);
        if (!record) return { error: 'unauthorized' };
        if (record.password_hash) {
            const ok = await verifyPassword(currentPassword, record.password_hash);
            if (!ok) return { error: 'wrong-password' };
        }
        const passwordError = validatePassword(newPassword);
        if (passwordError) return { error: `password-${passwordError}` };

        const updated = await this.accounts.updateUser(record.id, { password: newPassword });
        if (updated.error) return updated;
        // 改完密码，其它设备上的会话一律作废，再给当前设备换一张新票
        await this.sessions.revokeForUser(record.id);
        const token = await this.issueSession(req, res, record, { via: 'password' });
        return { user: record, token };
    }

    // ---------------------------------------------------------------------
    // 管理员：用户管理
    // ---------------------------------------------------------------------

    async listUsers(actor) {
        await this.init();
        if (!isAdmin(actor)) return { error: 'forbidden' };
        return {
            users: this.accounts.users
                .slice()
                .sort((a, b) => a.created_at.localeCompare(b.created_at))
                .map(toPublicUser),
        };
    }

    async adminCreateUser(actor, { username, password, displayName, role }) {
        await this.init();
        if (!isAdmin(actor)) return { error: 'forbidden' };
        const passwordError = validatePassword(password);
        if (passwordError) return { error: `password-${passwordError}` };
        const result = await this.accounts.createLocalUser({
            username,
            password,
            role: role === 'admin' ? 'admin' : 'user',
            displayName,
        });
        if (result.error) return result;
        return { user: result.user };
    }

    async adminUpdateUser(actor, id, patch) {
        await this.init();
        if (!isAdmin(actor)) return { error: 'forbidden' };
        if (typeof patch.password === 'string' && patch.password) {
            const passwordError = validatePassword(patch.password);
            if (passwordError) return { error: `password-${passwordError}` };
        }
        const result = await this.accounts.updateUser(id, patch);
        if (result.error) return result;
        // 停用或重置密码后，把这个人的会话全部踢掉
        if (patch.status === 'disabled' || patch.password) {
            await this.sessions.revokeForUser(id);
        }
        return { user: result.user };
    }

    async adminDeleteUser(actor, id) {
        await this.init();
        if (!isAdmin(actor)) return { error: 'forbidden' };
        if (actor.id === id) return { error: 'cannot-delete-self' };
        const result = await this.accounts.removeUser(id);
        if (result.error) return result;
        await this.sessions.revokeForUser(id);
        return { user: result.user };
    }

    async setGuestPlayback(actor, allow) {
        await this.init();
        if (!isAdmin(actor)) return { error: 'forbidden' };
        const value = await this.accounts.setAllowGuestPlayback(Boolean(allow));
        return { allowGuestPlayback: value };
    }

    // ---------------------------------------------------------------------
    // 状态
    // ---------------------------------------------------------------------

    async describe(req, { user, isGateway = false } = {}) {
        await this.init();
        const identity = isGateway ? readGatewayIdentity(req.headers) : { present: false };
        return {
            ok: true,
            initialized: this.accounts.hasUsers(),
            user: toPublicUser(user),
            guestPlaybackAllowed: this.accounts.allowGuestPlayback,
            // 前端据此决定「NAS 账号一键登录」这个 Tab 是否可用
            gatewayAvailable: this.gatewayEnabled,
            viaGateway: Boolean(isGateway),
            gatewayIdentity: { present: Boolean(identity.present), username: identity.username || null },
            userCount: this.accounts.users.length,
        };
    }
}
