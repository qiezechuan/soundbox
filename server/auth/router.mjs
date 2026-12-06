// server/auth/router.mjs
// /nas/api/auth/* 这一组接口。
//
// 这里面除了 /auth/status 之外都要求已登录（或正处于初始化阶段），
// 具体放行规则在 nas-server 的鉴权闸门里，这里只负责按 pathname 分派。

import { readJsonBody, sendError, sendJson } from './http.mjs';
import { toPublicUser } from './service.mjs';

const STATUS_BY_CODE = {
    'unauthorized': 401,
    'forbidden': 403,
    'invalid-credentials': 401,
    'account-disabled': 403,
    'too-many-attempts': 429,
    'already-initialized': 409,
    'username-taken': 409,
    'last-admin': 409,
    'cannot-delete-self': 409,
    'not-found': 404,
    'gateway-unavailable': 503,
    'not-via-gateway': 403,
    'no-nas-identity': 401,
    'payload-too-large': 413,
    'invalid-json': 400,
};

const statusOf = (code) => STATUS_BY_CODE[code] ?? 400;

const fail = (res, result) => {
    const code = result?.error || 'request-failed';
    sendError(res, statusOf(code), code);
    return true;
};

/** 校验码来自 accounts/password 的错误码（username-too-short 之类），统一映射成 400。 */
const failValidation = (res, code) => {
    sendError(res, statusOf(code), code);
    return true;
};

const parsePatch = (body) => {
    const patch = {};
    if (typeof body.displayName === 'string') patch.displayName = body.displayName;
    if (body.role === 'admin' || body.role === 'user') patch.role = body.role;
    if (body.status === 'active' || body.status === 'disabled') patch.status = body.status;
    if (typeof body.password === 'string' && body.password) patch.password = body.password;
    return patch;
};

/**
 * 返回一个 handle 函数。resolveAuth 由调用方传进来（闸门已经算过一次身份，不重复解析）。
 */
export const createAuthRouter = ({ service, apiPrefix }) => {
    const base = `${apiPrefix}/auth`;

    return async ({ req, res, url, pathname, isGateway, auth }) => {
        if (pathname !== base && !pathname.startsWith(`${base}/`)) return false;
        const route = pathname.slice(base.length).replace(/\/+$/, '') || '/';
        const method = String(req.method || 'GET').toUpperCase();
        const user = auth?.user ?? null;

        // --- 状态：登录页/向导用它决定显示什么，永远可访问
        if (route === '/status' && method === 'GET') {
            sendJson(res, 200, await service.describe(req, { user, isGateway }));
            return true;
        }

        // --- 首次部署初始化
        if (route === '/setup' && method === 'POST') {
            if (user) return fail(res, { error: 'already-initialized' });
            let body;
            try {
                body = await readJsonBody(req);
            } catch (error) {
                return fail(res, { error: error.code || 'invalid-json' });
            }
            const result = await service.setup({
                username: body.username,
                password: body.password,
                displayName: body.displayName,
                allowGuestPlayback: body.allowGuestPlayback,
            });
            if (result.error) return fail(res, result);
            const token = await service.issueSession(req, res, result.user, { via: 'password' });
            sendJson(res, 200, { ok: true, user: toPublicUser(result.user), token });
            return true;
        }

        // --- 通道 2：账号密码登录（等于一次「换票」，这里允许匿名调用）
        if (route === '/login' && method === 'POST') {
            let body;
            try {
                body = await readJsonBody(req);
            } catch (error) {
                return fail(res, { error: error.code || 'invalid-json' });
            }
            const result = await service.login(req, {
                username: body.username,
                password: body.password,
                deviceId: body.deviceId,
            });
            if (result.error) {
                if (result.error === 'too-many-attempts') {
                    res.setHeader('Retry-After', String(Math.ceil((result.retryAfterMs ?? 0) / 1000)));
                }
                return fail(res, result);
            }
            const token = await service.issueSession(req, res, result.user, {
                via: 'password',
                deviceId: result.deviceId,
            });
            sendJson(res, 200, { ok: true, user: toPublicUser(result.user), token });
            return true;
        }

        // --- 通道 1：NAS 账号一键登录（只有网关 listener 上带 X-Trim-* 的请求能过）
        if (route === '/nas-login' && method === 'POST') {
            const result = await service.nasLogin(req, { isGateway });
            if (result.error) return fail(res, result);
            const token = await service.issueSession(req, res, result.user, { via: 'gateway' });
            sendJson(res, 200, {
                ok: true,
                user: toPublicUser(result.user),
                token,
                provisioned: Boolean(result.provisioned),
            });
            return true;
        }

        if (route === '/logout' && method === 'POST') {
            await service.logout(req, res);
            sendJson(res, 200, { ok: true });
            return true;
        }

        if (route === '/me' && method === 'GET') {
            if (!user) return fail(res, { error: 'unauthorized' });
            sendJson(res, 200, { ok: true, user: toPublicUser(user) });
            return true;
        }

        // --- 自助改密码
        if (route === '/password' && method === 'POST') {
            if (!user) return fail(res, { error: 'unauthorized' });
            let body;
            try {
                body = await readJsonBody(req);
            } catch (error) {
                return fail(res, { error: error.code || 'invalid-json' });
            }
            const result = await service.changePassword(user, {
                currentPassword: body.currentPassword,
                newPassword: body.newPassword,
            }, req, res);
            if (result.error) return failValidation(res, result.error);
            sendJson(res, 200, { ok: true, user: toPublicUser(result.user), token: result.token });
            return true;
        }

        // --- 管理员：用户管理
        if (route === '/users' && method === 'GET') {
            const result = await service.listUsers(user);
            if (result.error) return fail(res, result);
            sendJson(res, 200, { ok: true, users: result.users });
            return true;
        }

        if (route === '/users' && method === 'POST') {
            let body;
            try {
                body = await readJsonBody(req);
            } catch (error) {
                return fail(res, { error: error.code || 'invalid-json' });
            }
            const result = await service.adminCreateUser(user, {
                username: body.username,
                password: body.password,
                displayName: body.displayName,
                role: body.role,
            });
            if (result.error) return failValidation(res, result.error);
            sendJson(res, 200, { ok: true, user: toPublicUser(result.user) });
            return true;
        }

        const userMatch = /^\/users\/([^/]+)$/.exec(route);
        if (userMatch && (method === 'PATCH' || method === 'DELETE')) {
            const targetId = decodeURIComponent(userMatch[1]);
            if (method === 'PATCH') {
                let body;
                try {
                    body = await readJsonBody(req);
                } catch (error) {
                    return fail(res, { error: error.code || 'invalid-json' });
                }
                const result = await service.adminUpdateUser(user, targetId, parsePatch(body));
                if (result.error) return failValidation(res, result.error);
                sendJson(res, 200, { ok: true, user: toPublicUser(result.user) });
                return true;
            }
            const result = await service.adminDeleteUser(user, targetId);
            if (result.error) return fail(res, result);
            sendJson(res, 200, { ok: true, user: toPublicUser(result.user) });
            return true;
        }

        // --- 应用设置（目前只有「允许未登录访客仅播放」）
        if (route === '/settings' && (method === 'PUT' || method === 'POST')) {
            let body;
            try {
                body = await readJsonBody(req);
            } catch (error) {
                return fail(res, { error: error.code || 'invalid-json' });
            }
            if (typeof body.allowGuestPlayback !== 'boolean') {
                return failValidation(res, 'invalid-json');
            }
            const result = await service.setGuestPlayback(user, body.allowGuestPlayback);
            if (result.error) return fail(res, result);
            sendJson(res, 200, { ok: true, allowGuestPlayback: result.allowGuestPlayback });
            return true;
        }

        sendError(res, 404, 'not-found');
        return true;
    };
};
