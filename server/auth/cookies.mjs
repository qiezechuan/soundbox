// server/auth/cookies.mjs
// 会话 Cookie：HttpOnly（JS 读不到）+ SameSite=Lax（跨站请求不带，挡 CSRF）+ Path=/。
//
// 为什么必须靠 Cookie 也能鉴权：<audio src> / <img src> 是浏览器自己发的请求，
// 前端没法给它加 Authorization 头，所以音频流、封面只能靠 Cookie 带上会话。

export const SESSION_COOKIE_NAME = 'soundbox_session';

const stripQuotes = (value) => value.replace(/^"(.*)"$/, '$1').trim();

export const parseCookieHeader = (header) => {
    const out = {};
    if (typeof header !== 'string' || !header) return out;
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index < 1) continue;
        const name = part.slice(0, index).trim();
        if (!name) continue;
        out[name] = stripQuotes(part.slice(index + 1));
    }
    return out;
};

/** 签发时的 Set-Cookie。maxAgeSeconds 与后端会话有效期保持一致（30 天）。 */
export const serializeSessionCookie = (token, { maxAgeSeconds, secure = false }) => {
    const parts = [
        `${SESSION_COOKIE_NAME}=${token}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Lax',
        `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    ];
    // 只有在 HTTPS（或反向代理声明了 https）时才加 Secure，否则 http 直连会收不到 Cookie
    if (secure) parts.push('Secure');
    return parts.join('; ');
};

export const serializeClearedSessionCookie = ({ secure = false } = {}) => {
    const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (secure) parts.push('Secure');
    return parts.join('; ');
};

/** 请求是否走的是 https（含反向代理转发的情况），决定 Cookie 要不要带 Secure。 */
export const isSecureRequest = (req) => {
    const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (forwarded) return forwarded === 'https';
    return Boolean(req.socket?.encrypted);
};
