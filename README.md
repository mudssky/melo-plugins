# melo-plugins

独立于 Melo 主仓维护的 QuickJS 刮削插件集合（元数据、高清封面、同步/逐字歌词）。

> **范围说明**：本仓库所有插件仅聚焦本地曲库的元数据、专辑封面与歌词补全，不提供音频流抓取或下载功能。

## 内置插件一览

| 插件 ID | 名称 | 能力 | 逐字歌词 | 登录要求 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `lrclib-itunes` | iTunes + LRCLIB | `metadata`, `lyrics` | 标准 LRC | 无需登录 | 1000px iTunes 封面 + LRCLIB 同步词；国内环境使用 TUN 代理或显式代理 |
| `netease-cloud` | 网易云音乐（游客态） | `metadata`, `lyrics` | **YRC** + 译文 + 罗马音 | 默认自动游客态 | 缓存匿名会话 8 天；可选在插件配置中填写自有 Cookie |
| `qq-music` | QQ 音乐（游客态） | `metadata`, `lyrics` | **QRC** + 译文 + 罗马音 | 无需登录 | 桌面端 MusicU + 宿主原生 3DES/zlib 解密，800px 封面 |
| `qishui-music` | 汽水音乐（游客态） | `metadata`, `lyrics` | **KRC** + 中文译文 | 无需登录 | 零签名明文逐字歌词，720px 封面 |

## 校验与打包

仅依赖 Node.js 18+（无第三方 npm 依赖）：

```bash
# 1. 校验全部 manifest.json、域名白名单与 JS 语法
npm run check

# 2. 打包为可直接上传安装的 .zip 包，并生成 dist/plugins.json 索引
npm run pack
```

产物位于 `dist/` 目录：

- `dist/lrclib-itunes.zip`
- `dist/netease-cloud.zip`
- `dist/qq-music.zip`
- `dist/qishui-music.zip`
- `dist/plugins.json`

## 安装到 Melo v2

1. 打开 Melo Web 端 → **插件** 页面；
2. 点击 **安装插件 (.zip)**，选择 `dist/<plugin-id>.zip` 上传即可热加载生效；
3. 如需调整地区（`lrclib-itunes`）或填写自定义 Cookie（`netease-cloud` / `qq-music`），直接在插件卡片点击 **配置** 即可，宿主机自动落盘并对 `secret` 字段脱敏。

## 代理与 TUN Fake-IP 环境说明

Melo 插件网络桥接默认拒绝一切非公网 IP 以防 SSRF。如果你在 Clash / Mihomo / Sing-box 的 TUN Fake-IP 模式下访问海外源（如 `lrclib-itunes` 解析到 `198.18.0.0/15`），可在 Melo 的 `config.toml` 中显式开启：

```toml
[plugins]
enabled = true
# 方案 A：仅放行 RFC 2544 (198.18.0.0/15) Fake-IP 网段（仍拦截回环与局域网私网）
allow_fake_ip_proxy = true
# 方案 B：或显式指定代理地址（与方案 A 二选一或同时配置）
# proxy_url = "http://127.0.0.1:7890"
```

## 目录结构

```text
melo-plugins/
├── plugins/
│   ├── lrclib-itunes/
│   ├── netease-cloud/
│   ├── qq-music/
│   └── qishui-music/
├── scripts/
│   └── pack.mjs        # 校验器 + 纯 Node ZIP 打包器 + 索引生成器
├── types/
│   └── melo-plugin.d.ts # Melo v2 QuickJS 宿主契约类型声明
├── jsconfig.json
└── package.json
```
