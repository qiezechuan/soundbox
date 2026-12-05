// ci/checkOffline.ts
// 零在线音源门禁：soundbox 是纯本地曲库播放器，源码与打包产物里都不该再出现任何在线音乐平台的主机名。
//   node ci/checkOffline.ts                扫 src/、electron/、shared/、api/
//   node ci/checkOffline.ts --dist dist    扫 vite build 的产物
// 命中输出 文件:行 与原因，退出码 1；命中被 allowlist 放行时只提示。
// 放行规则写在 ci/offlineAllowlist.json：每条必须给文件、命中的原文和理由——没有理由的白名单就是下一次回潮的入口。
// 目前只查主机名，不查 CSP：项目还没有 CSP meta/头，等补上 connect-src 'self' 后再把断言加在这里。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 用 import.meta.url 而不是 import.meta.dirname：这份文件也会被 vitest 打包执行，那里只保证有 url。
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ALLOWLIST_FILE = 'ci/offlineAllowlist.json';
const ALLOWLIST_PATH = path.join(repoRoot, ALLOWLIST_FILE);
// api/、api-ts/、server/、worker/ 是网页版的部署入口（Vercel 函数、本地静态服务器、Cloudflare
// Worker）。它们原先装着 QQ/酷狗的歌词中转与后端转发，随在线音源子系统一起剥完了，现在一并纳入扫描，
// 免得哪天有人往部署入口里偷偷加回一个在线主机名。
const SOURCE_DIRS = ['src', 'electron', 'shared', 'api', 'api-ts', 'server', 'worker'];

// 只扫文本：在线音源的主机名不可能只存在于二进制里，读图片/字体一没意义二会误命中随机字节。
const BINARY_EXTENSIONS = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp', '.svg',
    '.woff', '.woff2', '.ttf', '.otf', '.eot',
    '.mp3', '.mp4', '.wav', '.ogg', '.flac', '.webm', '.m4a',
    '.zip', '.gz', '.tar', '.br', '.pdf', '.bin', '.node', '.dll', '.exe', '.so', '.dylib',
    '.db', '.sqlite', '.wasm',
]);

/** 一条禁用的主机名规则。suffix 匹配 host 本身及其所有子域。 */
export interface ForbiddenHost {
    /** 原始写法，出现在报告里。 */
    host: string;
    /** 为什么不能在 soundbox 里出现。 */
    reason: string;
}

export const FORBIDDEN_HOSTS: ForbiddenHost[] = [
    { host: '163.com', reason: '网易云音乐' },
    { host: '126.net', reason: '网易云音乐（封面/音频 CDN）' },
    { host: '163yun.com', reason: '网易云音乐（对象存储）' },
    { host: 'netease.com', reason: '网易云音乐' },
    { host: 'kugou.com', reason: '酷狗音乐' },
    { host: 'kuwo.cn', reason: '酷我音乐' },
    { host: 'migu.cn', reason: '咪咕音乐' },
    { host: 'qq.com', reason: 'QQ 音乐（含 y.qq.com / c6.y.qq.com 等）' },
    { host: 'tencentmusic.com', reason: '腾讯音乐' },
    { host: 'qishui.com', reason: '汽水音乐' },
    { host: 'qishui.cn', reason: '汽水音乐' },
    { host: 'bodian.com', reason: '波点音乐' },
    { host: 'bodianmusic.com', reason: '波点音乐' },
    { host: 'spotify.com', reason: 'Spotify' },
    { host: 'scdn.co', reason: 'Spotify（图片 CDN）' },
    { host: 'ytmusic.com', reason: 'YouTube Music' },
    { host: 'music.youtube.com', reason: 'YouTube Music' },
    { host: 'ytimg.com', reason: 'YouTube Music（图片 CDN）' },
    { host: 'googlevideo.com', reason: 'YouTube Music（音频 CDN）' },
    { host: 'music.apple.com', reason: 'Apple Music' },
    { host: 'itunes.apple.com', reason: 'Apple Music' },
];

/** 主机名在文本里的边界：前后都不能是主机名字符，避免 github.com.cn 命中 qq.com 之类。 */
const hostPatternOf = (host: string): RegExp =>
    new RegExp('(?<![a-z0-9-])(?:[a-z0-9-]+\\.)*' + host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9-])', 'gi');

/** 命中要放行时比对用的原文：命中的主机名本身，不是整行。 */
export interface OfflineFinding {
    /** 仓库相对路径（源码）或 --dist 目录下的相对路径（产物）。 */
    file: string;
    line: number;
    reason: string;
    hit: string;
}

export interface OfflineAllowEntry {
    /** 仓库相对路径；以 * 结尾表示这个目录下的任何文件（产物文件名带内容哈希）。 */
    file: string;
    /** 命中的原文，精确匹配，不是正则。 */
    match: string;
    /** 为什么这里出现是合规的。缺了就是错。 */
    reason: string;
}

const isBinary = (file: string): boolean => BINARY_EXTENSIONS.has(path.extname(file).toLowerCase());

const toPosix = (value: string): string => value.split(path.sep).join('/');

/** 递归列出目录下的文本文件；不跟随符号链接，避免 dist 里的软链把扫描带出仓库。 */
export function listTextFiles(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    const out: string[] = [];
    const walk = (current: string): void => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && !isBinary(full)) out.push(full);
        }
    };
    walk(dir);
    return out;
}

/**
 * 读放行名单。缺字段或不是数组直接抛：宁可门禁红，也不要静默放行。
 */
export function loadAllowlist(file: string = ALLOWLIST_PATH): OfflineAllowEntry[] {
    if (!fs.existsSync(file)) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        throw new Error(ALLOWLIST_FILE + ' 不是合法 JSON：' + String(error));
    }
    const allow = (parsed as { allow?: unknown }).allow;
    if (allow === undefined) return [];
    if (!Array.isArray(allow)) throw new Error(ALLOWLIST_FILE + ' 的 allow 必须是数组');
    return allow.map((entry, index) => {
        const record = entry as Partial<OfflineAllowEntry> | null;
        if (!record || typeof record.file !== 'string' || typeof record.match !== 'string' || typeof record.reason !== 'string' || !record.reason.trim()) {
            throw new Error(`${ALLOWLIST_FILE} 第 ${index + 1} 条必须同时给出 file、match、reason`);
        }
        return { file: record.file, match: record.match, reason: record.reason };
    });
}

const allowlistCovers = (entry: OfflineAllowEntry, file: string, hit: string): boolean => {
    if (entry.match.toLowerCase() !== hit.toLowerCase()) return false;
    return entry.file.endsWith('*') ? file.startsWith(entry.file.slice(0, -1)) : entry.file === file;
};

/** 单文件扫描。返回的 file 用 / 分隔的相对路径。 */
export function scanFile(absFile: string, relFile: string): OfflineFinding[] {
    const findings: OfflineFinding[] = [];
    const text = fs.readFileSync(absFile, 'utf8');
    // 行号按 \n 统计：产物里的压缩代码只有一行，报第一行即可。
    const lineOf = (index: number): number => text.slice(0, index).split('\n').length;
    for (const rule of FORBIDDEN_HOSTS) {
        const pattern = hostPatternOf(rule.host);
        pattern.lastIndex = 0;
        for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
            findings.push({ file: relFile, line: lineOf(match.index), reason: rule.reason, hit: match[0] });
            // 空匹配防死循环；主机名正则不会空匹配，这里只做保险。
            if (match[0] === '') pattern.lastIndex += 1;
        }
    }
    return findings;
}

export interface ScanResult {
    findings: OfflineFinding[];
    allowed: Array<OfflineFinding & { allowReason: string }>;
}

/** 扫一组目录，按放行名单分流。 */
export function scanDirs(dirs: string[], root: string = repoRoot, allowlist: OfflineAllowEntry[] = loadAllowlist()): ScanResult {
    const findings: OfflineFinding[] = [];
    const allowed: Array<OfflineFinding & { allowReason: string }> = [];
    for (const dir of dirs) {
        const absolute = path.resolve(root, dir);
        for (const file of listTextFiles(absolute)) {
            const relFile = toPosix(path.relative(root, file));
            for (const finding of scanFile(file, relFile)) {
                const cover = allowlist.find(entry => allowlistCovers(entry, finding.file, finding.hit));
                if (cover) allowed.push({ ...finding, allowReason: cover.reason });
                else findings.push(finding);
            }
        }
    }
    return { findings, allowed };
}

const parseDistArg = (argv: string[]): string | null => {
    const index = argv.indexOf('--dist');
    if (index === -1) return null;
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error('--dist 后面要跟产物目录');
    return value;
};

export const formatFinding = (finding: OfflineFinding): string =>
    `${finding.file}:${finding.line}  ${finding.reason}  ${finding.hit}`;

function main(): void {
    const dist = parseDistArg(process.argv.slice(2));
    const dirs = dist ? [dist] : SOURCE_DIRS;
    const { findings, allowed } = scanDirs(dirs);

    for (const entry of allowed) {
        console.log(`放行  ${formatFinding(entry)}  （${entry.allowReason}）`);
    }
    if (findings.length === 0) {
        console.log(`零在线音源检查通过：${dirs.join('、')} 内没有在线音乐平台主机名（放行 ${allowed.length} 处）。`);
        return;
    }
    for (const finding of findings) console.error(`违规  ${formatFinding(finding)}`);
    console.error(`\n共 ${findings.length} 处在 ${dirs.join('、')} 内引用了在线音乐平台主机名，soundbox 不允许出现。`);
    process.exitCode = 1;
}

// 被 vitest 打包执行时不要跑 main：那里只 import 上面的检查逻辑。
const invokedDirectly = (() => {
    const entry = process.argv[1];
    if (!entry) return false;
    try {
        return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
})();

if (invokedDirectly) main();
