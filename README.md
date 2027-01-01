# lx-harbor · 音源港湾

一体化音源服务：自动从 GitHub 搜集洛雪（LX Music）音源脚本，在沙箱里真实取链验证，把可用的批量灌入内置在线音源服务，供 **TrackFerry** 等 Subsonic / OpenSubsonic 客户端当作在线音源使用。采集、检测、灌入、在线播放、设置与日志都在同一个工作台里完成。

一个进程、一个端口（默认 `7970`）、一个 `/data` 数据目录，零 npm 运行时依赖。**镜像内不包含任何第三方音源脚本**，脚本由使用者运行时自行采集/灌入。

## 主要功能

- **自动采集**：内置 35 个 GitHub 仓库种子，叠加社区精选、可选关键词搜索发现、站外源/采集站；扫描仓库文件树与 Releases 压缩包，按内容指纹去重，默认只收最新版。
- **沙箱验证**：隔离子进程 + Node `--permission` 只读白名单 + VM + 出站配额，真实调用脚本取链并校验；支持快速/深度检测，自动识别混淆、恶意指纹与重复源。
- **批量灌入**：通过检测的脚本批量灌入灌入目标（默认内置在线音源，同时支持 lxserver / geelonn / songloft / musicsync 与外部 Subsonic）；同名按规则裁决，失败如实报告。
- **在线音源服务**：`/rest/*` 兼容 Subsonic / OpenSubsonic，针对 TrackFerry 做了稳定性适配（见下），也具备普通 Subsonic 服务能力（搜索、试听、歌词、封面、浏览）；随主服务启动、读取同一份音源，带 `/health` 健康检查；左侧栏底部「Subsonic设置」与「Subsonic调试」是工作台原生页面。
- **设置分区**：左侧「音源灌入设置」集中管理服务平台账号、访问登录、灌入规则（含每平台灌入总数上限：手动导入的音源优先、其余按评分从高到低依次灌入，达到上限停止）、健康巡检（可选「巡检删除音源后自动补源」：删完自动跑一次一键全流程向平台补充音源）、自动化总览（定时爬取 / 健康巡检 / AI 自动复检只读汇总并可直达）与数据搬家；顶部提供分区快捷导航，关联设置项互相直达，支持深色/浅色主题。
- **内置页面说明**：左侧导航底部「Subsonic设置」管理对外账号密码、最高音质、启用平台、搜索/取链超时、缓存 TTL、日志级别、网易云 Cookie 与清空缓存，改完点右上角「保存并生效」立即应用；「Subsonic调试」支持搜索测试、试听/下载、Subsonic API 控制台、在线音源脚本管理与实时日志。业务日志统一汇总到左侧「日志」页（在线音源日志以「在线音源」模块显示），逐请求明细留在「Subsonic调试」。
- **手机端自适应**：窄屏（≤960px）自动切换为顶部栏 + 抽屉式侧栏，卡片、表单、工具栏与表格自动重排或横向滚动，手机浏览器也能完整操作。
- **管理与自动化**：Web 工作台管理脚本启停、平台开关、巡检、追更；支持「一键全流程」（爬取 → 检测 → 灌入）及定时无人值守。定时爬取与定时巡检均支持「**cron 频率调度**」——界面用「频率下拉 + 填写」拼出调度（每天 / 每周几 / 每月几号 / 每 N 小时 / 每 N 分钟，高级可自定义表达式），无需手写 `* * * * *`，默认每天 02:00 开跑，失败另有退避重试（配额耗尽等重置、断网 5→15→30→60 分钟阶梯退避）。
- **容器友好**：主进程非 root、只读根文件系统、`cap_drop: ALL`、`no-new-privileges`、内置 `HEALTHCHECK`；入口脚本会自动修正挂载目录属主（`PUID`/`PGID`，默认 1000:1000）并降权；提供 amd64/arm64 多架构镜像。

## 快速开始

### Docker Compose（推荐）

```bash
git clone https://github.com/YunHair/lx-harbor.git
cd lx-harbor
cp .env.example .env          # 可选：改 HARBOR_PORT / PUID / PGID / MAX_QUALITY
mkdir -p data                  # 无需手动 chown：容器入口会自动把 data 交给 PUID:PGID（默认 1000:1000）
docker compose up -d
docker compose logs -f
```

打开 `http://<宿主机IP>:7970/`。

### docker run

```bash
docker run -d --name lx-harbor \
  -p 7970:7970 \
  -v lx-harbor-data:/data \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add DAC_OVERRIDE \
  --security-opt no-new-privileges:true \
  --restart unless-stopped \
  ghcr.io/yunhair/lx-harbor:latest
```

### 源码运行（仅建议开发/可信环境）

需要 Node.js ≥ 18.17（推荐 22），**无需 `npm install`**：

```bash
DATA_DIR=./data node server.mjs
```

### 验证

```bash
curl http://127.0.0.1:7970/health
curl "http://127.0.0.1:7970/rest/ping.view?u=trackferry&p=你的密码&v=1.16.1&c=test&f=json"
```

## 首次使用说明

1. **工作台账号**：打开 `http://<宿主机IP>:7970/`，按页面提示创建并登录工作台账号（`/` 与 `/api/*` 用这套账号，与 Subsonic 账号相互独立，首个注册用户为管理员）。
2. **配置 GitHub Token（可选，推荐）**：左侧「采集源」页 →「GitHub 爬取」→ GitHub Token，可把 API 配额从 60 次/小时提升到 5000 次/小时；同一页可调整仓库清单、搜索发现、代理/镜像与定时爬取。
3. **采集并灌入**：首次启动音源库为空。在「音源库」页点「一键全流程」，依次执行「增量爬取 → 沙箱真实取链检测 → 批量灌入内置在线音源」，首次需要数分钟，进度见日志页；完成后在「已灌入」页和左侧「Subsonic调试」可见脚本。
4. **设置内置 Subsonic 账号与桥接参数**：登录工作台后进入左侧「Subsonic设置」，在这里设置 TrackFerry 要用的用户名、密码、最高音质与启用平台（**不再使用 `SUBSONIC_USER` / `SUBSONIC_PASSWORD` 环境变量**）；展开「高级设置」还能改搜索总预算、请求/取链/初始化超时、直链/搜索缓存时长、日志级别与网易云 Cookie。首次启动默认账号密码均为 `trackferry`，请尽快修改；设置保存在 `sources/.lxbridge-settings.json`，重启后保持并优先于环境变量。
5. **连接 TrackFerry**：服务器地址填 `http://<宿主机IP>:7970`（**不要**带 `/rest`；若客户端只接受完整 API 地址则填 `http://<宿主机IP>:7970/rest`），用户名/密码填写上一步设置的内置 Subsonic 账号。连接信息卡片里有复制按钮。
6. **调试与健康检查**：左侧「Subsonic调试」页可直接搜索试听、校验是否整首与真实格式、下载当前曲目、发送 Subsonic API 请求、查看运行日志与取链失败统计、在线增删音源脚本、清空缓存；`/health` 可在「Subsonic设置」页刷新查看。原独立 `/debug` 页面已取消，访问 `/debug` 会 302 跳转到「Subsonic调试」。
7. **自动更新（默认关闭）**：内置仓库种子写死在镜像里，不会自动变化；升级镜像后可点「恢复默认仓库」补回新增种子。想要无人值守，在「采集源」页的「定时爬取」卡片里打开「启用定时爬取」和「爬取结束后自动灌入」，并可在「音源灌入设置 → 健康巡检」开启定时巡检。默认已开启的只有社区精选订阅与已入库脚本追更（按脚本 `updateUrl` 自动拉新版）。
8. **数据备份**：整个 `/data` 卷即全部状态；其中 `sources/.lxbridge-ids.json`（TrackFerry 短 ID 映射）、`sources/.lxbridge-account.json`（Subsonic 账号）与 `sources/.lxbridge-settings.json`（界面保存的桥接设置）请务必保留。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `7970` | 对外唯一端口：Web 工作台、Subsonic 接口、调试台都在这个端口 |
| `HOST` / `PUBLIC_HOST` | `0.0.0.0` | 监听地址 / 公开展示地址 |
| `DATA_DIR` | 源码 `./data`；镜像 `/data` | 数据目录（配置、音源库、脚本、账号等，**不含音频文件**）；用 `-v` 挂载，入口会自动修正属主后交给 `PUID`/`PGID` |
| `PUID` / `PGID` | `1000` / `1000` | 容器进程以该 UID/GID 运行；入口会把 `DATA_DIR` 属主修正为它。宿主机目录属主是其他用户时（如 1026）改这两个值即可 |
| `LX_SOURCE_DIR` | `<DATA_DIR>/sources` | 桥接音源脚本目录（默认跟随 `DATA_DIR`，一般不用单独设置） |
| `LX_SOURCE_FILE` | 空 | 额外只读加载一个指定脚本 |
| `ACCOUNT_FILE` | `<LX_SOURCE_DIR>/.lxbridge-account.json` | 内置 Subsonic 账号文件路径（账号在 Web 工作台左侧「Subsonic设置」里配置，不走环境变量；旧装已有的该文件继续生效） |
| `ENABLED_SOURCES` | 空（自动全部） | 限定桥接启用的平台，逗号分隔：`kw,kg,tx,wy,mg`（可在「Subsonic设置」页勾选，界面保存值优先） |
| `MAX_QUALITY` | `320k` | 取链最高音质：`128k` / `320k` / `flac` / `flac24bit`（界面里改过之后以 `sources/.lxbridge-settings.json` 为准） |
| `SEARCH_TIMEOUT_MS` | `3500` | Subsonic 搜索总预算（可在「Subsonic设置」页「高级设置」修改，下同） |
| `REQUEST_TIMEOUT_MS` | `8000` | 单平台搜索请求超时 |
| `RESOLVE_TIMEOUT_MS` | `3000` | 单脚本取链超时 |
| `LX_INIT_TIMEOUT_MS` | `10000` | 脚本初始化超时 |
| `SEARCH_CACHE_TTL_MS` / `URL_CACHE_TTL_MS` | `300000` / `120000` | 搜索 / 直链缓存 |
| `NETEASE_COOKIE` | 空 | 可选，网易云搜索 Cookie（可在「Subsonic设置」页「高级设置」填写或清除） |
| `DEBUG_UI` | `1` | 设 `0` 关闭 `/debug` 兼容跳转（左侧「Subsonic调试」始终可用，受工作台登录保护） |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error`（可在「Subsonic设置」页「高级设置」随时切换） |
| `BRIDGE_MOCK_SEARCH` | `0` | 设 `1` 返回模拟搜索结果，仅自测用（仅环境变量） |
| `TZ` / `TIMEZONE` | `Asia/Shanghai` | 日志时区 |

> 上表中可在界面修改的项，在左侧「Subsonic设置」页对应控件里改完立即生效并写入 `sources/.lxbridge-settings.json`，重启后保持；环境变量只作为该文件尚未保存该项时的默认值。`PORT` / `HOST` / `DATA_DIR` / `PUID` / `PGID` 等部署参数仍只能通过环境变量设置。

GitHub Token、仓库清单、采集与检测策略、代理/镜像、定时任务、AI 复检、工作台用户等都在 Web 界面配置，持久化在 `DATA_DIR`。

## TrackFerry 适配要点

在线音源服务内置了以下面向 TrackFerry 的稳定性适配：

- **短 ID + 持久化**：`search3` 返回的歌曲 ID 约 15 字符（如 `kw_xxxxxxxxxxxx`），完整信息存于 `sources/.lxbridge-ids.json`，服务重启后旧 ID 仍可播；迁移/备份请保留该文件。
- **搜索预算**：`SEARCH_TIMEOUT_MS` 默认 3500ms，低于 TrackFerry 约 4.2 秒等待上限，超时返回已有结果而不是报错。
- **音质映射**：`format=mp3&maxBitRate=320` 先请求 `320k`，失败再降 `128k`；`format=flac` 按 `MAX_QUALITY` 请求无损。服务不做转码，以脚本实际返回为准。
- **试听拦截与兜底**：小于整首 65% 且不短于 60 秒的片段判为试听；取链失败按「缓存直链 → 同源重取 → 同源其它音质 → 跨平台换源」兜底；连接 6 秒、无数据 60 秒超时。
- **歌词与日志**：`getLyricsBySongId` 返回带毫秒时间轴的同步歌词；`/rest/*` 逐接口记录访问日志，播放日志带 `客户端 TrackFerry @ IP`。
- **已知特性**：直链缓存有效期 120 秒内，同一首歌先播放 320k 再请求 `flac` 会复用缓存的 320k 直链；如需无损可清缓存（「Subsonic设置」页的「清空桥接缓存」或「Subsonic调试」页右上角「清空缓存」）或等缓存过期。

从 1.0.3 及更早版本或旧版独立桥接升级：把原 `sources/` 挂载为 `LX_SOURCE_DIR`（或复制到 `<DATA_DIR>/sources`），至少保留 `.lxbridge-ids.json` 与 `.lxbridge-account.json`；端口统一为 7970（可用 `PORT` 改回）；TrackFerry 地址改为 `http://<IP>:<PORT>`。**1.0.4 起账号不再从环境变量读取**：已有的 `.lxbridge-account.json` 会继续沿用，新装默认 `trackferry` / `trackferry`，请到左侧「Subsonic设置」里修改。

## 常见问题

- **启动报 `EACCES: permission denied, mkdir '/data/sources'`**：挂载目录属主不是容器运行用户。1.0.3 起入口脚本会自动 `chown` 挂载目录到 `PUID:PGID`（默认 1000:1000）再降权运行，一般无需手动处理；如果仍失败，通常是自定义了 `--user`、目录只读，或 compose 的 `cap_drop: ALL` 没有加回 `cap_add: [CHOWN, SETUID, SETGID, DAC_OVERRIDE]`。手动修复：`sudo chown -R 1000:1000 <宿主机挂载到 /data 的目录>`，或 `-e PUID=<目录uid> -e PGID=<目录gid>`；命名卷：`docker run --rm -v lx-harbor-data:/data node:22-alpine chown -R 1000:1000 /data`。
- **启动报 `Bind for 0.0.0.0:7970 failed: port is already allocated` 或 `EADDRINUSE`**：7970 已被别的容器/进程占用。用 `docker ps --filter publish=7970` 或 `ss -lntp | grep 7970` 找到并停掉，或改宿主机映射：compose 设 `HARBOR_PORT=7971`，`docker run` 改成 `-p 7971:7970`（容器内端口保持 7970）。
- **会不会缓存或保存音乐？** 不会。播放时桥接取得上游直链后把音频流直接转发给客户端（边取边播），**磁盘不落任何音频文件**；只在内存中做直链（120 秒）、搜索、封面、歌词的短时缓存，重启即清空。`/data` 只存配置、音源脚本、账号与短 ID 等状态，不会随听歌变大；日志输出到 stdout，交给 Docker 日志轮转。
- **音源多了之后内存占用高（500MB～1GB）正常吗？** 基本正常，主要来自**常驻的音源脚本实例**：每灌入/启用一个音源脚本，在线音源服务就会为它在进程内建一个独立的脚本沙箱（vm 上下文），脚本自身的数据、网络库与缓存都住在这个沙箱里，几十个脚本常驻轻松到几百 MB；V8 回收后通常也不把内存还给操作系统，所以容器看到的占用会维持在高位。可以做的优化：① 只灌入/启用真正在用的音源（「已灌入」页可停用脚本，停用后不参与搜索与播放）；② 给容器设 `mem_limit`（如 1g）并用 `docker stats` 观察；③ 搜索 / 直链 / 封面 / 歌词缓存都有条数与 TTL 上限，不是增长源头；日志类缓冲也有上限。后续版本计划支持「脚本闲置自动卸载、用到再加载」来进一步降低常驻占用。
- **想把数据放到别的目录**：`docker run -e DATA_DIR=/music -v /宿主机路径:/music ...` 即可，音源目录自动跟随为 `/music/sources`（镜像默认 `/data`）；入口脚本同样会自动修正该目录属主。

## 重要提醒

- **先改密码**：登录工作台后到左侧「Subsonic设置」把默认用户名/密码（`trackferry` / `trackferry`）改掉；不要把 `.env`、`data/` 或含凭据的 `config.json` 提交到 Git。
- **调试页只在内网用**：「Subsonic调试」会返回当前 Subsonic 临时令牌给已登录工作台的浏览器，公网部署请确认工作台账号安全或仅在可信网络开放；`/debug/api/*` 也支持 Subsonic 账号 Basic 认证，请先改掉默认密码。
- **资源占用**：实测空闲约 60 MB，日常常驻约 70–110 MB，检测阶段峰值约 0.5–0.6 GB（默认 8 并发检测子进程，每个约 50 MB，检测完回收）。建议容器加 `mem_limit: 768m`～`1g`，或在设置里调低检测并发（4 并发约需 400 MB 以内）。
- **定时任务默认关闭**：定时爬取、爬完自动灌入、定时巡检均默认关闭，需在「采集源 → 定时爬取」与「音源灌入设置 → 健康巡检」手动开启；容器需保持运行。开启巡检后，连续失效的音源会被自动停用（默认只停用不删除），可能减少 TrackFerry 可播放曲目。
- **接口入口**：`/` 与 `/api/*` 为工作台；`/rest/*` 为 Subsonic 接口；`/debug` 为兼容跳转（→ `/?view=subsonic-debug`）；`/_lxharbor/v1/*` 为内部控制接口（仅同机回环令牌或 Basic 认证）；`/health` 公开。只有一个对外端口。
- **安全边界**：桥接运行音源脚本使用进程内 `node:vm`（不是安全边界），请不要在没有容器隔离的裸机上长期运行不可信脚本；检测阶段另有子进程 + Node `--permission` 沙箱，但也不等同于完整虚拟机隔离。请保持镜像更新。
- **脚本与合规**：本项目及镜像不分发任何第三方音源脚本，也不含 `data/`；采集到的脚本由使用者自行选择、验证与使用，请遵守所在地区法律、音乐平台条款与脚本作者许可。
- **许可**：本项目衍生自 `lx-hunter`（GPL-3.0-or-later）与 `lx-subsonic-bridge`（MIT），整体以 **GPL-3.0-or-later** 发布。原始许可证见 `docs/licenses/`，归属与修改清单见 `NOTICE`。上游的 PC 桌面版（Electron）不在本项目范围内。

## 版本与镜像

- 版本号采用三段式 `主.次.修订`，**逢十进一**：`1.1.1` → … → `1.1.9` → `1.2.0` → … → `1.9.9` → `2.0.0` → `1.1.0` → … → `1.9.9` → `2.0.0`。
- 每次发布推送 GHCR 标签：`latest`、`1.1.1`、`1.1` 与 `sha-<短SHA>`（`{主}.{次}` 随版本滚动；旧版本标签保留）：`ghcr.io/yunhair/lx-harbor`。

## 测试

```bash
node test/bridge/bridge.test.mjs      # 桥接端到端：鉴权/搜索/取流/Range/调试台/脚本管理/改密
node test/harbor.test.mjs             # 统一服务集成：内置账号、灌入/启停/平台开关、重启持久化、一键全流程
node test/trackferry.test.mjs         # TrackFerry 兼容性专项：短 ID、试听重取、音质降级、换源兜底、并发、日志
node test/run-all.mjs                 # 以上三项（约 1 分钟）
npm test                              # run-all + 原 lx-hunter 测试套件
```

GitHub Actions 在每次推送 `main` 与版本标签时依次执行：上述三项测试 → 构建 `linux/amd64` + `linux/arm64` 镜像并推送 GHCR → 拉取已发布镜像做只读容器冒烟测试。
