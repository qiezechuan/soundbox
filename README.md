# soundbox · 音舱

飞牛 fnOS 上的**本地音乐库播放器**。扫描你 NAS 上的音乐目录，就地播放，不联网、不上传、不碰任何音乐平台接口。

> 本项目基于 [folia-ce/folia-web](https://github.com/folia-ce/folia-web)（AGPL-3.0）派生，已按「纯本地曲库」定位做大幅裁剪。详见 [NOTICE.md](./NOTICE.md)。

## 它是什么

一个装在飞牛 NAS 上的音乐应用：

- **扫你的目录**：指定 NAS 上任意音乐目录，递归扫描，按专辑/艺人/文件夹归类
- **就地播放**：HTTP Range 流式播放，支持进度拖动、队列、切歌
- **封面和歌词来自你自己的文件**：读内嵌标签、同目录 `cover.jpg`、同名 `.lrc`
- **可选在线补全**：缺失的元数据/封面/歌词，可手动从**开放授权数据源**（MusicBrainz / Cover Art Archive / LRCLIB）补全，默认开启、可一键关闭

## 它不是什么

- ❌ 不是在线音乐平台客户端。**没有任何在线音源**，不搜索、不播放在线歌曲
- ❌ 不调用网易云/QQ音乐/酷狗/Spotify 等任何平台的接口
- ❌ 无账号、无歌单广场、无排行榜、无推荐流
- ❌ 不收集任何数据，无遥测、无上报

## 架构

```
┌─────────────────────────────┐
│  前端（Vite + React + TS）    │
│  播放器 / 曲库 / 搜索 / 设置   │
└──────────┬──────────────────┘
           │ HTTP（同源，单端口）
┌──────────▼──────────────────┐
│  后端（Node，单进程）          │
│  · 目录扫描与索引              │
│  · /api/stream  Range 流式播放 │
│  · /api/cover  · /api/lyric   │
│  · 在线补全代理（白名单 + 限速）│
└──────────┬──────────────────┘
           │ 只读
┌──────────▼──────────────────┐
│  用户 NAS 音乐目录             │
│  （如 /vol1/1000/Music）      │
└─────────────────────────────┘
```

## 目录结构

| 路径 | 说明 |
|---|---|
| `src/` | 前端源码（播放器内核、曲库、UI） |
| `server/` | NAS 后端（扫描、流式播放、在线补全代理） |
| `manifest/` | 飞牛 FPK 打包配置（manifest / privilege / resource / wizard） |
| `build/` | 构建配置 |
| `docs/` | 开发文档（部分为上游文档，仅供参考） |

## 本地开发

需要 **Node.js >= 24**。

```bash
npm ci
npm run build          # 产出 dist/
node server/nas-server.mjs   # 启动后端，默认 127.0.0.1:8099
```

环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8099` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `NAS_MUSIC_ROOT` | `~/Music` | 音乐库根目录 |

访问 `http://127.0.0.1:8099/` 即可。

## 打包为飞牛应用

```bash
npm run build
bash manifest/build-fpk.sh    # 产出 soundbox.fpk
```

## 许可证

[AGPL-3.0](./LICENSE)。派生自 folia-web，保留原作者版权声明，修改内容见 [NOTICE.md](./NOTICE.md)。

依据 AGPL-3.0 第 13 条，任何通过网络使用本应用的用户都有权获取其完整源代码：<https://github.com/qiezechuan/soundbox>

## 赞赏支持

如果这个项目对你有帮助，欢迎请作者喝杯咖啡 ☕

<img src="./img/sponsor-qr.jpg" alt="赞赏码" width="240">
