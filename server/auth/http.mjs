// server/auth/http.mjs
// 鉴权层用到的一点点 HTTP 小工具：读 JSON body、取 token、回 JSON。
// 刻意不引入 express/koa —— FPK 包里带着 node_modules，越薄越不容易出依赖问题。

const MAX_BODY_BYTES = 32 * 1024;

/** 读请求体并解析 JSON。空 body 当 {}。超出大小 / 非法 JSON 抛带 code 的错误。 */
export const readJsonBody = (req) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
            reject(Object.assign(new Error('payload too large'), { code: 'payload-too-large' }));
            req.destroy();
            return;
        }
        chunks.push(chunk);
    });
    req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
            resolve({});
            return;
        }
        try {
            const parsed = JSON.parse(raw);
            resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
        } catch {
            reject(Object.assign(new Error('invalid json'), { code: 'invalid-json' }));
        }
    });
    req.on('error', (error) => reject(Object.assign(error, { code: error.code || 'body-error' })));
});

/** Authorization: Bearer <token>。手机/PC 端用这个，浏览器用 Cookie。 */
export const readBearerToken = (req) => {
    const header = req.headers.authorization;
    if (typeof header !== 'string') return '';
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    return match ? match[1].trim() : '';
};

export const clientIpOf = (req) => {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
    return req.socket?.remoteAddress || 'unknown';
};

export const sendJson = (res, status, payload) => {
    if (res.writableEnded) return;
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
};

/** 统一的失败应答形状：{ ok:false, error:{ code, message } }，前端按 code 翻 i18n。 */
export const sendError = (res, status, code, message = code) => {
    sendJson(res, status, { ok: false, error: { code, message } });
};

export const appendSetCookie = (res, cookie) => {
    const existing = res.getHeader('Set-Cookie');
    if (!existing) {
        res.setHeader('Set-Cookie', cookie);
        return;
    }
    const list = Array.isArray(existing) ? existing : [String(existing)];
    res.setHeader('Set-Cookie', [...list, cookie]);
};
