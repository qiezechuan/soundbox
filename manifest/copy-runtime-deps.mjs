#!/usr/bin/env node
// 从已安装的 node_modules 里，按 package-lock.json 的依赖关系复制「指定包 + 它的传递依赖闭包」。
//
// 为什么不用 `npm ci --omit=dev`：项目的 dependencies 里还有 electron-updater、koffi、
// @google/genai 等一大堆只有桌面端才用得到的东西，全量打进去会让 fpk 从几 MB 膨胀到上百 MB。
// fnOS 里真正需要的只有 music-metadata（以及它自己的 13 个纯 JS 依赖）。
//
// 用法：node manifest/copy-runtime-deps.mjs music-metadata <目标 node_modules 目录>

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const [rootPkg, destDir] = process.argv.slice(2);
if (!rootPkg || !destDir) {
    console.error('用法：node manifest/copy-runtime-deps.mjs <包名> <目标 node_modules 目录>');
    process.exit(2);
}

const projectRoot = process.cwd();
const lockPath = path.join(projectRoot, 'package-lock.json');
if (!fs.existsSync(lockPath)) {
    console.error(`找不到 ${lockPath}`);
    process.exit(1);
}

const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
const packages = lock.packages || {};

/** 在 lock 中定位某个依赖真实安装的位置（模仿 node 的逐级向上查找） */
function resolveKey(name, fromKey) {
    let base = fromKey;
    for (;;) {
        const candidate = `${base}${base ? '/' : ''}node_modules/${name}`;
        if (packages[candidate]) return candidate;
        if (!base) return null;
        const parent = base.replace(/\/?node_modules\/[^/]+$/, '');
        base = parent === base ? '' : parent;
    }
}

const startKey = resolveKey(rootPkg, '');
if (!startKey) {
    console.error(`package-lock.json 中没有 ${rootPkg}，请先 npm install`);
    process.exit(1);
}

const collected = new Set();
const queue = [startKey];
while (queue.length > 0) {
    const key = queue.pop();
    if (collected.has(key)) continue;
    const entry = packages[key];
    if (!entry) continue;
    collected.add(key);
    const deps = { ...(entry.dependencies || {}), ...(entry.optionalDependencies || {}) };
    for (const dep of Object.keys(deps)) {
        const depKey = resolveKey(dep, key);
        if (depKey && !collected.has(depKey)) queue.push(depKey);
    }
}

fs.mkdirSync(destDir, { recursive: true });

let copied = 0;
let bytes = 0;
for (const key of collected) {
    const src = path.join(projectRoot, key);
    if (!fs.existsSync(path.join(src, 'package.json'))) {
        console.warn(`  跳过（未安装）：${key}`);
        continue;
    }
    const rel = key.startsWith('node_modules/') ? key.slice('node_modules/'.length) : key;
    const dest = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(src, dest, {
        recursive: true,
        dereference: true, // fpk 里不能有符号链接
        filter: (from) => {
            const base = path.basename(from);
            return base !== '.DS_Store' && base !== '._' && !base.startsWith('._');
        },
    });
    copied += 1;
    bytes += dirSize(dest);
}

console.log(`  已复制 ${copied} 个包，约 ${(bytes / 1024 / 1024).toFixed(1)} MB`);

function dirSize(dir) {
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) total += dirSize(abs);
        else if (entry.isFile()) total += fs.statSync(abs).size;
    }
    return total;
}
