#!/usr/bin/env node
/**
 * soundbox 网页版的轻量静态服务器。
 *
 * 只干一件事：把 `vite build` 出来的 `dist/` 当静态站点发出去。
 *
 * 为什么只剩这一件事：soundbox 是**纯本地曲库播放器**，页面不再向任何在线音乐平台取数据，
 * 所以原先那套「同源代理三家在线音乐接口 + 歌词中转 + Cookie 罐」已经全部删除
 * （`ci/checkOffline.ts` 的零在线音源门禁会扫这个目录，主机名回潮就会红）。
 *
 * 用法：
 *   node server/static-server.mjs            # 默认 http://127.0.0.1:4173
 *   PORT=8080 HOST=0.0.0.0 node server/static-server.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/**
 * 静态文件。找不到就退回 index.html —— 前端是 SPA，路由靠 history 走。
 */
function handleStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendText(res, 400, 'bad path');
    return;
  }
  if (pathname === '/') pathname = '/index.html';

  // 不允许跳出 dist。
  const candidate = path.resolve(DIST, `.${pathname}`);
  if (!candidate.startsWith(DIST)) {
    sendText(res, 403, 'forbidden');
    return;
  }

  fs.stat(candidate, (statError, stat) => {
    if (!statError && stat.isFile()) return serveFile(res, candidate);

    // 目录 → 目录里的 index.html。
    if (!statError && stat.isDirectory()) {
      const indexPath = path.join(candidate, 'index.html');
      if (fs.existsSync(indexPath)) return serveFile(res, indexPath);
    }

    // SPA 回退：没有扩展名的路径交给前端路由。
    if (!path.extname(pathname)) {
      const fallback = path.join(DIST, 'index.html');
      if (fs.existsSync(fallback)) return serveFile(res, fallback);
    }

    sendText(res, 404, 'not found');
    return undefined;
  });
}

function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  // 带内容哈希的资源可以长缓存，html 不要缓存（否则更新后拿到旧壳）。
  const longCache = /\.[0-9a-f]{8,}\.\w+$/.test(filePath) || filePath.includes(`${path.sep}assets${path.sep}`);
  /*
   * Service Worker 与它自己的运行时不走缓存。
   *
   * 这两个文件换成新版本才会让应用更新；给它们 1 小时的 max-age，浏览器和中间缓存就会一直端
   * 旧的 SW 出来，而旧 SW 的预缓存里全是旧壳和旧 chunk —— 页面看着能开，跑的却是上一版代码
   * （诊断里 build 一直停在旧提交号就是这么来的）。html 已经是 no-cache，SW 同样要。
   */
  const workerFile = /^(?:sw|workbox-[0-9a-f]+)\.js$/.test(path.basename(filePath));
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': workerFile || ext === '.html'
      ? 'no-cache'
      : (longCache ? 'public, max-age=31536000, immutable' : 'public, max-age=3600'),
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  // 健康检查，方便确认服务起来了。
  if (url.pathname === '/__health') {
    sendJson(res, 200, { ok: true, version: readVersion() });
    return;
  }

  handleStatic(req, res, url);
});

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '';
  } catch {
    return '';
  }
}

if (!fs.existsSync(DIST)) {
  console.error(`[folia] 找不到构建产物：${DIST}`);
  console.error('[folia] 先跑一次构建：npm run build   然后 node server/static-server.mjs');
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  console.log(`[folia] 静态站点已启动：http://${HOST}:${PORT}`);
  console.log(`[folia] 版本 ${readVersion()}`);
});
