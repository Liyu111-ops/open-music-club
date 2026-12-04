# Open Music Club

Open Music Club 是面向受控成员、部署在公网 HTTPS 环境中的音乐共享与播放项目。成员需提交访问申请并经管理员审核，不开放自由注册。

项目包含两类音乐来源，在存储、数据库实体、API 命名空间和来源标识上保持独立：

- 网易云接口音乐：通过 `vendor/api-enhanced` 白名单访问 `/api/netease/*`。
- 用户上传的本地音乐：SQLite 元数据 + `storage/` 文件，经受保护的 `/api/local/*` 播放和下载。

前端只使用统一 Track、一个播放队列和一个 Audio，不把两类源数据混存。网易云接入不提供网易云评论、排行榜、推荐、FM、直播等扩展功能，也不以绕过版权或 VIP 限制为目标；网易云解灰默认关闭。

## 技术栈

- 后端：Node.js 26.13.0（`.node-version`）、Express 5、SQLite（better-sqlite3）；生产环境另需 Redis。
- 前端：TypeScript、React 19、React Router 和 Vite 7，配合 Three.js 档案墙、Motion 及 Radix Slider。
- 认证：邮箱密码、Session、TOTP 2FA、一次性恢复码、设置改密和邮件找回密码；管理员在公网开放前必须启用 2FA。
- 包管理：pnpm 12.3.4（`package.json` 的 `packageManager` 锁定）；不要用 npm 或 yarn 修改依赖。

## 本地运行

开发、CI 和未来生产后端统一使用 `.node-version` 中的精确 Node 版本及 `packageManager` 中的 pnpm 版本。先安装对应工具，并初始化子模块：

```bash
git submodule update --init --recursive
pnpm install --frozen-lockfile
pnpm db:init
pnpm dev
```

- 前端开发地址为 `http://127.0.0.1:5173/`，API 默认监听 `http://127.0.0.1:3000`。
- 首次使用从 `.env.example` 复制为受保护的 `.env`，填入独立随机密钥；不要提交真实配置。缺少邮件或加密配置时，申请、审批、补发和激活接口返回 503，不会降级放行。
- 仅本地开发允许 HTTP；公网必须使用 HTTPS，Node 只监听回环地址或受保护网络。

## 网易云账号配置

网站账号与网易云账号独立。缺省 `anonymous` 使用游客身份；推荐管理员扫码接入全站共用账号。不要在模板、代码、Git、浏览器存储或聊天中填写真实密码、Cookie 或加密密钥；真实 `.env` 只供服务账号读取，例如权限设为 `600`。

### 管理员扫码（当前加密保存）

在受保护的真实 `.env` 中设置后重启后端：

```dotenv
NETEASE_AUTH_MODE=qrcode
NETEASE_SESSION_STORAGE=encrypted
NETEASE_SESSION_ENCRYPTION_KEY=填写独立的32字节标准Base64密钥
```

本地生成密钥的命令见 `.env.example`；不要与 Session Secret 或 TOTP 密钥共用。扫码模式不使用 `NETEASE_PHONE`、`NETEASE_PASSWORD`，可从真实配置删除这两项。以网站管理员身份打开「设置 → 账号与安全 → 管理网易云账号」，点击扫码登录，用官方网易云音乐 App 扫码并确认。普通成员没有此入口，后端也拒绝其管理请求；网站原有管理员2FA策略继续生效。

- 登录成功后所有已获网站权限的成员共用该网易云身份。Cookie只留在后端，数据库 `netease_session` 的单行凭据使用 AES-256-GCM 加密；重启后可恢复，不依赖浏览器或网易云密码。
- 二维码在本站最多保留三分钟，绑定发起管理员的具体网站 Session；每三秒查询一次状态，不并发轮询。关闭面板、切换设置分类或HTTP连接中断会取消当前扫码；旧二维码、旧网站会话、迟到响应不能激活或覆盖新身份。
- 「退出网易云登录态（全站）」清除本站内存及保存的凭据，不退出网站账号或手机 App。退出失败不会显示成功。密钥更换/损坏时不会降级保存明文；可检查密钥，或退出本站网易云登录态并重新扫码。
- 状态面板表示本站是否已加载凭据，不持续探测上游有效性。网易云业务请求遇到失效/验证/风控时会清除当前登录态，需要管理员重新扫码；旧账号的迟到请求不会清除后来连接的新账号。
- 接口库不支持用现有 `/login/refresh` 刷新二维码登录 Cookie，本功能不自动刷新或重登，也不绕过验证码/风控。真实扫码成功率和会员歌曲权限仍需真实环境确认。

### 课堂演示（仅内存）

演示部署时改为：

```dotenv
NETEASE_AUTH_MODE=qrcode
NETEASE_SESSION_STORAGE=memory
NETEASE_SESSION_ENCRYPTION_KEY=
```

此模式不会持久化新Cookie；启动时删除已有加密登录态行，必须重新扫码。后端重启后登录态丢失，网站账号、音乐数据和Session不受此切换影响。不提供明文Cookie文件模式。

### 手机号模式与共用边界

仍兼容 `NETEASE_AUTH_MODE=phone`，并从 `NETEASE_PHONE`、`NETEASE_COUNTRY_CODE`（缺省86）、`NETEASE_PASSWORD` 读取凭据。密码含 `#` 或空格时用引号保留原值；它与网站成员密码、管理员密码独立。手机号模式每进程启动只尝试一次登录、只在内存保留Cookie，失败不降级匿名，不自动重登。不要反复重启碰撞验证码；当前真实环境已观察到上游 `-462`，不能把配置校验通过当作登录成功。

两种账号模式都不提供公开的网易云密码登录入口，不接入下载接口，不把 `NETEASE_COOKIE` 当作配置入口。第三方请求由独立工作线程承载，其原始stdout/stderr被消费丢弃，防止Cookie或内部错误写入日志；硬超时会终止线程并拒绝后续请求，需要人工处理后重启服务。不修改vendor、不新增HTTP服务或依赖。

## 主要功能

- React 工作区以 `/library`、`/user` 和 `/footprint` 提供音乐库、用户页及音乐足迹。上传位于 `/user/uploads/new`，管理员审核位于 `/admin/applications`。登录后跨页复用同一播放器和队列，Three.js 档案墙由音乐库页面托管。激活、邮箱验证和密码重设使用独立路由。
- 好友管理位于「用户 → 好友」。成员通过邮箱发送好友请求，可查看收到和发出的请求、接受或拒绝、撤回待处理请求及解除好友关系。服务端入口为 `/api/me/friends`。
- 「一起听」位于展开播放器的三点菜单。房主创建房间并分享邀请链接，成员确认加入后跟随播放；每房最多 5 人，房间随服务重启结束。浏览器优先通过 WebRTC 数据通道同步播放状态，直连失败时使用 SSE 兜底。同一首歌由成员各自通过既有音源接口播放，个人队列与临时房间队列分别维护，房间开播只计入房主的播放记录和足迹。邀请页为 `/listen-together`，服务端入口为 `/api/listening-rooms`。
- 音乐足迹记录成功开播的快照，支持查看个人时间轴和里程碑、写随笔及制作回忆卡片。主动分享后，卡片可在成员广场被已登录成员浏览、点赞和评论。服务端入口为 `/api/footprint`。[音乐足迹功能说明](docs/music-footprint-integration.md)
- 共用弹窗沿用原生 `dialog`，统一进入、退出及遮罩动效，遵循系统「减少动态效果」设置。[前端架构与开发指南](docs/frontend-architecture.md)

## 像素小人工坊

像素小人工坊入口位于「用户 → 像素工坊」，配色与基础换装流程沿用 zyr 原版，布局按本站用户页适配：六类部件并列选择与清除、八套渐变调色板、四套肤色，自动换装点击风格预设即可生成搭配，支持部件锁定、保持当前主题及最近六个生成方案套用；形象库支持保存、套用、设为当前和二次点击确认删除。最多保存 50 个形象，使用本站登录会话按账号隔离；退出或重新登录后旧工坊上下文失效，返回标签页时在后台核验会话，同一会话保留页面、草稿及历史，仅身份变化或登录失效时清理旧状态。草稿与搭配历史仅保存在组件内存，离开工坊后清理；当前工坊形象不自动替换站内头像。照片定制、音频分析和识曲尚未接入。

工坊以懒加载的 React 功能模块挂载在用户页，样式按容器宽度适配。形象保存、重命名、设为当前和删除由本站 `/api/avatar-studio` 管理。图案、色板和预设的来源见[开源协议与基础开源项目](#开源协议与基础开源项目)。

用户页布局中，调色板与肤色色块位于左侧形象下方，右侧当前穿搭与形象顶部对齐；正常界面不展示连接状态和隐私说明。“我的形象”保留一处标题与数量，卡片支持套用、设为当前及删除；不提供重复的刷新或保存当前形象按钮，返回标签页时只后台核验会话，不自动重建页面或覆盖编辑成果。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 同时启动 API 和前端开发服务 |
| `pnpm dev:api` / `pnpm dev:web` | 单独启动后端或前端 |
| `pnpm db:init` / `pnpm start` | 初始化数据库或启动 Express 服务 |
| `pnpm lint` | 前端 ESLint、分层和文件行数检查 |
| `pnpm format` / `pnpm format:check` | 格式化或只检查仓库规定的跟踪文件 |
| `pnpm build:web` | TypeScript 检查与前端生产构建 |
| `pnpm test` | 业务、安全与工程约束的单元/集成测试 |
| `pnpm test:all` | 本地完整单元/集成测试，包含图形与动效 |
| `pnpm test:visual:unit` | 手动运行图形与动效单元测试 |
| `pnpm test:coverage` | 后端 `src/**` 覆盖率，行/函数/分支/语句门槛均为 80% |
| `pnpm test:e2e` | 独立服务上的业务浏览器流程，不加载真实 3D 场景 |
| `pnpm test:e2e:visual` | 手动运行视觉、3D、入场及动效浏览器测试，不进入 CI |
| `pnpm verify:baseline` | 构建、业务单元/集成测试及覆盖率、业务浏览器验收；不重复安装或测试 |

运行前先执行 `pnpm install --frozen-lockfile` 和 `pnpm exec playwright install --only-shell chromium`；Linux 首次使用加上 `--with-deps`。`pnpm verify:baseline` 任一步失败都会返回非零退出码，不用重试掩盖失败。覆盖率步骤已执行全部业务单元/集成测试，无需再跑一次 `pnpm test`。

## 验收边界与报告

- 浏览器验收使用生产构建 `frontend/dist`，基础服务绑定 `127.0.0.1:4317`，真实 API 业务流程使用各自独立的回环端口、数据库、Session、邮箱产物及限流实例；SQLite 和音乐存储位于系统临时目录，不读取真实 `.env`、Redis、SMTP、网易云或用户数据。网易云上游和音频使用固定白名单响应与合成资源。
- 业务浏览器文件为普通 `*.spec.js`，统一使用 `business-test` 夹具，只在测试网络层替换场景模块；React 页面、真实 API 流程、音频、权限和数据断言保留。尺寸、颜色、入场镜头、帧和动效断言放在 `*.visual.spec.js`，由独立配置手动运行。新浏览器测试默认进入业务组；新增单元测试也默认进入业务门禁，纯图形测试需在 `tests/helpers/test-suites.cjs` 明确归组。
- CI 业务测试不证明真实 3D 渲染或视觉表现正确；修改图形时应手动运行 `pnpm test:visual:unit`、`pnpm test:e2e:visual` 并查看结果。不要用业务场景替身代替真实图形验收。
- 这些结果不能替代真实网易云账号/VIP、真实邮件送达、真实 HTTPS/反向代理/Redis 或公网部署验收。
- 覆盖率口径是后端 `src/**`，不是整个 React UI 覆盖率。
- 产物位于忽略目录：`artifacts/baseline/`（summary.json、日志）、`artifacts/e2e/`（业务结果、HTML 报告及失败诊断）和 `artifacts/visual/`（手动视觉结果）。CI 仅上传指定业务报告、安全报告及覆盖率，保留 14 天；不上传测试邮箱、数据库、Session、`.env`、真实上传文件或生产 trace。
- 常见问题：子模块未初始化会导致后端测试加载失败；首次浏览器验收需 `pnpm exec playwright install --only-shell chromium`（约 100 MB）；依赖安装重建 `node_modules` 时不要并行构建或测试；4317 端口被占用会直接失败，不复用开发服务器。本地可用 `OMC_E2E_PORT=4347 pnpm test:e2e` 指定其他基础端口，此变量仅用于测试配置，不影响生产服务；真实 API 流程各自使用的 4327～4336 端口也需要空闲。

## CI 与安全门禁

`.github/workflows/acceptance.yml` 在 PR、`main` 推送和手动触发时运行；功能分支推送不再与 PR 重复执行整套检查。固定 Ubuntu 24.04，Node 按 `.node-version`，pnpm 按 `packageManager`。只读仓库权限且不部署。`business` 作业递归检出子模块，只安装一次锁文件依赖及 Chromium，随后执行 lint、官方源安全审计和 `pnpm verify:baseline`：

```bash
pnpm audit --registry=https://registry.npmjs.org --audit-level=high --json
```

不使用 `continue-on-error` 或漏洞忽略列表。既有高危依赖未处理时，业务作业会失败；公网开放前必须修复或明确记录风险。最终 `merge-gate` 始终汇总 `business` 结果，仅 `success` 放行，失败、取消、跳过或缺失均返回非零退出码。仓库分支保护/Ruleset 应将必需状态检查设为 `merge-gate`，并启用通过 PR 合并；只添加工作流不会自动修改 GitHub 的远程保护设置。移除旧的 `acceptance`、`dependency-security` 必需项前应确认新的检查已在 PR 上实际运行。远程尚未运行的新配置不能视为已通过。

## 开源协议与基础开源项目

Open Music Club 自有代码采用 [MIT License](LICENSE)。以下子模块、组件和参考素材按各自来源及适用条款处理。根协议适用于项目有权授权的自有代码。

| 项目 | 本仓库中的用途与授权边界 |
| --- | --- |
| [NeteaseCloudMusicApiEnhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) / Binaryify | `vendor/api-enhanced/` 通过 [`.gitmodules`](.gitmodules) 指向[项目使用的子模块 Fork](https://github.com/kk0827-006X/api-enhanced.git)。子模块固定提交的 `package.json` 和 `LICENSE` 标明 MIT，许可保留 Binaryify 的版权声明。 |
| [React Bits](https://github.com/DavidHDev/react-bits/tree/1eeb6f105c68b964289d85dabbe84a1d551f3797/src/ts-default/Components/LineSidebar) | `frontend/src/shared/react/react-bits/` 及[来源说明](frontend/src/shared/react/react-bits/README.md)所列的关联移植文件适用 [MIT + Commons Clause License Condition v1.0](frontend/src/shared/react/react-bits/LICENSE.md)，Copyright (c) 2026 David Haz。组件可以作为网站或应用的组成部分使用。组件本身不得单独转售、再许可或独立再分发，包括以组件包或移植版的形式分发。这部分不包含在本项目的纯 MIT 授权范围内。 |
| [jy111-ctrl/zyr-open-music-club](https://github.com/jy111-ctrl/zyr-open-music-club/blob/17caadf9af51a6b5103752a461008b0f8e1ec5a2/studio/app.js) | 像素小人工坊参考 `17caadf9af51a6b5103752a461008b0f8e1ec5a2` 的 `studio/app.js` 中的静态像素图案、色板及同版本 `studio/views.js` 的预设。交互和 SVG 渲染按本站架构实现。当前仓库未记录该来源的许可证。 |
| `cxbcrj/open-music-club-wqh` | 音乐足迹接入来源为 `8145f62c8671521ba617a4eb3af73825588e2aa8` 根目录的 `music footprint` 接入包，回忆卡片另参考 `music footprint3` 的视觉设计。当前仓库记录了来源标识、版本及接入范围，未附上游链接或许可证。 [足迹接入说明](docs/music-footprint-integration.md) · [修改记录](docs/修改记录.md) |
| Rhine 档案墙与入场动效 | 保留原有场景、模型、选取交互和入场轨迹；两个目录各自的 [Rhine 许可证](frontend/src/rhine/LICENSE)及[动效许可证](frontend/src/rhine-motion/LICENSE)均载有 Copyright (c) 2026 LBEILC 和 MIT 条款。[前端架构说明](docs/frontend-architecture.md) |
| [Aceternity UI](https://ui.aceternity.com/registry/draggable-card-demo-2.json) | 歌单拖拽卡片和导航搜索输入分别参考 `draggable-card-demo-2` 和 `gooey-input-demo`，本站适配源码在 `frontend/src/shared/react/aceternity/`。仓库记录了注册源和改造范围，未随附对应上游许可证。 [前端架构说明](docs/frontend-architecture.md) · [注册配置](components.json) |

核心依赖包括 MIT 许可的 Express、better-sqlite3、bcrypt、Redis 客户端、otplib、React、React Router、Vite、Three.js、Radix Slider、Motion、Liquid Glass React 和 music-metadata，以及 Apache-2.0 许可的 TypeScript 与 Playwright。包名和版本范围见[根清单](package.json)和[前端清单](frontend/package.json)，具体分发条款以实际依赖版本随附的许可证为准。

## 文档

- [技术路线图](open-music-club-technical-roadmap.md) — 当前状态、功能边界、未完成事项与后续计划。
- [代码与协作规范](docs/coding-standards.md)
- [开源协议 (MIT)](LICENSE)
- [前端架构与开发指南](docs/frontend-architecture.md) — 目录、React 生命周期、音频/队列/主题契约。
- [申请审核与自动激活](docs/application-activation.md) — 申请、邮件配置、激活、接口与验收边界。
- [部署测试方案](docs/deployment-test-plan.md) — 海外 Nginx、国内 Express、WireGuard 方案（未部署）。
- [音乐足迹功能说明](docs/music-footprint-integration.md)
- [两步验证与密码恢复](docs/security/two-factor.md)
- [修改记录](docs/修改记录.md)

安全底线：公网 HTTPS、Secure/HttpOnly/SameSite Cookie、CSRF 与同源 CORS、分级限流、精确 `trust proxy`、上传校验与失败清理、错误和日志脱敏；数据库、Session、存储和内部端口不得直接暴露。
