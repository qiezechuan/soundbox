// server/auth/sessions.mjs
// 自签发会话：随机 32 字节 token 交给客户端，服务端只存 SHA-256 哈希。
//
// 为什么只存哈希：sessions.json 一旦随备份/日志外泄，攻击者也拿不到可用的 token。
// 30 天有效期、绑定 deviceId（换设备/换端就是新会话，便于「退出所有设备」排查）。
// 落盘同样走原子写。

import crypto from 'node:crypto';
import path from 'node:path';
import { SESSIONS_FILE } from './paths.mjs';
import { readJsonFile, writeJsonFileAtomic } from './jsonFile.mjs';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOKEN_BYTES = 32;
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const FLUSH_DEBOUNCE_MS = 3000;

export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

const isoOf = (millis) => new Date(millis).toISOString();

export class SessionStore {
    constructor({ dataDir, ttlMs = SESSION_TTL_MS }) {
        this.dataDir = dataDir;
        this.file = path.join(dataDir, SESSIONS_FILE);
        this.ttlMs = ttlMs;
        this.records = [];
        this.loaded = false;
        this.writeChain = Promise.resolve();
        this.flushTimer = null;
        this.dirty = false;
    }

    async load() {
        if (this.loaded) return this.records;
        const raw = await readJsonFile(this.file, null);
        const now = Date.now();
        const list = Array.isArray(raw?.sessions) ? raw.sessions : [];
        this.records = list
            .filter(item => item && typeof item.token_hash === 'string' && typeof item.user_id === 'string')
            .filter(item => {
                const expires = Date.parse(item.expires_at || '');
                return Number.isFinite(expires) && expires > now;
            })
            .map(item => ({
                id: typeof item.id === 'string' ? item.id : `ses_${crypto.randomBytes(9).toString('hex')}`,
                token_hash: item.token_hash,
                user_id: item.user_id,
                device_id: typeof item.device_id === 'string' ? item.device_id : null,
                via: item.via === 'gateway' ? 'gateway' : 'password',
                created_at: item.created_at || isoOf(now),
                expires_at: item.expires_at,
                last_seen_at: item.last_seen_at || item.created_at || isoOf(now),
            }));
        this.loaded = true;
        return this.records;
    }

    flush() {
        if (!this.dirty) return this.writeChain;
        this.dirty = false;
        const snapshot = { version: 1, sessions: this.records };
        this.writeChain = this.writeChain
            .catch(() => {})
            .then(() => writeJsonFileAtomic(this.file, snapshot))
            .catch((error) => {
                console.error(`[auth] 会话写入失败：${error.message}`);
            });
        return this.writeChain;
    }

    /** 访问很频繁（每个 /nas/api 请求一次），last_seen_at 合并成最多 3 秒一次的落盘。 */
    scheduleFlush() {
        this.dirty = true;
        if (this.flushTimer) return;
        this.flushTimer = setTimeout(() => {
            this.flushTimer = null;
            void this.flush();
        }, FLUSH_DEBOUNCE_MS);
        // 别让这个定时器把进程钉住
        this.flushTimer.unref?.();
    }

    pruneExpired(now = Date.now()) {
        const alive = this.records.filter(record => Date.parse(record.expires_at) > now);
        if (alive.length === this.records.length) return 0;
        const removed = this.records.length - alive.length;
        this.records = alive;
        this.scheduleFlush();
        return removed;
    }

    /** 签发新会话，返回明文 token（只在这一刻出现，之后服务端只有哈希）。 */
    async issue({ userId, deviceId = null, via = 'password' }) {
        this.pruneExpired();
        const token = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
        const now = Date.now();
        const record = {
            id: `ses_${crypto.randomBytes(9).toString('hex')}`,
            token_hash: hashToken(token),
            user_id: userId,
            device_id: deviceId ? String(deviceId).slice(0, 128) : null,
            via: via === 'gateway' ? 'gateway' : 'password',
            created_at: isoOf(now),
            expires_at: isoOf(now + this.ttlMs),
            last_seen_at: isoOf(now),
        };
        this.records.push(record);
        // 签发是幂等动作：必须立刻落盘，否则进程重启后所有人被踢下线
        this.dirty = true;
        await this.flush();
        return { token, record, expiresAt: record.expires_at };
    }

    find(token) {
        if (!token) return null;
        const digest = hashToken(token);
        const now = Date.now();
        const record = this.records.find(item => item.token_hash === digest);
        if (!record) return null;
        if (Date.parse(record.expires_at) <= now) {
            this.records = this.records.filter(item => item !== record);
            this.scheduleFlush();
            return null;
        }
        if (now - Date.parse(record.last_seen_at) > TOUCH_INTERVAL_MS) {
            record.last_seen_at = isoOf(now);
            this.scheduleFlush();
        }
        return record;
    }

    async revoke(token) {
        if (!token) return false;
        const digest = hashToken(token);
        const next = this.records.filter(item => item.token_hash !== digest);
        if (next.length === this.records.length) return false;
        this.records = next;
        this.dirty = true;
        await this.flush();
        return true;
    }

    /** 改密码、停用账号、删账号时把该用户所有会话一起作废。 */
    async revokeForUser(userId) {
        const next = this.records.filter(item => item.user_id !== userId);
        if (next.length === this.records.length) return 0;
        const removed = this.records.length - next.length;
        this.records = next;
        this.dirty = true;
        await this.flush();
        return removed;
    }

    countForUser(userId) {
        return this.records.filter(item => item.user_id === userId).length;
    }
}
