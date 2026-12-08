# NOTICE

## 上游来源

本项目（soundbox / 音悦）派生自：

- **项目**：folia-web
- **仓库**：https://github.com/folia-ce/folia-web
- **版本基线**：v0.7.29
- **许可证**：GNU Affero General Public License v3.0（AGPL-3.0）
- **版权**：Copyright (c) folia-web contributors（完整贡献者名单见 `CONTRIBUTORS.md` 与 `.all-contributorsrc`）

原始 `LICENSE` 文件完整保留于仓库根目录，未作任何修改。

## 修改声明

依据 AGPL-3.0 第 5 条「传递作品时须显著标注修改」，本仓库相对上游的修改如下：

### 1. 产品定位变更

上游是「多平台在线音乐播放器 + 网页版」，本项目裁剪为「纯本地/NAS 曲库播放器」，仅面向飞牛 fnOS 应用场景。

### 2. 移除在线音乐能力

| 移除内容 | 位置 |
|---|---|
| 在线音乐服务层（网易云 / QQ / 酷狗 / 汽水 / Spotify / YouTube Music / Apple Music / 波点 / fnmusic 适配器） | `src/services/onlineMusic/**` |
| 在线登录与账号模块 | `src/components/login/**`、`src/library/core/account/**` |
| 在线歌词代理 | `src/services/lyricProxy.ts`、`api*/lyric-proxy.*`、`worker/lyric-proxy.ts` |
| QQ 音乐 serverless 桥与扫码通道 | `api/qq.js`、`api-ts/qq.ts`、`worker/qq.ts`、`worker/qqQrChannel.ts` |
| 在线后端服务 | `electron/{netease,qq,kugou,spotify,ytm,qishui,bodian,appleMusic,fnmusic}/` |
| 探索 / 推荐 / 私人 FM / 电台墙等在线 UI | `src/components/app/home/explore/**`、`FmTab`、`OnlineLyricsTab` 等 |

`src/services/onlineMusic/omni.ts` 保留方法签名、实现体替换为空门面（返回空值或抛 `UnsupportedError`），以保证编译期兼容；运行时不存在任何在线能力。

网页版部署入口（`api/`、`api-ts/`、`server/`、`worker/`）随上述内容一起清空：`server/static-server.mjs` 现在只发 `dist/` 静态文件，Worker 只保留三条 AI 文本接口。`ci/checkOffline.ts` 的零在线音源门禁同时扫这些目录，出现任何在线音乐平台主机名即失败。

### 3. 新增本地曲库后端

新增 `server/nas-server.mjs`：递归扫描本地音乐目录、HTTP Range 流式播放、封面与歌词提取、索引持久化与增量重扫。

### 4. 新增开放数据源补全

新增可选在线补全，**仅限开放授权数据源**：

- [MusicBrainz](https://musicbrainz.org/)（数据 CC0）— 元数据
- [Cover Art Archive](https://coverartarchive.org/) — 封面
- [LRCLIB](https://lrclib.net/) — 歌词
- [TheAudioDB](https://www.theaudiodb.com/) — 封面备选

全部经后端代理转发，遵守各源限速要求（MusicBrainz 1 req/s），携带标识性 User-Agent，结果本地缓存，用户可一键关闭。**不涉及任何音频流与在线音乐平台接口。**

### 5. 品牌与界面

应用名称、图标、首屏与导航结构重做，移除上游品牌元素。

## 第三方资源

上游仓库中的字体、图标、样式素材版权归各自权利人所有。若你是权利人且认为本项目使用不当，请通过仓库 Issue 联系。

## 免责声明

本应用仅用于播放用户**自行拥有合法使用权**的本地音频文件。用户须自行确保其音乐内容的合法性，本项目不提供、不分发任何音乐内容。
