# soundbox · 音舱

**装在飞牛 fnOS 上的本地音乐库播放器** —— 扫描你 NAS 上的音乐目录，就地播放。不联网、不上传、不碰任何音乐平台接口。

<p>
  <img alt="license" src="https://img.shields.io/github/license/qiezechuan/soundbox?color=blue">
  <img alt="platform" src="https://img.shields.io/badge/platform-%E9%A3%9E%E7%89%9B%20fnOS-2ea44f">
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D24-339933?logo=node.js&logoColor=white">
  <img alt="stars" src="https://img.shields.io/github/stars/qiezechuan/soundbox?style=social">
</p>

<img src="./img/screens/hero-lyrics.jpg" alt="音舱 · 歌词界面" width="100%" />

> 本项目基于 [folia-ce/folia-web](https://github.com/folia-ce/folia-web)（AGPL-3.0）派生，已按「纯本地曲库」定位做大幅裁剪。详见 [NOTICE.md](./NOTICE.md)。

---

## 目录

- [它是什么](#它是什么)
- [它不是什么](#它不是什么)
- [界面截图](#界面截图)
- [歌词](#歌词)
- [架构](#架构)
- [目录结构](#目录结构)
- [本地开发](#本地开发)
- [打包为飞牛应用](#打包为飞牛应用)
- [常见问题](#常见问题)
- [许可证](#许可证)

---

## 它是什么

一个装在你自己的飞牛 NAS 上的音乐应用，数据全部留在你手里：

| 能力 | 说明 |
|---|---|
| **扫你的目录** | 指定 NAS 上任意音乐目录，递归扫描，按专辑 / 艺人 / 文件夹归类 |
| **就地播放** | HTTP Range 流式播放，支持进度拖动、队列、切歌 |
| **封面与歌词来自你自己的文件** | 读音频内嵌标签、同目录 `cover.jpg`、同名 `.lrc` |
| **逐行滚动歌词** | 跟随播放进度高亮当前行，多种排版风格 |
| **可选在线补全** | 缺失的元数据 / 封面 / 歌词，可手动从**开放授权数据源**（MusicBrainz / Cover Art Archive / LRCLIB）补全，默认开启、可一键关闭 |
| **面板模式选目录** | 在应用内直接浏览 NAS 目录树选音乐文件夹，选完由后端重扫曲库，无需手改配置 |

## 它不是什么

- ❌ 不是在线音乐平台客户端。**没有任何在线音源**，不搜索、不播放在线歌曲
- ❌ 不调用网易云 / QQ 音乐 / 酷狗 / Spotify 等任何平台的接口
- ❌ 无账号、无歌单广场、无排行榜、无推荐流
- ❌ 不收集任何数据，无遥测、无上报

---

## 界面截图

<p align="center">
  <img src="./img/screens/ui-artist-album.jpg" alt="歌手与专辑" width="100%" />
</p>

<table>
  <tr>
    <td width="50%"><img src="./img/screens/ui-cover-grid.jpg" alt="封面网格" /></td>
    <td width="50%"><img src="./img/screens/ui-lyrics-scroll.jpg" alt="逐句滚动歌词" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="./img/screens/ui-lyrics-style.jpg" alt="歌词样式切换" /></td>
    <td width="50%"><img src="./img/screens/ui-theme-layout.jpg" alt="配色与布局" /></td>
  </tr>
</table>

---

## 歌词

歌词优先读你自己目录里的同名 `.lrc`（含时间轴），缺失时可用开放数据源（LRCLIB）补全。界面沿用上游多套视觉主题，歌词排版与动效各不相同：

<table>
  <tr>
    <td width="50%"><img src="./img/screens/theme-fume.jpg" alt="Fume 主题歌词" /><br /><sub><b>Fume</b> · 歌词界面</sub></td>
    <td width="50%"><img src="./img/screens/theme-lumi.jpg" alt="Lumi 主题歌词" /><br /><sub><b>Lumi</b> · 歌词界面</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="./img/screens/theme-cad.jpg" alt="Cad 主题歌词" /><br /><sub><b>Cad</b> · 歌词界面</sub></td>
    <td width="50%"><img src="./img/screens/theme-pat.jpg" alt="Pat 主题歌词" /><br /><sub><b>Pat</b> · 歌词界面</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="./img/screens/theme-diorama.jpg" alt="Diorama 主题歌词" /><br /><sub><b>Diorama</b> · 歌词界面</sub></td>
    <td width="50%"><img src="./img/screens/theme-pendolo.jpg" alt="Pendolo 主题歌词" /><br /><sub><b>Pendolo</b> · 歌词界面</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="./img/screens/theme-cappella.jpg" alt="Cappella 主题歌词" /><br /><sub><b>Cappella</b> · 歌词界面</sub></td>
    <td width="50%"><img src="./img/screens/theme-tilt.jpg" alt="Tilt 主题歌词" /><br /><sub><b>Tilt</b> · 歌词界面</sub></td>
  </tr>
</table>

---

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

前端与后端同一个端口、同源，没有独立数据库：索引结果落在应用数据目录，重启不重扫。

## 目录结构

| 路径 | 说明 |
|---|---|
| `src/` | 前端源码（播放器内核、曲库、UI） |
| `server/` | NAS 后端（扫描、流式播放、在线补全代理） |
| `manifest/` | 飞牛 FPK 打包配置（manifest / privilege / resource / wizard） |
| `build/` | 构建配置 |
| `docs/` | 开发文档（部分为上游文档，仅供参考） |
| `img/` | 截图与 README 用图，`img/screens/` 为 README 压缩版 |

---

## 本地开发

需要 **Node.js >= 24**。

```bash
npm ci
npm run build                # 产出 dist/
node server/nas-server.mjs    # 启动后端，默认 127.0.0.1:8099
```

环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8099` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `NAS_MUSIC_ROOT` | `~/Music` | 音乐库根目录 |

访问 `http://127.0.0.1:8099/` 即可。

---

## 打包为飞牛应用

打包走飞牛官方 `fnpack`（不再自建 tar）。先装官方工具：

```bash
# macOS Apple Silicon；其它平台见 https://developer.fnnas.com/docs/cli/fnpack/
curl -o fnpack https://static2.fnnas.com/fnpack/fnpack-1.3.4-darwin-arm64
chmod +x fnpack && mv fnpack ~/bin/fnpack
```

然后：

```bash
npm run build                    # 生成 dist/（需要 Node 24）
bash manifest/build-fpk.sh       # 产出 soundbox.fpk
bash manifest/test-fpk.sh        # 本地模拟安装：解包 → 启停 → 接口断言
```

`build-fpk.sh` 按官方目录树铺出 `manifest` / `ICON.PNG` / `ICON_256.PNG` / `app/` / `cmd/` /
`config/` / `wizard/`（桌面入口在 `app/ui`，`dist/`、`server/`、`music-metadata` 的依赖闭包
14 个纯 JS 包约 1 MB 一起进 `app/`），再交给 `fnpack build` 打成 `soundbox.fpk`（约 13 MB）。
常用参数：

| 参数 | 说明 |
| --- | --- |
| `--arch x86\|arm\|all` | 写入 manifest 的架构，默认 `all`；依赖全是纯 JS，一份包两个架构通用 |
| `--version 1.0.0` | 显式确认版本号，必须与 `package.json` 的 `version` 一致；manifest 与界面都取它，不再单独维护 |
| `--skip-build` | `dist/` 已是最新时跳过 `npm run build` |
| `--out <path>` | 指定产物路径 |
| `--keep-stage` | 保留 `.fpk-build/` 现场便于排查 |
| `--key <key> --cert <crt>` | 用指定开发者证书签名（也可先 `fnpack cert import` 导入，脚本会自动使用） |
| `--nosign` | 打无签名调试包，**不能提交上架** |

### 上架签名

飞牛要求上架包由当前开发者的有效证书签名，`--nosign` 包后台直接拒收。

```bash
# 1) 生成 CSR，只把 developer.csr 上传到开发者中心申请证书
openssl req -new -newkey rsa:2048 -nodes -keyout developer.key -out developer.csr \
  -subj "/CN=fnOS Development/O=fnOS/OU=P1"

# 2) 拿到 developer.crt 后导入本地
fnpack cert import -key ./developer.key -crt ./developer.crt
fnpack cert status

# 3) 重新签包（build-fpk.sh 检测到证书会自动签名）
bash manifest/build-fpk.sh
```

`developer.key` 绝不能进仓库、也不能进 `.fpk`；签名包重新打一次后要重跑 `test-fpk.sh`，
上架测试对象必须是最终签名包，不要测完再改内容。

### 安装与使用

1. 飞牛应用中心 → **手动安装** → 选 `soundbox.fpk`
2. 应用中心会按 manifest 的 `install_dep_apps=nodejs_v24` 自动装好 Node 运行时
3. 向导只让你确认 Web 端口（默认 `8099`）；音乐目录不在向导里填，装好后到
   **系统设置 → 应用 → 音舱 → 应用设置 → 可访问文件 → ＋添加** 点选音乐文件夹，
   音舱会自动识别并扫描

装好后可在应用设置里改目录，改完自动重启并重扫；面板模式下也可直接在应用内浏览目录树选择音乐文件夹。

服务挂在根路径 `http://<NAS>:8099/`（同时注册统一网关 `/app/soundbox`），曲库缓存在应用 `var/` 目录
（重启不重扫），配置在 `etc/soundbox.conf`。

### 发版与版本号

版本号只写在 `package.json` 的 `version`，其余落点由脚本同步，不要手改：

```bash
npm run bump:version                      # 补丁号 +1（修 bug）
npm run bump:version -- minor             # 次版本 +1（加功能）
npm run bump:version -- major             # 主版本 +1（不兼容的大改）
npm run bump:version -- 1.4.0             # 直接指定
npm run bump:version -- patch --dry-run   # 只看会改哪些文件，不写盘
```

脚本会把 `package-lock.json`、`USER_GUIDE_AUTO_OPEN_VERSION` 和
`newFeaturesRelease.ts` 的 `i18nKey` 一并改掉，然后跑一遍 `check:versions` 复核，
不通过就回滚。四语 `releaseNotes.vX_Y_Z` 的文案和 `features` 卡片清单仍需手工补。

规则是语义化版本：打补丁就别动次版本，真的大改才升主版本。补丁号到 99 会顶住
（Android 的 `versionCode` 会被截断），那时脚本会拦下来让你升次版本。

---

## 常见问题

<details>
<summary>扫描不到歌曲？</summary>

确认向导 / 设置里填的目录能被应用读取（`/vol*` 之外的自定义路径可能没有权限）。目录层级过深或存在符号链接时，建议指到实际存放音频的那一层。
</details>

<details>
<summary>封面或歌词缺失？</summary>

同名 `.lrc` 放在音频旁即可被读取；封面优先取内嵌标签，其次是同目录 `cover.jpg`。也可以手动用开放数据源补全，或在设置里关闭在线补全。
</details>

<details>
<summary>会不会把我的数据传出去？</summary>

不会。应用只读你的音乐目录，除了你手动触发的开放数据源补全请求（MusicBrainz / Cover Art Archive / LRCLIB）以外不发起任何外部请求，无遥测。
</details>

---

## 许可证

[AGPL-3.0](./LICENSE)。派生自 folia-web，保留原作者版权声明，修改内容见 [NOTICE.md](./NOTICE.md)。

依据 AGPL-3.0 第 13 条，任何通过网络使用本应用的用户都有权获取其完整源代码：<https://github.com/qiezechuan/soundbox>

## 赞赏支持

如果这个项目对你有帮助，欢迎请作者喝杯咖啡 ☕

<img src="./img/sponsor-qr.jpg" alt="赞赏码" width="240">
