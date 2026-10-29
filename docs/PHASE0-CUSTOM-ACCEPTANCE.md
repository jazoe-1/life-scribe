# life-scribe Phase 0 自定义验收口径

本文将 `F:\下载\life-scribe-phase0-tasks-v0.1.md` 映射到当前仓库，避免把 Phase 1 的云服务、真机、商店发布和真实供应商质量验收混入 Phase 0。

## 范围决定

- Phase 0 只验收本地开发、mock/provider adapter、Windows 桌面和可运行的移动 Web/模拟器路径。
- 云端部署、真实供应商凭据、真实支付、实体设备、应用商店、签名发布、EPUB 实体阅读器和系统打印属于后续阶段。
- 当前仓库的 `infra/compose.yaml` 是 Phase 0 基础设施入口；不重复创建 `phase0-scaffold/` 目录。若外部脚本要求该路径，应增加兼容 wrapper，而不是复制 compose 配置。
- 现有 `MemoryRepository`/加密文件仓库用于本地和测试；PostgreSQL 使用 Drizzle 适配器。Phase 0 必须补齐可重复的数据库初始化/迁移命令后，才能声称 T4.1 完成。

## T1–T10 映射

| Phase 0 任务 | 当前证据 | 状态 | 下一步/验收命令 |
|---|---|---|---|
| T1.1 monorepo | `apps/mobile`, `apps/desktop`, `apps/api`, `apps/worker`, `packages/*` 已存在 | 已实现 | `pnpm install`; `pnpm typecheck` |
| T1.2 工程规范 | Biome、Vitest、strict TypeScript 已运行；`pnpm lint` 已定义为格式与类型检查组合 | 已实现 | `pnpm lint` |
| T1.3 配置层 | `.env.example`、provider 配置和 feature flags 已存在 | 部分完成 | mock provider 仍通过本地协议 fixture 验收，不接真实密钥 |
| T2.1 本地设施 | `infra/compose.yaml` 有 Postgres、Redis、可选 MinIO、API/worker profiles；runtime checker 已通过 | 已通过 | `pnpm check:infra:runtime` |
| T2.2 runbook | `infra` 脚本已有 up/down/check，缺少统一 Makefile/runbook 入口 | 待补 | 增加 `docs/PHASE0-RUNBOOK.md` 或 Makefile wrapper |
| T2.3 日志/健康 | API `/health`、队列和脱敏日志已有；Postgres/Redis/API/worker health 与重启恢复已通过 | 已通过 | 保留 runtime artifact 作为证据 |
| T3.1 provider adapter | 平台、BYOK、本地端点和 mock fixture 已存在；真实 GLM/DeepSeek/Luna 不应作为 Phase 0 必需 | 基础完成 | mock 三路切换、错误码、请求记录和离线回归 |
| T3.2 路由/降级 | 服务端披露、超时、失败/不确定费用和本地降级已有 | 基础完成 | 为 mock provider 增加断网/超时/限流 fixtures |
| T3.3 用量账本 | provider/model/tokens/cost/task/request ID 和人工核对已有 | 基础完成 | 运行 billing tests；真实账单自动对账移出 Phase 0 |
| T3.4 生图/ASR | imageModel/visionModel、ASR 接口和 mock 路径已有 | 基础完成 | Phase 0 使用 mock；真实图像质量和供应商验收后置 |
| T3.5 测试预算 | 当前生产式预算 80% 警告/100% 暂停已有 | 需定口径 | Phase 0 mock 测试不得因真实账单阻塞；用显式 test fixture 额度，不关闭生产安全规则 |
| T4.1 schema/migrations | Drizzle adapter、`apps/api/src/migrations.ts` 和 `pnpm db:migrate` 已存在；隔离 Postgres 迁移已通过 | 已通过 | 迁移命令带启动重试，可重复执行 |
| T4.2 auth stub | bearer、enrollment、pairing、recovery、owner isolation 已有 | 已实现基础版 | Phase 0 使用本地 token，不接短信/邮箱/第三方身份 |
| T4.3 seed/reset/load | `pnpm seed:reset` 可重建受保护的本地 `data/server/vaults`，CSV ledger 已存在 | 基础完成 | 需要在发布前用一次独立临时目录验证 |
| T4.4 社区/来信 fixtures | 社区、来信、举报、屏蔽、运营审核 fixtures 已有 | 已实现基础版 | 把现有 API/core/sync tests 登记到 ledger |
| T5.1 回响 | opening、换页/换句、周限量、收藏/忽略/恢复已有 | 已实现基础版 | 保留本地可解释规则；公版文案池后置 |
| T5.2 采集 | 文本、照片、录音、待收好素材和恢复已有 | 已实现基础版 | Windows/Web 模拟采集回归；真机中断后置 |
| T5.3 书 | 章节、统计隐藏、双面画像和成书入口已有 | 已实现基础版 | Windows smoke + Web E2E |
| T5.4 助手 | 对话、工具卡、预览确认、包装上下文已有 | 已实现基础版 | assistant E2E 和 mock API |
| T6.1 社区 | 跨账户 feed、随机翻书、每日三页、周刊、审核、举报/屏蔽已有 | 已实现基础版 | 记录 6/7/8 项社区回归测试，正式运营后置 |
| T6.2 来信 | 1:1 回合、提醒、归档、举报/屏蔽、运营处理和邮册已有 | 已实现基础版 | 记录 letters API/sync/core 回归；正式通知后置 |
| T6.3 隐去/分享 | L1–L4、AI 标识、照片隔离、撤回和来信开关已有 | 已实现基础版 | share E2E、公开字段隔离测试 |
| T6.4 分享卡 | PNG、二维码、3:4、匿名和多卡 ZIP 已有 | 已实现基础版 | export/share E2E |
| T7.1 双面画像 | 真实/想象画像、批次、复核、年度聚合已有 | 已实现基础版 | mock 质量回归；真实模型后置 |
| T7.2 记忆 | 查看、编辑、删除、清空和“照旧”已有 | 已实现基础版 | memory/controller tests |
| T7.3 自动化 | 日页自动整理、Wi-Fi/充电、预算、披露和费用边界已有 | 已实现基础版 | ADR 0007 明确不自动生成分享/画像/插画 |
| T7.4 通知/封存 | 排期、封存、声音/震动、Web/Expo 投递和 onlyWhenContent 已有 | 已实现基础版 | 锁屏/后台真实调度后置 |
| T8.1 macOS | Tauri 配置存在，当前环境无法运行 macOS | 外部阻塞 | macOS runner 上构建 unsigned 包 |
| T8.2 Windows | Windows Tauri smoke、NSIS 产物和原生存储测试已有 | 已通过 | `pnpm test:desktop:smoke`; `pnpm build:desktop` |
| T8.3 打印/文件对话框 | Windows smoke 有预览和权限边界，导出 E2E 已通过 | 部分完成 | 系统打印对话框真实验收后置 |
| T9.1 内容安全 | 隐私检查、举报/屏蔽和运营审核已有；内容分级/悲伤过滤枚举未在 PRD 定义 | 部分完成 | Phase 0 只验收既有隐私/审核规则，危机策略后置 |
| T9.2 安全评测集 | 有大量协议/回归 fixtures，无 100–200 条正式安全语料 | 待定义 | 需要确定样本集来源、通过率和危机资源文案 |
| T9.3 PDF | PDF 导出、截图和结构验证已有 | 基础完成 | 系统打印/保存对话框后置 |
| T10.1 ledger | 当前无 `config/test-ledger.csv` | 待补 | 新建 ledger，禁止伪造 commit 记录 |
| T10.2 smoke | Vitest 278/278、Playwright 72/72、桌面 smoke/native/storage、Windows NSIS 构建均已运行 | 已通过 | Docker runtime 和 macOS 仍按 blocker 记录 |
| T10.3 Phase 0 report | `docs/PHASE0-REPORT-2026-10-28.md` 已按 T1–T10 汇总通过项与阻塞项 | 已实现 | 每次重新验收后更新报告和 ledger |

## 自定义测试口径

Phase 0 的 Provider 使用本地 mock 或本地兼容端点，网络调用使用 loopback/fixture。所有估算、预算和账本测试必须可在无外网时运行；真实 provider 的价格、质量和安全不作为 Phase 0 通过条件。生产预算规则仍保持启用，测试额度通过 fixture 注入，不通过关闭安全规则来获得通过。

测试台账至少包含：`case_id`、`epic`、`command`、`status`、`evidence`、`finished_at`、`commit`。在仓库尚无 Git commit 时，`commit` 必须写 `uncommitted`，不得伪造 `passed@<commit>`。

## 当前明确阻塞

- Docker 数据盘曾因 VHDX metadata log 未回放而没有 attach；已在备份 `F:\Docker\backup-pre-qemu` 后回放日志，Docker engine 与 Compose runtime 已恢复。
- 当前仓库不创建重复的 `phase0-scaffold/`；统一入口是现有 `infra/`、`config/test-ledger.csv` 和 Phase 0 runbook。
- macOS unsigned 构建不能在 Windows 主机上验收，应记录 `blocked`，不能用 Windows smoke 替代。

