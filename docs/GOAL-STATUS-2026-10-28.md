# life-scribe Goal 状态（2026-10-28）

状态：active

## Phase 0 Windows 验收更新

- `pnpm test`：44 个测试文件、279 项通过。
- `pnpm test:e2e`：桌面 Chrome 与 mobile-web 模拟设备共 72/72 通过。
- `pnpm test:desktop:storage`：Rust 原生存储 7/7 通过；`pnpm test:desktop:smoke` 通过。
- `pnpm build:desktop`：Windows x64 NSIS 安装包生成成功。
- `pnpm lint`、`pnpm check:infra`、`pnpm seed:reset` 通过；已补 `pnpm db:migrate` 幂等迁移命令。
- Docker 数据盘已定位到 `F:\Docker\desktop-data\wsl\disk\docker_data.vhdx`。VHDX metadata log 已在备份后回放，Docker engine 已恢复，Compose runtime、健康检查和 API/worker 重启恢复均通过。
- 当前审计剩余 22 条未勾选项，按 10 类归并；Docker/Redis runtime、迁移、worker 重启恢复和录音时间戳协议链路已通过，剩余的是 `echo`/`deliver` 独立任务语义及其他外部验收。
- Docker 日志曾显示 `disk not found: no sd* disk in /sys/block with wwid ending by 48231246858a545c6763bd61`；根因是 VHDX 元数据日志未回放。已保留 `F:\Docker\backup-pre-qemu` 备份，未执行 factory reset 或删除/移动数据盘。
- Phase 0 逐项依据见 [`PHASE0-CUSTOM-ACCEPTANCE.md`](./PHASE0-CUSTOM-ACCEPTANCE.md)、[`PHASE0-REPORT-2026-10-28.md`](./PHASE0-REPORT-2026-10-28.md) 和 [`PHASE0-RUNBOOK.md`](./PHASE0-RUNBOOK.md)。
- UI refactor pass: native mobile now has an immersive Echo hero, dark translucent bottom tabs, mobile Book cover/stat cards; desktop now has a compact glass shell, assistant card, book cover/stat summary, and translucent chapter panel. Full UI parity remains tracked in `REMAINING-GOAL.md`.
- 2026-10-29 UI parity pass: desktop navigation now follows `回响 / 书 / 助手 / 社区 / 邮册 / 我的`, the desktop Book view uses the cream vertical cover and chapter desk, and narrow Web/native Echo uses the image-first dark opening layout. Desktop/mobile-web book and assistant flows passed; native package and real-device visual acceptance remain open.
- Samsung Galaxy Note9 is authorized for USB debugging/RSA; ADB reports `SM-N960U1` on Android 10. LAN mobile-web text capture/save/reload passed. Official Expo Go SDK 56.0.4 now loads after the Expo Go notification guard; native camera permission, preview, capture, and local photo save passed. Microphone permission, short recording, stop, local audio save, and the Book audio card passed after guarding released AudioRecorder cleanup; standalone APK/development-build, lock-screen, and background notification checks remain open. Evidence and procedure: [`SAMSUNG-REAL-DEVICE-TEST.md`](./SAMSUNG-REAL-DEVICE-TEST.md).

本轮已完成并已验证：

- 四 Tab 主壳、回响开场、讲法配置、助手、长期记忆、首次授权和统计隐藏。
- 本地/BYOK 直连：文字日页、照片看图、录音转写、双面小传、隐去分享和显影插画；本地素材与生成 PNG 经加密 vault 读取/写回，不上传；插画要求 imageModel + visionModel。
- 社区跨账户公开 feed、共鸣、举报、屏蔽；社区运营审核 token、跨租户列出/审核/移除；来信跨账户线程、回信、阅读、提醒、结束和参与者邮册。
- 社区运营审核客户端切片已接入：token 仅保存在内存，可加载跨租户待审/举报队列并执行通过、移除和举报处理。
- 封存页、通知排期、通知单独开启时的后台唤醒注册、加密去重键持久化、账户导出的媒体副本清单、原始/生成媒体取回端点、客户端自动补齐媒体字节、账户删除时清理参与者侧社区/来信副本、数据删除、可再次查询的撤回审计回执和外部副本撤回状态。
- 大月份画像 chunk planner、安全多批次合并器、录音 ASR 时间段和多卡分享分页 helper 已补齐；时间段会在移动端和书稿来源页显示。
- 双面小传批次计划已持久化到私书，支持批次状态（planned / needs-review / reviewed）和本地多批次合并后逐条人工复核。
- 双面小传任务会检索本地历史画像纠正，跨月份被拒绝的 claim 会在新版本保存前再次拦截。
- 服务端 PortraitTask/StoredJob 已持久化批次计划元数据（planId/index/total）；客户端可按计划创建多个独立服务 job，结果先写回批次草稿，并在全部完成后通过 UI 显式合并，不会发布部分小传。
- 分享正文已支持 12000 字副本；网页端按卡分页并导出完整 ZIP，多卡导出在桌面与 mobile-web E2E 已验收。
- 成书 PDF/EPUB 封面已显示选定范围的章节、页数和双面画像统计，统计来源于实际导出内容。
- 新增年度双面画像聚合 Markdown：按年份汇总已保留的月度真实/想象 claim，去重且不新增事实；设置页可直接导出当前年度画像。
- 成书导出新增显式“平行卷（全部为虚构）”开关；默认不进入 PDF/EPUB，开启后作为独立章节并加入目录、EPUB manifest 和 spine。
- 新增年度平行卷 Markdown 聚合：按年份收集日页想象层、去重并显式标注全部为虚构；设置页可单独导出。
- 成书导出新增默认关闭的“人间来信（私密）”附录；开启后仅收录所选书页的非归档来信，隐藏参与者 ID，并进入 PDF/EPUB 独立章节。
- 人间来信导出新增发送者授权：跨账户来信默认不进入附录，只有原始发送者可通过 API/本地状态批准或撤回导出。
- 社区/来信面板已为本地发送者提供“允许收入成书 / 取消成书授权”入口，调用远端授权接口后刷新邮册状态。
- 分享编辑页新增“接收来信（默认关闭）”开关；发布记录携带 pageId/receiveLetters，API 与本地发信入口会尊重按页开关。
- 偏好设置新增“新分享默认接收来信”全局默认值；新建分享继承该值，已有分享仍可单独覆盖。
- 已发布分享修改“接收来信”时，作者本地状态与服务端公开副本会同步；未发布、撤回或移除的公开副本拒绝变更，来信入口返回对应关闭/不可公开状态。
- 账户删除和作者撤回现在都会清理其他租户已同步的社区公开副本及其共鸣、举报、屏蔽、周刊引用；客户端社区同步也会删除已从远端 feed 撤回的非本机副本，避免删除/撤回后继续展示。
- 社区服务端 feed 会按 publication ID 去重；客户端同步会同步清理撤回后的举报、屏蔽和周刊残留，同时保留本机拥有的待审记录。
- 社区面板新增“随机翻开”入口，从当前可见的公开人间页中随机选择一页，并避免连续重复。
- 来信同步新增按服务的已同步 ID 记录；服务端删除/撤回后会清理客户端已同步线程、来信、提醒和邮册副本，同时保留尚未上传的本地 pending 记录。
- 来信举报/屏蔽闭环已补齐：参与者可举报或屏蔽线程，屏蔽阻止当前及同参与者的新线程与发送，解除后恢复；账户删除会清理相关举报/屏蔽记录，社区面板已提供入口。
- 来信举报/屏蔽在离线时也会先写入加密本地状态；本地发送和新线程创建立即受屏蔽约束，联网后再尽力同步服务端。
- 来信举报已进入运营审核队列；管理员可查看待处理举报并标记为已处理，社区面板提供相应运营操作。
- 通知“只在有内容时”现在把到期封存页和符合提醒窗口的来信视为通知内容，不会被错误屏蔽。
- “提交人间审核”现在会先保存本地待审副本，再异步提交服务端；远端请求只携带已审核的公开字段和脱敏校验摘要，不上传原始正文、私密词或素材 ID，离线时不阻塞本地操作。
- 偏好设置新增本地隐私说明入口，明确本机加密、授权发送、BYOK 密钥、匿名改进和第三方副本删除边界。
- 平行卷已做成默认关闭的本机开关；用户开启后日页任务才允许写入想象层，书稿和分享继续显式标注“虚构”。
- 回响新增本地伏笔回收：只用当前页与更早页面的标题、正文、想象旁注和后记做可解释词项重叠，展示共同词并支持翻开旧页，不调用模型、不新增事实。
- 系统主题跟随/浅色/深色、reduced-motion、SF/PingFang/sans + Songti/serif 共享字体 token、导出浅色配色、原图/插画无障碍角色。
- 共享 UI 新增 IconButton：隐藏统计、删除素材、播放原录音等图标操作统一具备 44×44 触控目标、hitSlop、稳定 testID、disabled 状态和可访问标签；Button 也会从文字内容回退生成标签，书页 desktop/mobile-web 回归 18/18 通过。
- 助手工具卡新增包装预览确认闭环：客户端传递 `confirm` 与当前 `packagingId`，预览卡可明确确认后再执行切换。
- 书页多分支审阅链新增 controller 回归：选择远端分支后保留本机与远端版本历史，并更新当前稿；BookReview 的按钮路径已有可验证合并证据。
- BookReview UI 现在显示当前本机版本与每个远端分支，动作明确标注“采用远端分支并保留双方历史 / 保留本机版本并归档远端分支”，并提供稳定 testID。
- 账户严格鉴权开关：生产默认要求已 enroll 的 bearer，REQUIRE_ACCOUNT_AUTH=false 仅保留开发兼容；第三方注册/登录仍需外部身份系统。
- 队列重试、失败保留、stalled 恢复和脱敏日志；供应商 request ID 进入调用费用记录并在费用详情显示；费用面板保留归档记录和待发送核对申请流程；原生配置与 Hermes bundle；Compose 静态 wiring；EPUB 包结构检查。

当前验证：

- pnpm test：44 个测试文件，279 项通过。
- pnpm test:e2e：Windows 串行配置下 desktop + mobile-web，72/72 通过；本轮 imageModel/数据权利设置页后的 BYOK 定向 2/2 通过。
- 本轮回响限量与设置改动后，`tests/e2e/book.spec.ts` + `tests/e2e/byok.spec.ts` desktop/mobile-web 定向 20/20 通过。
- 本轮助手工具确认改动后，`tests/e2e/assistant.spec.ts` desktop + mobile-web 2/2 通过。
- 本轮平行卷导出改动后，`tests/e2e/export.spec.ts` desktop + mobile-web 2/2 通过。
- `tests/e2e/billing.spec.ts`：desktop + mobile-web 2/2 通过；断网核对、离线 outbox 重发、运营核定和账本/备份导出均已验收。
- `tests/e2e/share.spec.ts`：desktop + mobile-web 6/6 通过；原有 PNG/二维码、L4 元数据和长正文多卡 ZIP 均已验收。
- `tests/e2e/portrait.spec.ts`：desktop + mobile-web 2/2 通过；批次面板与原有小传、纠错、导出流程均已验收。
- `packages/book/src/book.test.ts`：8/8 通过；平行卷和人间来信附录默认不导出，显式开启后生成独立 HTML/EPUB 章节。
- `packages/core/src/letters.test.ts` + `apps/api/src/letters.test.ts`：13/13 通过；来信导出授权只能由发送者设置且可撤回，举报/屏蔽与运营审核已验证。
- `packages/core/src/portrait.test.ts`：9/9 通过；年度双面画像与年度平行卷去重聚合已验证。
- `packages/sync/src/community.test.ts`：7/7 通过；运营 token 队列、跨租户审核、来信举报审核、每日三页随机翻书、离线保留作者开关、作者撤回、远端撤回副本及举报/屏蔽清理、远端发布去重/公开字段隔离已验证。
- `packages/sync/src/letters.test.ts`：3/3 通过；远端删除来信副本清理、本地 pending 保留和离线屏蔽约束已验证。
- `apps/api/src/letters.test.ts`：6/6 通过；来信举报、重复举报、线程屏蔽、同参与者新线程拦截、解除屏蔽和运营审核队列已验证。
- `packages/sync/src/notifications.test.ts`：6/6 通过；只在有内容时对封存到期和来信提醒的通知规则已验证。
- `packages/core/src/community.test.ts`：6/6 通过；分享 pageId、接收来信开关和发布后作者切换规则已验证。
- `apps/api/src/community.test.ts`：8/8 通过；已发布页面的作者开关、撤回/关闭后的来信边界、跨租户公开副本删除和来信举报运营队列已验证。
- `packages/core/src/echo.test.ts`：4/4 通过；默认每周 1 条、周键、共同词匹配和无重叠时不产生回响已验证。
- `packages/sync/src/controller.test.ts`：15/15 通过；每周限量、收藏、忽略、恢复、打开收藏回响、助手预览确认参数与包装上下文传递，以及新分享继承全局来信默认值已验证。
- `packages/sync/src/book-sync.test.ts`：3/3 通过；跨设备分支选择后保留双方历史并更新当前稿已验证。
- pnpm typecheck：通过。
- pnpm build:web：通过。
- pnpm format:check：179 个文件，通过。
- pnpm test:desktop:smoke：通过。
- pnpm test:desktop:storage：Rust 原生存储 7/7 通过。
- pnpm check:native：Android/iOS Hermes bundle 与 Expo 配置通过。
- pnpm check:infra：Compose/worker wiring 静态检查通过，runtimeChecked=false。
- pnpm check:infra:runtime：Docker 引擎不可用时明确 skipped；`--required` 会以阻塞退出，不会伪造通过。
- pnpm check:epub .work/export-desktop.epub：通过。
- Docker 引擎当前未运行，因此没有报告 PostgreSQL/Redis/worker 的真实恢复验收。

仍未完成或尚未真实验收（按优先级）：

1. **真实模型与正式计费**：接入真实供应商，完成披露、成本/账单自动对账、质量与安全黄金样例；当前协议夹具和本地零成本路径不能代表供应商验收。
2. **完整本地显影 runner**：代码路径已支持 imageModel + visionModel 的本地 PNG 生成与检查；仍需真实图像端点质量和安全黄金样例验收。
3. **正式账户体系**：第三方注册、登录、会话/找回和运营账户管理；当前已有设备 bearer、配对、撤销、恢复和严格鉴权开关。
4. **运营审核与数据权利闭环**：社区审核 API、客户端审核队列、举报处理和账户媒体取回端点已完成；仍需正式运营身份/部署、队列化处理和外部副本实际撤回确认。
5. **真实设备与发布**：Android APK、iOS IPA、真机相机/录音、中断/锁屏/后台通知、签名和安装验收。
6. **生产基础设施**：Docker PostgreSQL/Redis/独立 worker 的实际启动、重启恢复、死信和生产拓扑验收。
7. **Apple/桌面系统验收**：macOS 构建、Keychain、窗口、深链接、系统分享、Windows 安装后协议注册、原生打印/文件对话框。
8. **成书兼容性**：EPUBCheck、实体阅读器、PDF 系统打印/保存对话框；当前 EPUB 结构检查与浏览器导出已通过。
9. **UI 规范收尾**：共享字体 token、核心图标操作 44×44 触控目标和可访问标签已补；仍需完整 SF/PingFang + Songti 最终视觉层级、毛玻璃和动效视觉验收、系统字号缩放/对比度审阅。
10. **高级内容能力**：画像分段 planner、安全合并器、批次状态与本地人工复核、历史纠正检索、服务端多 job 批次调度、结果合并复核 UI、年度双面画像聚合、年度平行卷 Markdown、人间来信私密附录、录音时间戳、多卡 ZIP 导出、默认关闭的平行卷开关、独立平行卷成书章节和回响伏笔回收、每周默认 1 条限量、收藏/忽略已完成；仍需平行卷真实模型质量与年度平行卷更完整的书章编排。

完整依据与历史清单见 [REMAINING-GOAL.md](./REMAINING-GOAL.md)。





























