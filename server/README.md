# 网页版 · 静态服务器说明

`server/static-server.mjs` 存在的**唯一理由**：把 `vite build` 出来的 `dist/` 当静态站点发出去。

## 它在做什么

- 发 `dist/` 里的静态文件，SPA 路由回退到 `index.html`；
- 带内容哈希的资源长缓存，`index.html`、`sw.js`、`workbox-*.js` 不缓存（否则更新后跑的是旧壳）；
- `GET /__health` 返回 `{ ok, version }`，方便确认进程起来了。

## 它明确不做的事

**不代理任何在线音乐接口，也不做歌词中转。**

soundbox 是纯本地曲库播放器：页面只读本机文件（网页版通过浏览器的文件选择器把音频读进内存），
一个字节都不来自在线音乐平台。

历史上这个服务里还有三样东西，已经随在线音源子系统一起删除，别再往回加：

1. `/api/__folia_bridge` —— 在 Node 里跑浏览器扩展版的接口代码（`src/webBridge/`，已删除）；
2. `/api/<平台>-backend/...` —— 把请求转给本机回环上的 `netease-api` / `kugou-api` / `qq-api` 容器；
3. `/api/lyric-proxy?url=...` —— QQ / 酷狗的歌词与封面中转，带一份主机名白名单。

`ci/checkOffline.ts` 的零在线音源门禁会扫 `server/`：上面任何一家平台的主机名重新出现在这里，
`npm run check:offline` 就会红。

## 用法

```bash
npm run build            # 生成 dist/
node server/static-server.mjs
PORT=8080 HOST=0.0.0.0 node server/static-server.mjs
```

依赖只有 Node 自带模块，没有 npm 依赖。

## 部署

把 `dist/` 与 `server/static-server.mjs` 一起放到目标机器上（`static-server.mjs` 用
`path.resolve(__dirname, '..')` 找 `dist/`，所以 `server/` 与 `dist/` 要保持同级）：

```bash
rsync -a dist server package.json /opt/soundbox/
cd /opt/soundbox && node server/static-server.mjs
```

反代（nginx / Caddy / NAS 自带的反向代理）只需要把所有路径交给这个进程，没有需要单独放行的
`/api/*` 路径。
