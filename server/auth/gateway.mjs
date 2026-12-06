// server/auth/gateway.mjs
// 飞牛统一网关（Unix Socket app.sock）带来的身份头。
//
// 只有从 app.sock 进来的请求才允许读这三个头：8099 端口直连时任何人都能自己伪造
// X-Trim-Userid，所以端口 listener 一律不调用本函数（见 nas-server 的 isGateway 标记）。

const HEADER_UID = 'x-trim-userid';
const HEADER_USERNAME = 'x-trim-username';
const HEADER_ISADMIN = 'x-trim-isadmin';

const pickHeader = (headers, name) => {
    if (!headers) return '';
    const raw = headers[name] ?? headers[name.toUpperCase()];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return typeof value === 'string' ? value.trim() : '';
};

/**
 * 解析网关身份。present=false 表示这次请求没带网关身份头（未登录或不是经网关来的）。
 * 名字缺省时用 uid 兜底，显示名在账号层再补。
 */
export const readGatewayIdentity = (headers) => {
    const nasUid = pickHeader(headers, HEADER_UID).slice(0, 128);
    const username = pickHeader(headers, HEADER_USERNAME).slice(0, 64);
    const isAdminRaw = pickHeader(headers, HEADER_ISADMIN).toLowerCase();
    return {
        present: Boolean(nasUid),
        nasUid,
        username,
        // 飞牛给的是 1/0，个别版本给 true/false
        isAdmin: isAdminRaw === '1' || isAdminRaw === 'true' || isAdminRaw === 'yes',
    };
};
