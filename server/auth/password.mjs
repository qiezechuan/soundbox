// server/auth/password.mjs
// 密码哈希：node:crypto 的 scrypt，加盐，不引入任何原生依赖（bcrypt/argon2 都要编译）。
//
// 存储格式：scrypt$N$r$p$<salt-base64>$<hash-base64>
// 把参数写在串里，将来调参不用迁移旧密码——每个账号按自己的参数校验。

import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);

const SCHEME = 'scrypt';
// 16384/8/1 在飞牛常见 ARM/x86 机器上约 60~120ms，一次登录的代价，够挡住离线爆破的性价比
const DEFAULT_N = 16384;
const DEFAULT_R = 8;
const DEFAULT_P = 1;
const KEY_BYTES = 64;
const SALT_BYTES = 16;
// scrypt 默认 maxmem 是 32MB，N=16384/r=8 恰好卡在边界上，这里放开
const MAX_MEM = 64 * 1024 * 1024;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/** 统一的密码强度判定：返回错误码（'too-short' / 'too-long' / 'invalid'），合格返回 null。 */
export const validatePassword = (plain) => {
    if (typeof plain !== 'string') return 'invalid';
    // NFKC 归一后再比长度，避免全角/组合字符被当成更短
    const value = plain.normalize('NFKC');
    if (value.length < PASSWORD_MIN_LENGTH) return 'too-short';
    if (value.length > PASSWORD_MAX_LENGTH) return 'too-long';
    return null;
};

export const hashPassword = async (plain) => {
    const salt = crypto.randomBytes(SALT_BYTES);
    const derived = await scryptAsync(plain.normalize('NFKC'), salt, KEY_BYTES, {
        N: DEFAULT_N,
        r: DEFAULT_R,
        p: DEFAULT_P,
        maxmem: MAX_MEM,
    });
    return [
        SCHEME,
        DEFAULT_N,
        DEFAULT_R,
        DEFAULT_P,
        salt.toString('base64'),
        Buffer.from(derived).toString('base64'),
    ].join('$');
};

/** 校验密码。任何结构异常都当作「不匹配」，不抛错（免得一条脏记录让登录接口 500）。 */
export const verifyPassword = async (plain, stored) => {
    if (typeof plain !== 'string' || typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== SCHEME) return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    if (!salt.length || !expected.length) return false;
    try {
        const derived = await scryptAsync(plain.normalize('NFKC'), salt, expected.length, {
            N: n,
            r,
            p,
            maxmem: MAX_MEM,
        });
        const actual = Buffer.from(derived);
        return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    } catch {
        return false;
    }
};

/** 账号没有密码时（例如纯 NAS 账号）也要走一次等价耗时的比较，避免用时间差探测账号来源。 */
export const burnPasswordCompare = async (plain) => {
    try {
        await scryptAsync(String(plain || '').normalize('NFKC'), crypto.randomBytes(SALT_BYTES), KEY_BYTES, {
            N: DEFAULT_N,
            r: DEFAULT_R,
            p: DEFAULT_P,
            maxmem: MAX_MEM,
        });
    } catch {
        // 只为耗时，失败无所谓
    }
};
