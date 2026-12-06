// server/auth/accounts.mjs
// 账号表：一个 JSON 文件，进程内一份内存镜像，所有写操作同步改镜像再排队落盘。
//
// 字段（对齐验收要求，并为 PC 端 / 手机端接入别的身份源留扩展位）：
//   id / source / nas_uid / username / display_name / role / password_hash / status /
//   created_at / last_login_at
// source 目前是 'nas' | 'local'。将来要接微信、OAuth、子账号之类，往 source 加值、
// 把外部唯一标识塞进 identities[] 即可，不需要改表结构。

import crypto from 'node:crypto';
import path from 'node:path';
import { ACCOUNTS_FILE } from './paths.mjs';
import { readJsonFile, writeJsonFileAtomic } from './jsonFile.mjs';
import { hashPassword } from './password.mjs';

export const ACCOUNTS_VERSION = 1;
export const USERNAME_MIN_LENGTH = 2;
export const USERNAME_MAX_LENGTH = 32;

// 字母（含中日韩）、数字、下划线、点、短横、@。邮箱式与中文名都能用，空白与控制字符不行。
const USERNAME_PATTERN = /^[\p{L}\p{N}_.\-@]+$/u;

export const newUserId = () => `usr_${crypto.randomBytes(9).toString('hex')}`;
const isoNow = () => new Date().toISOString();
export const normalizeUsername = (value) => String(value ?? '').trim().normalize('NFKC');

/** 用户名规则：返回错误码（'too-short' / 'too-long' / 'invalid-chars' / 'invalid'），合格返回 null。 */
export const validateUsername = (value) => {
    const name = normalizeUsername(value);
    if (!name) return 'invalid';
    if (name.length < USERNAME_MIN_LENGTH) return 'too-short';
    if (name.length > USERNAME_MAX_LENGTH) return 'too-long';
    if (!USERNAME_PATTERN.test(name)) return 'invalid-chars';
    return null;
};

export const emptyAccountsState = () => ({
    version: ACCOUNTS_VERSION,
    settings: {
        // 「允许未登录访客仅播放」：默认关闭。开着时匿名请求只能读曲库、音频流、封面、歌词。
        allowGuestPlayback: false,
    },
    users: [],
});

/** 建一条账号记录。password_hash 为空表示这个账号不走密码登录（纯 NAS 账号）。 */
export const buildUserRecord = ({ source, username, displayName, role = 'user', nasUid = null, passwordHash = null }) => ({
    id: newUserId(),
    source,
    nas_uid: nasUid,
    username: normalizeUsername(username),
    display_name: String(displayName ?? '').trim() || normalizeUsername(username),
    role,
    password_hash: passwordHash,
    status: 'active',
    created_at: isoNow(),
    last_login_at: null,
    // 预留：将来接第三方身份源时，把 { provider, subject, ... } 追加在这里
    identities: [],
});

/** 把磁盘上的记录补全成当前版本的形状（旧文件可能缺字段）。 */
const normalizeRecord = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' && raw.id ? raw.id : newUserId();
    const source = raw.source === 'nas' ? 'nas' : 'local';
    return {
        id,
        source,
        nas_uid: raw.nas_uid ?? null,
        username: normalizeUsername(raw.username),
        display_name: String(raw.display_name ?? '').trim() || normalizeUsername(raw.username),
        role: raw.role === 'admin' ? 'admin' : 'user',
        password_hash: typeof raw.password_hash === 'string' && raw.password_hash ? raw.password_hash : null,
        status: raw.status === 'disabled' ? 'disabled' : 'active',
        created_at: typeof raw.created_at === 'string' ? raw.created_at : isoNow(),
        last_login_at: typeof raw.last_login_at === 'string' ? raw.last_login_at : null,
        identities: Array.isArray(raw.identities) ? raw.identities : [],
    };
};

export class AccountStore {
    constructor({ dataDir }) {
        this.dataDir = dataDir;
        this.file = path.join(dataDir, ACCOUNTS_FILE);
        this.state = emptyAccountsState();
        this.loaded = false;
        // 写盘串行化：并发请求各自改内存，落盘按顺序追加，不会互相覆盖
        this.writeChain = Promise.resolve();
    }

    async load() {
        if (this.loaded) return this.state;
        const raw = await readJsonFile(this.file, null);
        if (raw) {
            const users = Array.isArray(raw.users) ? raw.users.map(normalizeRecord).filter(Boolean) : [];
            this.state = {
                version: ACCOUNTS_VERSION,
                settings: {
                    allowGuestPlayback: Boolean(raw.settings?.allowGuestPlayback),
                },
                users,
            };
        }
        this.loaded = true;
        return this.state;
    }

    /** 排队落盘。返回的 promise 在本次写入真正 rename 完成后 resolve。 */
    persist() {
        const snapshot = this.state;
        this.writeChain = this.writeChain
            .catch(() => {})
            .then(() => writeJsonFileAtomic(this.file, snapshot))
            .catch((error) => {
                console.error(`[auth] 账号写入失败：${error.message}`);
            });
        return this.writeChain;
    }

    get users() {
        return this.state.users;
    }

    get settings() {
        return this.state.settings;
    }

    get allowGuestPlayback() {
        return Boolean(this.state.settings.allowGuestPlayback);
    }

    hasUsers() {
        return this.state.users.length > 0;
    }

    countAdmins() {
        return this.state.users.filter(user => user.role === 'admin' && user.status === 'active').length;
    }

    findById(id) {
        return this.state.users.find(user => user.id === id) ?? null;
    }

    /** 密码登录只在本应用的账号里找（NAS 账号的 username 可能和本地账号同名）。 */
    findLocalByUsername(username) {
        const name = normalizeUsername(username).toLowerCase();
        if (!name) return null;
        return this.state.users.find(user => (
            user.source === 'local' && user.username.toLowerCase() === name
        )) ?? null;
    }

    findByNasUid(nasUid) {
        const uid = String(nasUid ?? '').trim();
        if (!uid) return null;
        return this.state.users.find(user => user.source === 'nas' && String(user.nas_uid) === uid) ?? null;
    }

    /**
     * 网关用户映射：按 X-Trim-Userid 找账号，没有就建档。
     * 首个账号一定是管理员（首次部署的「免密直进」），之后 NAS 管理员标记为 1 的也升管理员。
     */
    upsertNasUser({ nasUid, username, isAdmin }) {
        const uid = String(nasUid ?? '').trim();
        if (!uid) return null;
        const existing = this.findByNasUid(uid);
        if (existing) {
            let dirty = false;
            // NAS 侧改名了：跟上；但本地管理员手工改过的显示名不覆盖
            if (username && existing.username !== normalizeUsername(username) && !existing.display_name_locked) {
                existing.username = normalizeUsername(username);
                existing.display_name = normalizeUsername(username);
                dirty = true;
            }
            if (isAdmin && existing.role !== 'admin') {
                existing.role = 'admin';
                dirty = true;
            }
            if (dirty) this.persist();
            return { user: existing, created: false };
        }

        const isFirstUser = !this.hasUsers();
        const record = buildUserRecord({
            source: 'nas',
            username: username || `nas-${uid}`,
            displayName: username || `nas-${uid}`,
            role: isFirstUser || isAdmin ? 'admin' : 'user',
            nasUid: uid,
        });
        this.state.users.push(record);
        this.persist();
        return { user: record, created: true };
    }

    /** 建一个本应用账号（密码登录用）。username 冲突返回 { error: 'username-taken' }。 */
    async createLocalUser({ username, password, role = 'user', displayName = '' }) {
        const nameError = validateUsername(username);
        if (nameError) return { error: nameError };
        if (this.findLocalByUsername(username)) return { error: 'username-taken' };
        const record = buildUserRecord({
            source: 'local',
            username,
            displayName: displayName || username,
            role,
            passwordHash: await hashPassword(password),
        });
        this.state.users.push(record);
        await this.persist();
        return { user: record };
    }

    /** 改账号字段。只允许白名单字段，避免被写入 password_hash 之外的脏数据。 */
    async updateUser(id, patch) {
        const user = this.findById(id);
        if (!user) return { error: 'not-found' };
        let dirty = false;
        if (typeof patch.displayName === 'string') {
            const next = patch.displayName.trim();
            if (next && next !== user.display_name) {
                user.display_name = next.slice(0, 64);
                // 被手工改过的显示名，网关同步时不再覆盖
                user.display_name_locked = true;
                dirty = true;
            }
        }
        if (patch.role === 'admin' || patch.role === 'user') {
            if (patch.role !== user.role) {
                // 最后一个管理员不能降级，否则没人能再进管理界面
                if (user.role === 'admin' && patch.role === 'user' && this.countAdmins() <= 1) {
                    return { error: 'last-admin' };
                }
                user.role = patch.role;
                dirty = true;
            }
        }
        if (patch.status === 'active' || patch.status === 'disabled') {
            if (patch.status !== user.status) {
                if (user.status === 'active' && patch.status === 'disabled' && user.role === 'admin' && this.countAdmins() <= 1) {
                    return { error: 'last-admin' };
                }
                user.status = patch.status;
                dirty = true;
            }
        }
        if (typeof patch.password === 'string' && patch.password) {
            user.password_hash = await hashPassword(patch.password);
            dirty = true;
        }
        if (dirty) await this.persist();
        return { user };
    }

    async removeUser(id) {
        const index = this.state.users.findIndex(user => user.id === id);
        if (index < 0) return { error: 'not-found' };
        const user = this.state.users[index];
        if (user.role === 'admin' && this.countAdmins() <= 1) return { error: 'last-admin' };
        this.state.users.splice(index, 1);
        await this.persist();
        return { user };
    }

    async markLogin(id) {
        const user = this.findById(id);
        if (!user) return;
        user.last_login_at = isoNow();
        // 登录是低频动作，直接落盘，不做合并
        await this.persist();
    }

    async setAllowGuestPlayback(allow) {
        this.state.settings.allowGuestPlayback = Boolean(allow);
        await this.persist();
        return this.state.settings.allowGuestPlayback;
    }
}
