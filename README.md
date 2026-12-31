# lx-harbor · 音源港湾

> **把 [lx-hunter](https://github.com/zues0077/lx-hunter) 与 [lx-subsonic-bridge](https://github.com/NoJx98/lx-subsonic-bridge) 合二为一：**
> 自动从 GitHub 搜集洛雪（LX Music）音源脚本 → 沙箱真实取链验证 → 把能用的批量灌进内置 Subsonic 兼容桥接服务，供 **TrackFerry** 等客户端当作在线音源使用。

一个进程、一个端口、一个 `/data` 数据目录、零 npm 运行时依赖；运行镜像不含任何第三方音源脚本（脚本由使用者在运行时自行采集/灌入）。

```
┌──────────────────────────── lx-harbor（单进程 / 单端口 :7970）────────────────────────────┐
│                                                                                           │
│  /  Web 工作台（来自 lx-hunter）                                                          │
│     GitHub 采集 → 子进程沙箱真实取链 → 同名裁决 → 批量灌入                               │
│            │                                              │                               │
│            │ 内置账号走同机回环令牌（无需密码）            │ 也支持外部 lx-harbor         │
│            ▼                                              ▼                               │
│  /_lxharbor/v1/* 桥接控制接口 ── 脚本管理 ──▶ /data/sources/*.js                          │
│                                              │                                            │
│                                              ▼                                            │
│  /rest/*  Subsonic / OpenSubsonic 兼容服务（来自 lx-subsonic-bridge）                     │
│            search3 · getAlbum · getArtist · getSong · stream(Range) · getCoverArt …       │
│                                              ▲                                            │
│  /debug  桥接调试台（试听 / 日志 / 缓存 / 脚本管理，使用 Subsonic 账号密码）              │
│  /health 统一健康检查                                                                     │
└───────────────────────────────────────────────────────────────────────────────────────────┘
                     ▲
                TrackFerry / 其他 Subsonic 客户端（服务器地址填 http://<IP>:7970）
```

---

## 它解决什么

维护洛雪音源有三件麻烦事：脚本散落在几十个 GitHub 仓库里、不知道哪个还能真正取到链、一个个手动塞进服务端更麻烦。lx-harbor 把整条链路收进一个容器：

| 阶段 | 做什么 |
| --- | --- |
| **自动采集** | 内置 38 个音源仓库种子 + 社区精选 + 可选关键词搜索发现 + 站外源/采集站；扫描仓库文件树与 Releases 压缩包，按内容指纹/版本去重，只收最新版 |
| **沙箱验证** | 在隔离子进程 + Node 权限模型 + VM 里实际执行脚本并逐平台（酷我/酷狗/QQ/网易云/咪咕等）真实取链；识别混淆/恶意指纹/重复源，判出可用、疑似、不可用 |
| **批量灌入** | 把通过检测的脚本批量灌进「灌入目标」。合二为一后默认目标就是**内置 Subsonic 桥接**，开箱即用；同名冲突按 7 条规则裁决，删旧装新失败自动回滚 |
| **Subsonic 桥接** | 脚本在桥接运行时中按 LX 自定义源 API 运行，对外提供 Subsonic 接口；音频由服务端代理转发，支持 Range；搜索由内置平台搜索实现 |
| **管理 / 巡检** | 已灌入列表、启停、平台级开关、健康巡检、脚本追更、混淆隔离、运行日志、定时「爬取 → 检测 → 灌入」全自动流水线 |

> 原 `lx-hunter` 支持的 LX Server / Geelonn LX Server / Songloft / MusicSync 适配器全部保留，仍可同时灌入多个平台；`lx-harbor` 只是新增了原生 `subsonic` 适配器并自带桥接服务。

---

## 快速开始

### 方式一：Docker Compose（推荐）

```bash
git clone https://github.com/YunHair/lx-harbor.git
cd lx-harbor
cp .env.example .env
# 编辑 .env，把 SUBSONIC_PASSWORD 改成强密码
mkdir -p data && sudo chown -R 1000:1000 data   # 容器以非 root 的 node(uid 1000) 运行
docker compose up -d
docker compose logs -f
```

打开 `http://<宿主机IP>:7970/`。

### 方式二：docker run

```bash
docker run -d --name lx-harbor \
  -p 7970:7970 \
  -e SUBSONIC_USER=trackferry \
  -e SUBSONIC_PASSWORD='换成强密码' \
  -v lx-harbor-data:/data \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  --restart unless-stopped \
  ghcr.io/yunhair/lx-harbor:latest
```

也可以直接使用已发布的镜像体验（数据卷可换成本地目录 `-v ./data:/data`，目录需归 uid 1000 所有）：

```bash
docker pull ghcr.io/yunhair/lx-harbor:latest
```

### 方式三：源码运行（仅建议开发/可信环境）

需要 Node.js ≥ 18.17（推荐 22），**无需 `npm install`**：

```bash
DATA_DIR=./data SUBSONIC_USER=trackferry SUBSONIC_PASSWORD='换成强密码' node server.mjs
```

> ⚠️ 音源脚本是第三方不可信代码。桥接运行时与上游 `lx-subsonic-bridge` 一样使用进程内 `node:vm`（**不是安全边界**），裸跑时脚本逃逸可拿到当前用户权限。生产环境请用 Docker：镜像默认非 root、配合只读根文件系统 / `cap_drop: ALL` / 独立数据卷。检测阶段另有猎手的隔离子进程沙箱，但不要把它当作运行不可信脚本的唯一防线。

---

## 首次使用（三步闭环）

1. **注册管理员**：首次打开 Web 工作台会要求创建管理员账号（仅用于登录工作台；与 Subsonic 账号是两套体系）。
2. **（可选但强烈推荐）配置 GitHub Token**：`设置 → 采集源 → GitHub Token`，把 API 限额从 60 次/小时提升到 5000 次/小时；同一个页面可以调整待采集仓库清单、搜索发现、代理/镜像。不填也能用，只是更容易被限流。
3. **点「一键全流程」**：在「音源库」页顶部。它会依次执行：
   - 增量爬取所有已启用的 GitHub 仓库；
   - 在沙箱里真实取链检测本次新增/内容变化的音源；
   - 把检测通过的批量灌入「灌入目标」——首次启动已自动配置好**「内置 Subsonic 桥接」**并设为当前账号与批量灌入目标。

   期间页面/日志页会实时显示进度；完成后「已灌入」页和 `/debug` 都能看到脚本。

想无人值守？到 `设置 → 定时任务` 打开「启用定时爬取」和「爬取结束后自动灌入」，之后每轮定时任务都会自动走完同一条流水线（`爬取 → 检测 → 灌入`）。定时巡检可自动重测已灌入音源并停用失效项。

### 接入 TrackFerry 等 Subsonic 客户端

在客户端的「设置 → 找歌 / 在线音源 → Subsonic 服务器」中填写：

| 项 | 填写 |
| --- | --- |
| 服务器地址 | `http://<宿主机IP>:7970`（**不要带 `/rest`**；客户端会自行拼接 `/rest/ping.view` 等接口） |
| 用户名 | `SUBSONIC_USER`（默认 `trackferry`） |
| 密码 | `SUBSONIC_PASSWORD`（或之后在调试台改过的新密码） |

如果客户端要求填写完整的 API 地址，则填 `http://<宿主机IP>:7970/rest`。

浏览器验证：

```bash
curl http://127.0.0.1:7970/health
curl "http://127.0.0.1:7970/rest/ping.view?u=trackferry&p=你的密码&v=1.16.1&c=test&f=json"
```

桥接调试台：`http://<宿主机IP>:7970/debug`，用同一组 Subsonic 用户名/密码通过 HTTP Basic 登录，可试听、看取链失败统计、清缓存、在线增删脚本、改密/生成重置码。

### TrackFerry 稳定性适配（继承自原 lx-subsonic-bridge，合并后保持不变）

核心文件 `src/bridge/bridge-service.mjs`、`song-store.mjs`、`search/*`、`lyrics.mjs` 与上游逐字节一致；`subsonic-api.mjs` 只调整了品牌字段与统一入口下的 `/health` 说明，TrackFerry 适配逻辑全部保留。

- **短 ID 与持久化**：TrackFerry 对在线歌曲 key 有 200 字符上限，`search3` 返回的歌曲 ID 形如 `kw_xxxxxxxxxxxx`（约 15 字符），完整 `musicInfo` 存在 `<LX_SOURCE_DIR>/.lxbridge-ids.json`，服务重启后旧 ID 仍可 `getSong` / `stream`。迁移或备份数据卷时请保留该文件。
- **搜索预算**：`SEARCH_TIMEOUT_MS` 默认 3500ms，低于 TrackFerry 约 4.2 秒的搜索等待上限，请求会在预算内返回已有结果。
- **TrackFerry 两档音质**：`format=mp3&maxBitRate=320` → 向脚本要 `320k`（失败再降 `128k`，不会耗在无损上）；`format=flac` → 按 `MAX_QUALITY` 请求无损。服务不做转码，返回内容以脚本实际提供的为准；要播放无损需把 `MAX_QUALITY` 设为 `flac`（或 `flac24bit`）且音源支持。
- **试听片段识别**：按 128kbps 估算，小于整首 65% 且时长 ≥60 秒的音频判为试听片段，不会返回给客户端。
- **播放失败自动兜底**：缓存直链 → 同源重新取链 → 同源其它音质 → 跨平台同曲换源；上游连接 6 秒无响应中止，取流过程中 60 秒无数据中止。
- **歌词**：`getLyricsBySongId` 返回带毫秒时间轴的 `structuredLyrics`（TrackFerry 优先使用），同时兼容 `getLyrics`。
- **逐接口访问日志**：统一入口对 `/rest/*`（除 ping / 封面）记录 `接口 search3 · 200 · 35ms ← 127.0.0.1`，播放日志带 `客户端 TrackFerry @ IP`，便于定位 TrackFerry 实际调用了哪些接口与慢请求。
- **已知上游特性**：同一条目在直链缓存有效期（`URL_CACHE_TTL_MS`，默认 120 秒）内先播放过 320k、再请求 `format=flac` 时会复用已缓存的 320k 直链，不会重新索取无损；对音质有严格要求时可清缓存或等缓存过期。默认关闭的定时巡检如手动开启，连续检测失效的音源会被自动停用（`patrolAutoDisable`），可能影响 TrackFerry 可用曲目数量，请按需调整巡检策略。

### 从原 lx-subsonic-bridge 迁移

- 把原项目 `sources/` 挂载为 `LX_SOURCE_DIR`，或复制到 `<DATA_DIR>/sources`；至少保留 `.lxbridge-ids.json` 与 `.lxbridge-account.json`（前者让 TrackFerry 缓存的旧短 ID 继续可播，后者保留原 Subsonic 用户名/密码）。
- 原项目的 `SUBSONIC_PASSWORD` 首次启动后已转为账号文件哈希，迁移账号文件后无需再设置。
- 端口由 4533 改为 7970（可用 `PORT` 改回）；TrackFerry 里把服务器地址改为 `http://<IP>:<PORT>`（仍不带 `/rest`）。

---

## 入口与端口

只有一个对外端口 `PORT`（默认 `7970`）：

| 路径 | 用途 | 鉴权 |
| --- | --- | --- |
| `/` | 音源港湾 Web 工作台（采集/检测/灌入/已灌入/巡检/设置/日志…） | 工作台账号登录（首个注册用户为管理员，HttpOnly Cookie 会话） |
| `/rest/*` | Subsonic / OpenSubsonic 兼容接口 | Subsonic 令牌（`t`+`s`）或明文密码（`p`） |
| `/debug` | 桥接调试台页面与 `/debug/api/*` | HTTP Basic（Subsonic 用户名/密码） |
| `/_lxharbor/v1/*` | 猎手灌入内置桥接的控制接口 | 同机回环随机令牌（内置账号自动用）或 HTTP Basic |
| `/health` | 统一健康检查 | 公开 |
| `/api/*` | 工作台后端接口 | 工作台会话（`/api/health`、`/api/auth/*` 公开） |

---

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `7970` | 对外唯一端口；Web、Subsonic、调试台都在这个端口上 |
| `HOST` / `PUBLIC_HOST` | `0.0.0.0` | 对外监听地址 |
| `DATA_DIR` | 源码运行 `./data`；镜像 `/data` | 数据目录：`config.json`、`sources.json`、`imported.json`、`users.json`、`logs/`、`sources/`、`scripts/` |
| `LX_SOURCE_DIR` | `<DATA_DIR>/sources` | 桥接音源脚本目录（灌入落点） |
| `LX_SOURCE_FILE` | 空 | 额外加载一个指定脚本（只读，不计入可管理脚本列表） |
| `SUBSONIC_USER` | `trackferry` | Subsonic 用户名（首次启动建立账号后以账号文件为准） |
| `SUBSONIC_PASSWORD` | `trackferry` | Subsonic 初始密码，**务必修改**；首次启动后保存为哈希，可用 `node cli.mjs set-password` 或调试台改密 |
| `ACCOUNT_FILE` | `<LX_SOURCE_DIR>/.lxbridge-account.json` | Subsonic 账号文件路径（用户名 + 密码哈希，0600 权限） |
| `ENABLED_SOURCES` | 空（自动全部） | 逗号分隔，限定桥接启用的平台：`kw,kg,tx,wy,mg` |
| `MAX_QUALITY` | `320k` | 桥接取链最高音质：`128k` / `320k` / `flac` / `flac24bit` |
| `SEARCH_TIMEOUT_MS` | `3500` | Subsonic 搜索总预算 |
| `REQUEST_TIMEOUT_MS` | `8000` | 单平台搜索请求超时 |
| `RESOLVE_TIMEOUT_MS` | `3000` | 单脚本取链超时（多脚本并行对冲） |
| `LX_INIT_TIMEOUT_MS` | `10000` | 脚本初始化超时 |
| `SEARCH_CACHE_TTL_MS` / `URL_CACHE_TTL_MS` | `300000` / `120000` | 搜索 / 直链缓存 |
| `NETEASE_COOKIE` | 空 | 可选，网易云搜索 Cookie |
| `DEBUG_UI` | `1` | `0` 关闭 `/debug` |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `BRIDGE_MOCK_SEARCH` | `0` | `1` 时搜索返回模拟数据，仅用于自测 |
| `TZ` / `TIMEZONE` | `Asia/Shanghai` | 日志时区 |

工作台侧的 GitHub Token、仓库清单、采集策略、代理/镜像、定时任务、AI 复检、工作台登录用户等都在 Web 页面配置，持久化在 `DATA_DIR`。

---

## 合并后新增了什么

### 1. 原生 `subsonic` 平台适配器（`src/core/services/subsonic.js`）

- 把内置桥接当作普通「服务平台账号」参与猎手全部既有逻辑：校验、列表、上传、删除、启停、平台级禁用、同名裁决、状态迁移、健康巡检、定时流水线。
- 首次启动自动播种账号 `内置 Subsonic 桥接`（`type: "subsonic"`，`builtin: true`，参与批量灌入），**无需填写密码**：适配器通过同机回环 + 进程内随机令牌访问桥接控制接口，令牌不落盘；即使在调试台修改了 Subsonic 密码也不会失联。
- 仍可在设置页新增外部 `subsonic` 账号，填另一个 lx-harbor / lx-subsonic-bridge 的地址和 Subsonic 用户名密码即可远程灌入。
- 桥接按文件名存脚本，适配器把 `@name` 转成安全文件名；同名不同内容的脚本自动追加内容哈希后缀并存，**不修改脚本正文**，也不会因重名拒绝。

### 2. 桥接侧脚本控制能力（`src/bridge/source-manager.mjs` + `control-api.mjs`）

- 统一管理脚本的新增（内容 / URL）、删除、启用/停用、平台级停用，调试台与猎手共用同一份实现。
- 桥接运行时 `LxRuntime` 按 `enabled` 与 `disabledSources` 过滤能力面：停用脚本或某平台后立即不再参与取链，`/health` 的 `enabledSources` 同步变化。
- 状态持久化在 `<LX_SOURCE_DIR>/.lxhb-control.json`，重启后保持。
- 控制接口：
  - `GET /_lxharbor/v1/ping`
  - `GET /_lxharbor/v1/sources`
  - `POST /_lxharbor/v1/sources/upload` `{filename, content, overwrite?}`
  - `POST /_lxharbor/v1/sources/import` `{url, filename?}`
  - `POST /_lxharbor/v1/sources/delete` `{id}`
  - `POST /_lxharbor/v1/sources/toggle` `{id, enabled}`
  - `POST /_lxharbor/v1/sources/platforms` `{id, disabledSources}`

### 3. 统一入口与单端口（`server.mjs`）

- 桥接运行时（ESM）与猎手内核（CommonJS）在同一 Node 进程内运行；猎手内核只监听 `127.0.0.1` 的随机端口，由统一入口反向代理，不额外暴露端口。
- `/`、`/api/*` 走工作台；`/rest/*`、`/mock/*` 走桥接；`/debug` 走调试台；`/_lxharbor/v1/*` 走控制接口；`/health` 汇总。
- 新增 `POST /api/auto-pipeline`（需管理员）与界面「一键全流程」按钮，直接复用猎手定时任务的同一套 `runAutoPipeline()`，不另造规则。

### 4. 更贴近容器化部署

- 单镜像、非 root（`node`）、零运行时依赖、内置 `HEALTHCHECK`；Compose 给出只读根文件系统、`cap_drop: ALL`、`no-new-privileges` 基线。
- Dockerfile 不包含任何第三方音源脚本，也不包含 `data/`。

---

## 工作方式与继承的规则

### 采集

- 仓库种子、社区精选订阅（`zlyon/lx-hunter-market`）、关键词搜索发现、站外分发源、第三方采集站全部保留，可在「采集源」页增删/禁用。
- 扫描文件树里的 `.js` 与 Releases 压缩包；按 blob sha / 资产标识判重增量跳过；内容变化标「有更新」并重置检测结果。
- 默认「只收最新版」：同组只保留版本最高者。

### 沙箱检测

- 检测使用猎手的子进程沙箱（`fork` + 子进程 + Node `--permission` 只读白名单 + VM + 出站/调用配额），在真实网络下调用脚本的 `musicUrl` 动作拿链并校验，不是静态关键字判断。
- 支持快速检测（首个平台可用即通过）与深度检测（逐平台 + 时延/音质档打分）。
- 混淆/恶意指纹隔离、重复内容/同名旧版去重、接口域名探活、回归守门等规则原样保留。

### 灌入与同名裁决

- 同名同内容不重传；本地全挂不替换；服务端可用平台更多保留服务端；版本高者胜；平台零交集改名并存；有交集删旧装新；信息不足按开关兜底。
- 对 Subsonic 桥接：因为按文件名存储且支持同名并存，正常批量灌入不会触发「重名已存在」；只有显式替换时才先删旧再传新。删旧装新失败时，桥接没有 lxserver 那样的回收站，但适配器会在删除后上传失败时如实报告；建议保留默认「自动替换」规则并依赖检测结果。
- 灌入后默认启用（账号级 `enableAfterImport` 可关；内置账号默认开启）。

### 桥接运行时

- 从 `lx-subsonic-bridge` 原样继承：LX 自定义源 API 兼容层（`globalThis.lx`）、五平台（`kw/kg/tx/wy/mg`）搜索实现、歌曲/专辑/歌手 ID 映射与持久化、直链缓存、多脚本并行取链与冷却、封面代理、歌词接口、音频代理与 Range 透传。
- Subsonic 接口：`ping`、`getLicense`、`getOpenSubsonicExtensions`、`getUser`、`search3`、`getAlbum`、`getArtist`、`getSong`、`stream`、`getCoverArt`、`getLyricsBySongId` 等（完整列表见 `src/bridge/subsonic-api.mjs`）。
- 新增按脚本的启停与平台级开关状态，存储在 `sources/.lxhb-control.json`。

---

## 目录结构

```
lx-harbor/
├── server.mjs                    # 统一入口：单进程单端口，挂载桥接 + 代理猎手内核
├── cli.mjs                       # 重置码 / 改密 / 查看用户名
├── src/
│   ├── server/web.js             # 猎手 Web 服务端（原 lx-hunter）
│   ├── core/                     # 采集 / 沙箱检测 / 裁决 / 灌入 / 巡检（原 lx-hunter）
│   │   └── services/
│   │       ├── subsonic.js       # ★ 新增：Subsonic 桥接适配器
│   │       └── ...               # lxserver / geelonn / songloft / musicsync（保留）
│   ├── renderer/                 # 工作台前端（原 lx-hunter，新增一键全流程与 Subsonic 账号）
│   └── bridge/                   # ★ 由 lx-subsonic-bridge 的 src/ 迁入
│       ├── lx-runtime.mjs        # 落雪音源运行时（新增 enabled/disabledSources 过滤）
│       ├── source-manager.mjs    # ★ 新增：脚本统一管理（调试台/控制接口共用）
│       ├── control-api.mjs       # ★ 新增：/_lxharbor/v1/* 控制接口
│       ├── debug-ui.mjs / .html  # 调试台
│       ├── subsonic-api.mjs      # Subsonic 接口与音频代理
│       ├── bridge-service.mjs    # 搜索/详情/取链/缓存
│       └── search/               # 平台搜索实现
├── test/
│   ├── bridge/                   # 桥接端到端测试（已适配统一入口）
│   └── harbor.test.mjs           # ★ 新增：统一服务集成测试
├── tests/                        # 原 lx-hunter 测试套件（131 个文件）
├── Dockerfile / docker-compose.yml
├── .github/workflows/docker-publish.yml  # 测试 → 多架构构建 → 推送 GHCR → 拉取镜像冒烟
├── docs/licenses/                # 两个上游的原始许可证
├── LICENSE                       # GPL-3.0（本项目衍生自 GPL 的 lx-hunter）
└── NOTICE
```

---

## 测试与验证

```bash
node test/bridge/bridge.test.mjs      # 桥接端到端（统一入口下）：Subsonic 鉴权/搜索/取流/Range/调试台/脚本管理/改密
node test/harbor.test.mjs             # 统一服务集成：内置账号、跨入口、上传/启停/平台开关、重启持久化、删除、一键全流程
node test/trackferry.test.mjs         # TrackFerry 兼容性深度测试：鉴权/短 ID 与重启/试听重取/音质降级/换源兜底/并发中断/访问日志
node test/run-all.mjs                 # 以上三项（约 1 分钟）
node tests/tools/run-tests.js         # 原 lx-hunter 的 131 个测试（纯 Node，本机全量约 12 分钟）
npm test                              # = test/run-all.mjs && tests/tools/run-tests.js
```

### 深入验证记录（2026-12-31，TrackFerry 专项）

> 所有真实验证都使用独立临时数据目录与服务端口，不进入仓库或镜像。

- **真实采集 → 沙箱真实取链 → 自动灌入**（统一服务，10 个启用仓库含 `guoyue2010/lxmusic-`，`crawlLatestOnly`、每仓上限 18、并发 4、快速检测）：
  - 采集新增 **133 条**；检测共 102 条（非音源 18、疑似依赖内联 13、重度混淆隔离 12），沙箱真实取链后 **可用 37 条**；
  - 灌入计划 32 条：**成功 25 条**，下载失败 3 条，同名/旧版跳过 4 条，灌入前混淆闸门拒绝 5 条；桥接立即可用脚本 **25 个**，`enabledSources: kw,kg,tx,wy,mg`。
- **真实音源 TrackFerry 协议实测**（`u=trackferry`、`t+s` 令牌、`c=TrackFerry`、`f=json`）：
  - `search3` 5 组中英文查询（晴天 / 告白气球 / Taylor Swift / 七里香 / 稻香）：全部 `ok`，每组 15 首 + 专辑/艺人，耗时 **703–814ms**（远低于 TrackFerry 约 4.2s 的搜索预算）；歌曲全部为短 ID（最长 **15 字符**），字段完整（0 条缺字段）；
  - `stream` 4 首不同平台/歌曲带 `Range: bytes=0-65535`：**4/4 HTTP 206**、`audio/mpeg`、64KB、`ID3` 起始；其中《晴天 - 周杰伦》完整取流 `HTTP 200`、**10,792,943 字节**且与 `Content-Length` 一致；`HEAD` 返回 200 / 10,792,943 / 空响应体；
  - `getCoverArt` 3/3 返回真实图片（`image/jpg`，119KB–951KB）；`getLyricsBySongId` 返回同步歌词（63 行，毫秒时间轴）；`getSong` ok；同曲重新搜索得到相同短 ID；
  - 3 路并发 Range 取流全部 206（合计约 60ms）；
  - 重启服务（同数据目录、`MAX_QUALITY=flac`）后：旧短 ID 的 `getSong` / `stream` 仍成功（`.lxbridge-ids.json` 生效），重新搜索仍是同一 ID；`format=flac` 日志记录为 `wy·flac`（确实向脚本索取无损音质），但该脚本实际返回 `audio/mpeg`——符合「桥接不转码、以脚本返回为准」的约定，要得到真无损需音源本身支持；
  - 逐接口访问日志生效（`接口 search3 · 200 · 814ms ← 127.0.0.1`、`接口 stream · 206 ...`），播放日志带 `客户端 TrackFerry @ 127.0.0.1`。
- **TrackFerry 专项确定性深度测试**（`test/trackferry.test.mjs`，不依赖外网/真实脚本，CI 稳定运行）：覆盖 t/s、p、p=enc:hex 鉴权与错误码 40；100 首 search3 与字段；短 ID；206 分片 / 200 完整 / HEAD；试听片段→同源重取；持续试听片段 502；320k 失败降 128k；JSON 假音频防护；脚本永不返回时 2.4 秒内超时 502；4 路并发与客户端中断恢复；重启后旧 ID 可播；跨平台同曲换源；`/rest` 访问日志、客户端标识与 flac/降级音质日志。
  - 测试同时记录了上游既有行为（非合并引入）：直链缓存 120 秒内先播放 320k、再请求 `format=flac` 会复用已缓存的 320k 直链；非音频短响应在失败原因中可能显示为“试听片段 0.0MB”（诊断文案瑕疵，仍会被拒绝并返回 502）。
- **自动化测试**：
  - `test/bridge/bridge.test.mjs`：**ALL TESTS PASSED**；
  - `test/harbor.test.mjs`：**HARBOR INTEGRATION TESTS PASSED**；
  - `test/trackferry.test.mjs`：**TRACKFERRY COMPAT TESTS PASSED**；
  - 原 `lx-hunter` 的 131 个测试：**120 通过 / 11 失败**。这 11 项全部在未修改的 `lx-hunter` 基线（本机 Windows + Node 22）上逐项复现，与合并改动无关：其中 10 项是上游测试期望值滞后 / 依赖 Electron 打包配置 / 依赖 Linux 路径，第 11 项 `sandbox-permission` 是 Windows 上 Node 权限模型的报错文案 / 退出码与测试期望不符（平台差异）。合并改动曾引入的 5 项测试偏差已全部修正并通过。
- **Docker 镜像**：GitHub Actions 在 `ubuntu-latest` 上先跑 `bridge.test.mjs`、`harbor.test.mjs` 与 `trackferry.test.mjs`，再构建 `linux/amd64` + `linux/arm64` 镜像推送 GHCR，随后拉取已发布镜像，以**只读根文件系统、非 root、cap-drop ALL、no-new-privileges** 运行冒烟（`/health`、工作台页面、`/api/health`、`/debug` 与 `/_lxharbor/v1/ping` 鉴权、上传脚本后 5 平台可用、Subsonic `ping`）。
- **拉取镜像**：`docker pull ghcr.io/yunhair/lx-harbor:latest`（同时提供版本标签 `1.0.0` / `1.0` 与提交标签 `sha-<短SHA>`）。

---

## 与上游的关系 / 许可

- 采集、检测、裁决、灌入与工作台前端来自 **[zues0077/lx-hunter](https://github.com/zues0077/lx-hunter)**（GPL-3.0-or-later）。
- Subsonic 桥接运行时、搜索实现、调试台来自 **[NoJx98/lx-subsonic-bridge](https://github.com/NoJx98/lx-subsonic-bridge)**（MIT）。
- 本项目 `lx-harbor` 是两者合并后的衍生作品。由于包含 GPL-3.0-or-later 代码，整体以 **GPL-3.0-or-later** 发布；上游原始许可证保留在 `docs/licenses/`，归属与修改说明见 `NOTICE`。
- 本项目与运行镜像**不包含、不分发任何第三方洛雪音源脚本**；`tests/fixtures/` 下的少量 `.js` 是上游 `lx-hunter` 测试套件自带的单元测试夹具（仅供 `npm test` 做解析/去重/裁决回归，不参与运行，也不进入镜像）。采集到的脚本由使用者自行选择、验证与使用；请遵守所在地区法律、音乐平台条款与脚本作者许可。GitHub 采集功能仅用于获取公开仓库中的脚本文件，使用者需自行承担合规责任。
- 上游仓库中的 PC 桌面版（Electron 打包）不在本合并项目内；本仓库专注 Docker/Web 统一服务。

---

## 安全提示

- 务必修改默认 `SUBSONIC_PASSWORD`；不要把 `.env`、`data/` 或含凭据的 `config.json` 提交到 Git。
- 调试台会返回当前 Subsonic 临时令牌给已登录的浏览器，Docker 部署请只在可信局域网使用，或设置 `DEBUG_UI=0` 关闭后仅保留 Subsonic 接口（此时仍可通过 Web 工作台灌入，因为控制接口与调试台相互独立）。
- 工作台账号与 Subsonic 账号是两套独立体系：前者用于 `/` 和 `/api/*`，后者用于 `/rest/*` 与 `/debug`。
- 内置桥接控制接口只允许同机回环请求携带进程内随机令牌，或通过 HTTP Basic 认证；令牌不写盘、不进入镜像。
- 不要把不可信音源脚本直接放在裸机 `node server.mjs` 上长期运行；请使用容器隔离，并保持镜像/依赖更新。
