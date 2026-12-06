// server/auth/paths.mjs
// 账号数据的落盘位置。
//
// 生产（FPK）由飞牛运行环境注入 TRIM_PKGVAR：那是应用的私有持久目录，卸载/升级都不会丢，
// 所以账号和会话都放在它下面的 data/ 里。本地直接 node server/nas-server.mjs 调试时没有这个
// 变量，回退到工作区的 data/ 目录。SOUNDBOX_DATA_DIR 可强制指定（测试与多实例用）。

import fsp from 'node:fs/promises';
import path from 'node:path';

/** 账号数据的目录。env 可注入，默认读 process.env。 */
export const resolveAuthDataDir = ({ projectRoot, env = process.env } = {}) => {
    const override = String(env.SOUNDBOX_DATA_DIR || '').trim();
    if (override) return path.resolve(override);
    const pkgVar = String(env.TRIM_PKGVAR || '').trim();
    if (pkgVar) return path.join(path.resolve(pkgVar), 'data');
    return path.resolve(projectRoot || process.cwd(), 'data');
};

export const ensureDir = async (dir) => {
    await fsp.mkdir(dir, { recursive: true, mode: 0o750 });
    return dir;
};

/** 账号文件与会话文件的名字。两个都在 resolveAuthDataDir() 里。 */
export const ACCOUNTS_FILE = 'accounts.json';
export const SESSIONS_FILE = 'sessions.json';
