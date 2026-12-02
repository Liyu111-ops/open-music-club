# 代码与协作规范

面向 Open Music Club 协作者。前端生命周期与依赖方向见[前端架构与开发指南](frontend-architecture.md)，账号安全和生产验收见[两步验证与密码恢复](security/two-factor.md)及[部署测试方案](deployment-test-plan.md)，授权范围见[开源协议](../LICENSE)及 [README 的第三方声明](../README.md#开源协议与基础开源项目)。

## 仓库结构与模块职责

| 路径 | 职责 |
| --- | --- |
| `src/server.js`、`src/app.js` | 前者启动和关闭服务，后者组装 Express、中间件、基础设施及路由 |
| `src/config/`、`src/db/` | 运行配置校验，SQLite 初始化、数据访问和约束 |
| `src/middleware/`、`src/routes/` | 通用鉴权、安全防护和上传检查，HTTP 参数、权限、响应及业务调用 |
| `src/services/` | 本地音乐、网易云封装、邮件、账号与房间等业务逻辑 |
| `frontend/src/main.ts`、`frontend/src/app/` | React 挂载、路由、登录会话和工作区编排 |
| `frontend/src/features/` | 按业务拆分认证、音乐库、播放器、队列、搜索、上传、用户、设置、足迹、像素工坊和一起听 |
| `frontend/src/services/`、`frontend/src/shared/` | HTTP、音频与其他服务适配，共享类型、工具和通用 UI |
| `frontend/src/graphics/`、`frontend/src/rhine/`、`frontend/src/rhine-motion/` | 档案墙图形宿主及业务适配、Three.js 场景和独立入场动效 |
| `frontend/src/styles/` | 分模块维护页面、组件和动效样式 |
| `tests/`、`scripts/` | 业务及工程约束测试、Playwright 场景及夹具，格式化、测试归组、验收等脚本 |
| `deploy/`、`docs/` | 部署示例配置，长期维护的开发、功能、安全和部署说明 |
| `vendor/api-enhanced/` | 网易云接口第三方 Git 子模块，由后端通过白名单和封装调用 |

## 架构与业务边界

- 网易云音乐 `/api/netease/*` 与用户上传音乐 `/api/local/*` 独立维护来源标识、源数据模型、存储和权限。上传的音乐文件进入 `storage/music/`，SQLite 保存元数据和路径，媒体由鉴权接口提供。前端归一为单一 `Track` 类型、单播放队列和单个 `Audio` 实例，持久化引用保留来源及来源 ID。
- 网站使用邮箱、密码和 Session。网易云账号由后端单独管理，默认关闭解灰。优先通过应用配置、白名单和服务封装接入接口，通常无需修改子模块。
- 新增业务接口默认要求完整登录，管理员接口额外检查 `admin` 权限，涉及个人对象时校验归属。公开申请、登录和激活等入口按各自流程校验。写接口使用全局 CSRF 和同源校验，并按风险使用业务限流，与全局限流配合。
- 后端自有业务使用 JavaScript、Node.js 和 Express。模块及文件沿用现有命名，例如后端 `*.routes.js`、`*.service.js`，前端 PascalCase React 组件和 `use-*` hook。按路由、服务、数据访问及界面职责拆分，复用现有契约。代码注释使用中文，重点解释业务约束、边界或取舍。

## 环境与代码质量门禁

- 按根目录 `.node-version` 的精确 Node.js 版本（当前 `26.13.0`）和根 `package.json` 的 `packageManager`（当前 `pnpm@12.3.4`）开发和验证。依赖安装用 `pnpm install --frozen-lockfile`，依赖变更只走 pnpm，禁止用 npm 或 Yarn 更新依赖或锁文件。
- `.prettierrc.json` 定义格式。`pnpm format` 写入，`pnpm format:check` 只检查，两者使用 `scripts/format.cjs` 的固定跟踪文件清单。Markdown、第三方许可证、锁文件和子模块都在该清单之外。
- `eslint.config.mjs` 配置前端 lint。`pnpm lint` 运行前端 ESLint 及分层、文件行数门禁。首次安装后运行 `pnpm hooks:install` 初始化 Husky 钩子。`.husky/pre-commit` 调用 `lint-staged --hide-unstaged`，格式化符合清单的暂存文件，对其中前端 TS/TSX 执行 ESLint，再检查文件行数、实际依赖图和 lint 约束。检查失败时修复后再提交。
- `tests/frontendFileSize.test.js` 检查 `frontend/src/features/` 和 `frontend/src/app/` 的 TS/TSX 文件，普通上限 400 行，空行和注释计入。`tests/fixtures/frontend-file-size.json` 逐文件记录既有超限上限，记录须与实际行数一致，禁止新增例外或提高既有上限。CI 比较 PR 基线或推送前提交。超限文件缩短后同步下调记录，文件删除或达到 400 行时移除例外。新增或重构时按页面、展示组件、状态 hook 或纯业务逻辑拆分，保留输入、路由及生命周期行为。
- 同一测试还要求 `features/user/` 文件最多 350 行，`Workspace.tsx` 最多 100 行，`App.tsx` 最多 80 行，`rhine/scene.ts` 最多 800 行并保留既定场景模块边界。

## 测试与验收门槛

| 命令 | 覆盖范围 |
| --- | --- |
| `pnpm test` | 业务、安全和工程约束的单元及集成测试 |
| `pnpm test:visual:unit` | 手动运行图形与动效单元测试 |
| `pnpm test:coverage` | 运行同一业务测试组，检查后端 `src/**` 的行、函数、分支和语句覆盖率，各至少 80% |
| `pnpm test:e2e` | 独立服务上的 Playwright 业务验收，使用无渲染的场景替身，保留认证、媒体及业务断言 |
| `pnpm test:e2e:visual` | 通过独立 Playwright 配置手动验收实际图形、入场与动效 |
| `pnpm verify:baseline` | 依次执行前端生产构建、业务测试及覆盖率、业务浏览器验收 |

- 新增单元或集成测试放在 `tests/` 根目录的 `*.test.js`，默认进入业务组。只有纯画面或动效测试才加入 `tests/helpers/test-suites.cjs` 的 `visualUnitFiles`。`pnpm test:all` 本地运行两组。
- `tests/e2e/` 中普通 `*.spec.js` 属于业务组，沿用 `business-test` 夹具。画面、颜色、尺寸、3D 和动效断言放入 `*.visual.spec.js`，与图形单元测试一样手动验收。业务门禁运行 `pnpm lint`、依赖安全审计及 `pnpm verify:baseline`。
- 本地验收使用隔离的账号、临时数据库、上传目录、Session 和测试邮箱。真实网易云账号及版权权限、邮件送达、HTTPS、反向代理、Redis 与公网部署，在目标环境另行验收。

## 安全检查

- 网站密码用 bcrypt 哈希。验证 TOTP 的启用、登录挑战、恢复码、重放和暴力尝试限制，管理员公网开放前必须启用 2FA。TOTP 密钥加密保存，恢复码只保存哈希。
- 生产使用 HTTPS，HTTP 只重定向。Session Cookie 使用 `Secure`、`HttpOnly` 和合适的 `SameSite`，登录和 2FA 成功后重新生成 Session ID。`trust proxy` 与实际代理跳数一致。校验同源 CORS、CSRF、基础安全响应头和与风险匹配的限流。
- 上传检查格式、MIME、签名、大小、数量和解析后的元数据，校验、数据库写入或删除事务失败时按流程清理文件。存储目录不可执行、不可静态访问，数据库和 Session Store 不直接暴露。
- 公网响应只返回可公开的错误信息及请求 ID，避免带出堆栈、内部路径、配置或上游原始错误。服务端日志也要脱敏。禁止提交真实 `.env`、数据库、Cookie、Session 凭据、TOTP 密钥、恢复码、用户上传文件和含真实数据的测试产物。

## Git 协作与文档入库

- 在独立功能分支开发，每轮聚焦一个可独立验收的变更。执行 Agent 按[项目协作规则](../AGENTS.md)使用独立 worktree，并按约定交付审查。
- 提交前审查 diff、核对范围和敏感文件，执行相关静态检查和测试，记录实际结果及未验收事项。新增或升级依赖须执行 pnpm 安全审计。通过 PR 合入 `main`，以 `merge-gate` 成功作为合并门槛。实际强制由 GitHub 分支保护或 Ruleset 配置，工作流只产生检查结果。
- 允许入库长期维护的架构、功能、部署、安全及协作规范文档，另保留项目入口、第三方许可证/说明和[修改记录](修改记录.md)。已有功能说明原位更新，新建 Markdown 须有明确的长期用途并经确认。修复与验收记录只在修改记录末尾简要追加。
- `*.local.md`、个人备忘、一次性草稿、审查报告和过程日志禁止入库。个人文档统一使用 `.local.md` 后缀，报告通过协作对话交付。
