// ci/bumpVersion.ts
// 版本号递增。版本的唯一来源仍是 package.json 的 version，其余落点都跟着它走，
// 免得哪一次发版只改了 package.json，界面上 / 应用中心里却是另一个号。
//
//   npm run bump:version            # 补丁号 +1（默认）
//   npm run bump:version -- minor   # 次版本 +1，补丁号归零
//   npm run bump:version -- major   # 主版本 +1，次版本与补丁号归零
//   npm run bump:version -- 1.4.0   # 直接指定，用于补发或改正
//   npm run bump:version -- patch --dry-run   # 只看会改什么，一个字节都不写
//
// 会同步的落点（少一处都会出问题，见每一处上面的注释）：
//   package.json                                    version
//   package-lock.json                               顶层 version 与 packages[""].version
//   src/components/modal/userGuideContent.ts         USER_GUIDE_AUTO_OPEN_VERSION
//   src/components/modal/newFeaturesRelease.ts       i18nKey（必须与上面那个版本号同源，见 test/unit/newFeaturesRelease.test.ts）
// 改完自动跑 ci/checkVersionPolicy.ts 复核；不通过就把改动回滚，不留半成品。
//
// 不会自动做的两件人工活（脚本会在结尾提示）：
//   1. 四语 releaseNotes.vX_Y_Z 的文案（版本说明是写给人看的，机器编不出来）
//   2. newFeaturesRelease.ts 里的 features 卡片清单

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
// checkVersionPolicy 的 versionNumberIssues 会拦超过 99 的 patch / build（Android 的 versionCode 会截断）。
// 递增前先自己拦一次，报错比「检查失败」更好读。
const COMPONENT_LIMIT = 99;
const LOCALES = ['zh-CN', 'en', 'in', 'vi'];

export type BumpKind = 'major' | 'minor' | 'patch';

export interface BumpPlan {
    current: string;
    next: string;
    /** 改动后的文件内容，键是相对仓库根的路径。 */
    files: Map<string, string>;
}

export class BumpError extends Error {}

function read(relative: string): string {
    return fs.readFileSync(path.join(repoRoot, relative), 'utf8');
}

function parse(version: string): [number, number, number] {
    const matched = VERSION_PATTERN.exec(version.trim());
    if (!matched) throw new BumpError(`当前版本 ${version} 不是 A.B.C 形式，先手工改对再来`);
    return [Number(matched[1]), Number(matched[2]), Number(matched[3])];
}

/** 算出下一个版本号。major / minor / patch 是递增，其余按 A.B.C 原样解析。 */
export function nextVersion(current: string, target: string): string {
    const [major, minor, patch] = parse(current);
    const keyword = target.trim();
    if (keyword === 'major') {
        if (major >= COMPONENT_LIMIT) throw new BumpError(`主版本 ${major} 已到 ${COMPONENT_LIMIT}，没有号可用了`);
        return `${major + 1}.0.0`;
    }
    if (keyword === 'minor') {
        if (minor >= COMPONENT_LIMIT) throw new BumpError(`次版本 ${minor} 已到 ${COMPONENT_LIMIT}，该升主版本了`);
        return `${major}.${minor + 1}.0`;
    }
    if (keyword === 'patch') {
        if (patch >= COMPONENT_LIMIT) throw new BumpError(`补丁号 ${patch} 已到 ${COMPONENT_LIMIT}（再往上 Android 的 versionCode 会被截断），该升次版本了`);
        return `${major}.${minor}.${patch + 1}`;
    }
    parse(keyword);
    return keyword;
}

/** 只替换第一处匹配，找不到就报错（宁可炸，也别静默漏改）。 */
function replaceExactlyOnce(source: string, regex: RegExp, replacement: string, file: string, what: string): string {
    if (!regex.test(source)) throw new BumpError(`${file} 里找不到${what}，脚本和代码已经对不上了，先看一眼文件`);
    return source.replace(regex, replacement);
}

/** package-lock.json 的顶层 version 与 packages[""].version 是前两处，其余同名键属于各个依赖。 */
function bumpLock(source: string, next: string): string {
    let seen = 0;
    const out = source.replace(/("version": ")(\d+\.\d+\.\d+)(")/g, (whole, head: string, _version: string, tail: string) => {
        seen += 1;
        return seen <= 2 ? `${head}${next}${tail}` : whole;
    });
    if (seen === 0) throw new BumpError('package-lock.json 里找不到 "version" 字段，先跑一次 npm install');
    return out;
}

/** 攒出整份改动计划，不碰磁盘。 */
export function planBump(target: string): BumpPlan {
    const pkgPath = 'package.json';
    const pkg = JSON.parse(read(pkgPath));
    if (pkg.displayVersion !== undefined) {
        throw new BumpError('package.json 里有 displayVersion（测试版写法），正式发版请先把测试版标记去掉');
    }
    const current = String(pkg.version);
    const next = nextVersion(current, target);
    if (next === current) throw new BumpError(`版本已经是 ${current} 了，没什么可改的`);

    const files = new Map<string, string>();

    // 1. package.json —— 唯一来源。缩进是 2 空格，只动这一行，别让 JSON.stringify 重排整个文件。
    files.set(pkgPath, replaceExactlyOnce(
        read(pkgPath),
        /^ {2}"version": "\d+\.\d+\.\d+",$/m,
        `  "version": "${next}",`,
        pkgPath,
        '顶层的 "version"',
    ));

    // 2. package-lock.json —— checkVersionPolicy 会比对它与 package.json，不一起改就是发版失败。
    const lockPath = 'package-lock.json';
    if (fs.existsSync(path.join(repoRoot, lockPath))) {
        files.set(lockPath, bumpLock(read(lockPath), next));
    }

    // 3. USER_GUIDE_AUTO_OPEN_VERSION —— 与 package.json 不等时，「本版功能介绍」就不会弹。
    const guidePath = 'src/components/modal/userGuideContent.ts';
    files.set(guidePath, replaceExactlyOnce(
        read(guidePath),
        /(export const USER_GUIDE_AUTO_OPEN_VERSION: string \| null = ')\d+\.\d+\.\d+(')/,
        `$1${next}$2`,
        guidePath,
        'USER_GUIDE_AUTO_OPEN_VERSION',
    ));

    // 4. newFeaturesRelease 的 i18nKey —— 单测要求它与 USER_GUIDE_AUTO_OPEN_VERSION 同一个号。
    const notesPath = 'src/components/modal/newFeaturesRelease.ts';
    files.set(notesPath, replaceExactlyOnce(
        read(notesPath),
        /(i18nKey: 'releaseNotes\.v)\d+_\d+_\d+(')/,
        `$1${next.replace(/\./g, '_')}$2`,
        notesPath,
        "i18nKey: 'releaseNotes.v…'",
    ));

    return { current, next, files };
}

/** 四语里缺哪个 releaseNotes 段 —— 缺了界面会把键名直接显示出来。 */
export function missingReleaseNotes(next: string): string[] {
    const key = `"v${next.replace(/\./g, '_')}":`;
    return LOCALES.filter((locale) => !read(`src/i18n/locales/${locale}.ts`).includes(key));
}

function write(plan: BumpPlan): void {
    for (const [relative, content] of plan.files) {
        fs.writeFileSync(path.join(repoRoot, relative), content, 'utf8');
    }
}

/** 写盘后复核。Node 22 还得显式开 type stripping，24 起默认就开。 */
function verifyVersionPolicy(): { ok: boolean; output: string } {
    const nodeMajor = Number(process.versions.node.split('.')[0]);
    const args = nodeMajor >= 23 ? ['ci/checkVersionPolicy.ts'] : ['--experimental-strip-types', 'ci/checkVersionPolicy.ts'];
    const result = spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8' });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    return { ok: result.status === 0, output };
}

function main(): void {
    const argv = process.argv.slice(2);
    const dryRun = argv.includes('--dry-run');
    const noVerify = argv.includes('--no-verify');
    const target = argv.find((arg) => !arg.startsWith('--')) ?? 'patch';

    let plan: BumpPlan;
    try {
        plan = planBump(target);
    } catch (error) {
        if (error instanceof BumpError) {
            console.error(`没有改任何东西：${error.message}`);
            process.exitCode = 1;
            return;
        }
        throw error;
    }

    const todo = missingReleaseNotes(plan.next);
    console.log(`版本 ${plan.current} → ${plan.next}${dryRun ? '（预演，不写盘）' : ''}`);

    if (dryRun) {
        for (const relative of plan.files.keys()) console.log(`  会改 ${relative}`);
    } else {
        write(plan);
        for (const relative of plan.files.keys()) console.log(`  已改 ${relative}`);
        if (!noVerify) {
            const checked = verifyVersionPolicy();
            if (!checked.ok) {
                // 校验不过就回滚，别把仓库停在「版本号对不上」的状态里。
                console.error(`版本约束检查没过，回滚刚才的改动：\n${checked.output}`);
                process.exitCode = 1;
                return;
            }
            console.log(`  ${checked.output}`);
        }
    }

    console.log('');
    console.log('还要手工补两处（否则界面上会是键名或者上一版的功能介绍）：');
    if (todo.length > 0) console.log(`  - 四语 releaseNotes.v${plan.next.replace(/\./g, '_')} 段：${todo.join('、')}`);
    else console.log(`  - 四语 releaseNotes.v${plan.next.replace(/\./g, '_')} 段已就位，检查文案是否已按新版改过`);
    console.log('  - src/components/modal/newFeaturesRelease.ts 的 features 卡片清单');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
