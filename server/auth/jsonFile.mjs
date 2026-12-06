// server/auth/jsonFile.mjs
// 账号数据的读写：不引入任何原生依赖（不用 better-sqlite3 / bcrypt 之类），
// 落盘就是 JSON 文件，写入走「临时文件 + fsync + rename」的原子替换。
//
// 为什么是原子写：飞牛 NAS 上断电或进程被 kill 的时刻不可控，直接 writeFile 有概率留下
// 半截 JSON，那等于把全部账号弄丢。rename 在同一文件系统内是原子的，读到的永远是完整的一版。

import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

const tempNameOf = (filePath) => `${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;

const stamp = () => {
    const now = new Date();
    const pad = (value) => String(value).padStart(2, '0');
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
};

/**
 * 读一个 JSON 对象文件。文件不存在就用 fallback。
 * 内容损坏时不静默吞掉：先改名备份成 *.corrupt-<时间戳>，再返回 fallback，
 * 这样运维还有机会手工抢救，而不是被下一次写入直接覆盖。
 */
export const readJsonFile = async (filePath, fallback) => {
    let raw;
    try {
        raw = await fsp.readFile(filePath, 'utf8');
    } catch (error) {
        if (error?.code === 'ENOENT') return fallback;
        throw error;
    }
    if (!raw.trim()) return fallback;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
        return parsed;
    } catch (error) {
        const backup = `${filePath}.corrupt-${stamp()}`;
        try {
            await fsp.rename(filePath, backup);
            console.error(`[auth] ${path.basename(filePath)} 解析失败，已备份到 ${path.basename(backup)}：${error.message}`);
        } catch (renameError) {
            console.error(`[auth] ${path.basename(filePath)} 解析失败且无法备份：${renameError.message}`);
        }
        return fallback;
    }
};

/** 原子写：同目录临时文件 → fsync → rename。文件权限 0600（只有本应用进程可读）。 */
export const writeJsonFileAtomic = async (filePath, value) => {
    const dir = path.dirname(filePath);
    await fsp.mkdir(dir, { recursive: true, mode: 0o750 });
    const tempPath = path.join(dir, tempNameOf(filePath));
    const body = `${JSON.stringify(value, null, 2)}\n`;
    let handle = null;
    try {
        handle = await fsp.open(tempPath, 'w', 0o600);
        await handle.writeFile(body, 'utf8');
        // fsync：rename 只保证目录项原子，内容落盘还得靠它，否则断电后可能是空文件
        await handle.sync();
        await handle.close();
        handle = null;
        await fsp.rename(tempPath, filePath);
    } catch (error) {
        if (handle) {
            try {
                await handle.close();
            } catch {
                // 关不上也无所谓，下面删临时文件
            }
        }
        try {
            await fsp.unlink(tempPath);
        } catch {
            // 临时文件可能压根没建起来
        }
        throw error;
    }
};
