# 生平 · life-scribe

一本会慢慢长大的私书。保留原话和素材，AI 只在你授权后整理，生成内容先进入未校订版本。

产品基线：[PRD v0.1.1](docs/PRD.md)。原稿保存在 [docs/archive](docs/archive/life-scribe-PRD-v0.1.md)。实施进度与未完成项见 [IMPLEMENTATION.md](docs/IMPLEMENTATION.md)。

## 本机启动

需要 Node.js 22.18+ 和 pnpm 10.23。首次安装：

```powershell
pnpm install
pnpm dev
```

打开 http://localhost:8081 。本地记录、照片/录音保存、编辑、版本和导出不需要 API 或模型。清除浏览器站点数据会丢失本地私书，请定期导出完整备份。

需要 AI 整理时，另开终端：

```powershell
Copy-Item .env.example .env
# 在 .env 中配置 AI_BASE_URL、AI_API_KEY、AI_MODEL 和模型单价。
pnpm dev:api
```

默认 API 为 http://127.0.0.1:4000 ，只绑定本机。没有模型凭据时明确返回未配置，保留原始素材，不生成假结果。`AI_BASE_URL` 应包含供应商的 `/v1` 或相应路径；请求在其后追加 `/chat/completions`。

看图需要配置 `AI_VISION_MODEL`，转写需要配置 `AI_ASR_MODEL` 与按分钟计的 `AI_ASR_PRICE_MICROS_PER_MINUTE`。ASR 可单独设置 `AI_ASR_BASE_URL`、`AI_ASR_API_KEY`。手动处理按次授权，自动整理须分别保存持续授权；未选中的原图和原声不会进入模型请求。费用预估只发送字符数量、媒体数量和时长，不上传正文。修改 `.env` 后重启 API 以应用配置。

本地开发服务使用加密文件存储（`data/server`），不依赖 Docker。独立 worker 则需要 PostgreSQL、Redis 与共享的 `SERVER_DATA_KEY`。每台安装按连接地址分别保存随机凭据，任务绑定授权时的地址；尚未实现账号登录、跨设备恢复与公开服务的反滥用机制，不能据此直接开放公网。

拍照入口使用应用内相机，按一次快门即加密保存；失败时保留本次照片供重试。重新打开应用或回到前台，会查询已授权任务的状态与结果；只读恢复不会上传新素材、创建新任务或解除 AI 暂停。尚未发送的离线任务仍需手动继续。

采集中断后，已保存的照片和录音会出现在“素材待收好”区域，可先查看或试听，再收进私书或放弃。浏览器与桌面录音每约 2 秒加密保存一次，突然退出时末尾尚未保存的声音可能缺失；不会自动续录或上传。移动端保存采集日志与临时文件位置，切到后台会停止录音；系统强制结束时尚未封装完成的 M4A 可能无法播放，仍需真机验证。无法播放的已保留文件可单独带走，不会伪装成完整录音。实现与边界见 [采集恢复 ADR](docs/adr/0004-capture-recovery.md)。

完整备份包含已保存的待收好素材；录音仍在进行或临时素材尚未读完时会提示先结束采集，缺少原文件时明确停止导出。恢复仅允许空私书，包括没有待收好素材的状态；恢复后仍由你确认是否收进书中。

## 平台模型服务说明

设置页展示已保存连接的文字、看图、转写与生图服务；每次整理、小传、脱敏或显影授权只列出本次需要的处理路线。可展开查看用途、处理地区、保留/训练策略、后续接收方与政策地址。信息来自连接服务的声明，缺失时显示未知，不根据域名猜测供应商或承诺零保留。

服务管理员在 `.env` 填写 `AI_PROVIDER_NAME`、`AI_DATA_REGION`、`AI_DATA_RETENTION`、`AI_DOWNSTREAM_PROVIDERS`、`AI_PRIVACY_URL`。独立转写/生图端点使用对应的 `AI_ASR_*`、`AI_IMAGE_*` 五项配置；没有独立端点和说明时沿用文字服务声明。公开说明中不返回密钥、模型 URL 的路径、查询参数或地址凭据。

授权绑定估算时的连接与服务说明版本。上传前、任务入队及每次模型调用前会核对；地址、模型或处理说明变化后停止继续调用，需重新查看并授权，已发生用量仍记录。任务保存当时的说明回执，完整备份保留历史回执但不恢复授权。旧任务不会被自动补上新授权，已完成结果仍可只读恢复。网关内部未披露的转发无法由客户端独立核验。详情见 [服务披露 ADR](docs/adr/0005-model-disclosure.md)。

## 自动整理

偏好中可选择记录后、每晚或每周整理，并明确授权服务、模型说明、月预算、单页费用上限与每周期页数。默认手动，原图/原声授权各自关闭；未知网络或充电状态会等待。手改、接纳、锁定与失败待处理的页留给你决定。浏览器/桌面保留“仅 Wi-Fi”时因类型无法确认而等待，也可明确放开条件。

移动端已接入系统择机后台入口，仍需真机验收；系统控制执行时间，锁屏可能等待解锁。Web/桌面需要应用保持打开，下次打开补做受周期页数上限约束。断线与退出继续使用同一任务号，模型费用不确定不会自动换任务重试，详见 [自动整理 ADR](docs/adr/0007-authorized-automation.md)。

## 设备连接与恢复

偏好设置中的“在自己的设备间，接着写”可为原有私书空间启用设备管理，生成一次性配对码，由旧设备核对六位数字后批准新设备。每台设备独立授权，可单独撤销；恢复密钥需与设备分开保存，普通备份不包含它。恢复会轮换密钥并撤销旧设备，已知同一空间保留本机材料；连接不同空间需要新的空白资料库。连接后，素材取回和 AI 仍分别等待授权，书页版本合并继续实施。详见 [设备连接与恢复](docs/adr/0009-device-identity.md)。

启用“同步书页修订历史”后，书页的手改版本、AI 历史和分叉父节点会在原始素材已同步后进入独立加密节点。多个设备同时修改时保留双方历史；锁定页和手改正文不会被自动覆盖，可在“书页修订审阅”中保留本机或选择服务端分支。删除原始素材会让引用它的云端书页代际失效，旧设备不能重新写回。书页同步不调用模型、不改变 AI 预算，详见 [书页历史同步 ADR](docs/adr/0010-book-history-sync.md)。

## 延后素材同步

偏好中的“素材同步”分别选择文字、原图和原声，查看存储方、地区、保留及备份说明后保存授权。可按条件、每日定时或手动上传，暂停 AI 后仍可同步。离线与未到执行时间的素材先进入加密队列，分片/回执丢失后重开复用原标识，只补缺失内容。变更连接或恢复备份会去掉上传授权，删除会同步到原服务。

默认只上传；选择“上传并取回”并重新授权后，可按所选类型取回同一服务空间的原文、原图与原声，缺失分片在重开后续取。手改/锁定正文保持原样，同编号内容冲突时分别保留双方，支持先保留本机或另存两份。远端删除会清理已关联素材及其副本；完整备份包含保留材料，恢复后不自动联网。配对设备可访问同一空间，书页版本合并仍待继续。此首版仍需本机完整备份，详见 [素材传输 ADR](docs/adr/0008-source-transfer.md)。运营方可在 `.env` 填写 `STORAGE_PROVIDER_*` 声明；留空显示未知，修改后重启 API。

## 费用与核对

设置中的“费用与预留”按 UTC 月份汇总预算，可按月份、日期和任务类型查看明细，区分用量估算、费用待确认和人工核定。超时或未返回完整用量时保留预算，取消任务或删除素材不会直接释放这部分费用。明细与尚未确认送达的核对申请在本机加密保存，离线可回看；重发沿用同一申请标识，并绑定原连接，不会重做模型任务。

用户可填写说明申请核对，运营方凭供应商账单核定金额。核定记录保留依据、时间与更正历史，调整原预算月份；它不是付款或退款操作。核对后又收到迟到用量时，保留原核定记录，重新标为待复核，不静默改账。超过处理期限的执行会停止后续步骤，迟到结果不会恢复已失败的书页。

“导出费用账本”读取服务端当前筛选范围的完整记录；每页 50 条的界面列表不会截断导出。导出上限 20 MB，超限需按月份等筛选。文件含核对说明与用量元数据，不含原始正文、照片或录音；不是付款凭证。完整私书备份包含已缓存费用和申请草稿，恢复后仅作历史回看，清除原服务目的地址及发送授权。

运营方在服务端设置独立随机 `BILLING_ADMIN_TOKEN`（64–128 个字符，由字母、数字、`_` 或 `-` 组成）后重启 API；留空时管理接口关闭。此令牌不交给产品客户端。管理命令通过运行中的 API 提交，以避免和 API/worker 并发改写文件存储：

```powershell
pnpm billing:admin list
pnpm billing:admin show <owner-hash> <job-id>
# 将示例复制到被忽略的 .work，填写真实账单依据、当前 revision 和金额后执行：
pnpm billing:admin resolve .work/billing-resolution.json
```

核定文件格式见 [billing-resolution.json](docs/examples/billing-resolution.json)，`costMicros` 为本次任务的核定总金额，1 元 = 1,000,000 微元。响应丢失时重用同一文件与标识；修正已核定金额时使用新标识和最新 revision。`BILLING_API_URL` 默认指向本机，远程管理要求 HTTPS。当前工具不会自动读取或校验供应商账单，真实供应商对账仍需独立验收；详见 [费用核对 ADR](docs/adr/0006-billing-reconciliation.md)。

## 双面小传

在书页上方打开当月“双面小传”，先查看估算，再确认发送本月文字。小传使用原始记录及已有转写/观察，当前日页和以前生成的小传不会成为新证据；此次不会额外上传照片或录音。每条描述都有逐字引用，分为记录中出现的主题、明确表达的情绪/关系，以及用户说过的愿望/想象。模型先生成，再独立复核，返回内容先以未校订版本呈现。

每条可以确认或标记“不是我”，也可填写纠正。被否决的描述从正文划去；下次授权整理时，最近 100 条纠正作为限制发送给模型，所有已有纠正保存在本机，不能作为新的事实。两边之间的“距离”由用户自行写下，这段理解不发送给模型。历史小传可回看，删除小传会清理各版本与纠正并同步移除服务端任务；删除原始依据也会清理受影响的小传。

当前单次小传支持同月最多 500 份素材、合计 25 万字符，超出会明确停止，不会静默截取部分记录；大月份的分段整理仍待实现。语义和文风质量还需真实模型验收，协议测试不代表模型不会推断错误。

## 显影插图

从书页打开“显影插图”，选择原文中的片段与手绘、水彩、蜡笔或胶片感风格，查看包含提示词、生图及画面检查的费用预留后再确认。生图仅使用文字，不读取真实照片。服务端需配置 `AI_IMAGE_MODEL`、`AI_IMAGE_PRICE_MICROS` 和看图模型；可分别设置 `AI_IMAGE_BASE_URL`、`AI_IMAGE_API_KEY`，其余选项见 `.env.example`。图片通过画面检查后先保存到私书，用户核对选用后可进入 PDF/EPUB。

生成图与原始照片独立加密存储，带“AI 插画 / 非实拍”与元数据标识。当前每周硬上限默认 3 次（周一 00:00 UTC），已调用或费用不确定的生图不会因删除而返还次数；账号级免费权益与平台成本分账仍待实现。供应商临时图片 URL 需要配置精确 CDN 主机白名单，不向下载地址转发密钥。详情见 [显影 ADR](docs/adr/0002-illustration-pipeline.md)。

## 隐去与分享卡

从书页点击“寄出这一页”，在隐去工作台中制作独立副本。L1–L4 分别配置轻度、中度、高度与虚构化处理，默认 L2；可以标记需要隐去的姓名、地点等词。先查看估算并确认，再发送选段进行脱敏与独立隐私检查，原图、原声和其他书页不在本次请求中。模型检查还会核对人物、单位、独特经历和他人隐私；本机规则补充拦截联系方式、精确日期/地址、媒体链接和已标记词。

候选允许手工编辑，每次修改都会使旧检查失效。当前版本通过规则与模型检查后，还需本人核对自己与他人的隐私，才能预览并确认导出 PNG 卡。默认 AI 插画页，也可选择纯文字或纯意象图；分享插画需按当前候选单独生成、检查并亲自选用。私书图片或原始照片不能直接选入，改动文字后旧插画失效。卡片带 AI 标识、产品二维码与对应元数据，L4 始终带“虚构”标识。二维码内容固定为 `life-scribe://open`，用于打开已安装的生平，不含私书地址或凭据。模型风险估计未经校准，不是匿名保证；真实模型的脱敏质量仍需单独验收。

原书页变化后，旧分享副本不能继续导出；删除素材会清理受影响的副本和显影图。移除分享副本会同步清理其服务端任务与结果，已下载、截图或转发的文件无法代为收回。备份恢复不会恢复分享检查与确认状态，必须重新检查；恢复的图片供私书阅读，分享需重新生成和检查。完整备份包含工作台原文与私有插画，不能把它当作脱敏分享文件。社区发布与产品控制页面的撤回按 M3 继续开发。

## 带走书稿

在“偏好设置 → 制作 PDF / EPUB”中选择全部或单个月份。书稿按月份和日期编排，只导出当前选定版本，保留 AI、未校订和虚构标识；可包含章首双面小传，被否决的描述与纠正记录不会进入可读书稿。当前版本已选用的私书显影默认附带，可关闭；原始照片与依据摘录默认不附带，可以分别开启。录音文件、修订历史和完整纠错记录使用“完整备份”带走。导出全程在本机完成，图片总量暂限 40 MB，超出时可按月导出。

Web 的“打印 / 存为 PDF”打开独立书稿的浏览器打印窗口，选择“另存为 PDF”完成保存；原生端生成 PDF 后调用系统分享。EPUB 可直接下载或经系统分享保存。导出文件含有私密内容，请自行选择保存和分享位置。当前已验证 Chromium 中文 PDF 排版与 EPUB 包结构、目录链接，其他阅读器和原生打印仍待实际验收。

## Docker

```powershell
pnpm infra:up
```

本地可用 Docker 引擎时，运行 `pnpm check:infra:runtime` 会在隔离的 Compose project 中启动 app profile，检查 PostgreSQL、Redis、API、worker 的健康状态，并重启 API/worker 后再次检查。Docker 引擎不可用时命令会写入 `status=skipped` 的 `.work/infra-runtime-result.json`；CI 或发布验收可使用 `pnpm check:infra:runtime -- --required`，此时无法连接 Docker 会明确失败。

默认只启动 PostgreSQL、Redis。完整 API/worker 使用 `docker compose --env-file .env -f infra/compose.yaml --profile app up -d --build`，并在 `.env` 中设置共享 `SERVER_DATA_KEY`（32 字节随机数的 Base64）。不要提交 `.env`。文件开发模式的本地密钥不能直接当作容器环境变量。

容器 API 与 worker 共享 `/data` 媒体卷。使用 S3 时配置 `.env.example` 中的 `S3_*`，两端使用相同桶和服务端加密密钥，媒体不需要公开访问 URL。

可选 `s3` profile 提供固定上游源码构建的 MinIO 兼容环境，需执行 `docker compose --env-file .env -f infra/compose.yaml --profile app --profile s3 up -d --build`。MinIO 社区项目已停止维护，此配置仅作兼容测试；不依赖已经无法匿名拉取的官方公共镜像。具体证据与边界见 [媒体 ADR](docs/adr/0001-media-pipeline.md)。若选用该环境，本机 API 的 `S3_ENDPOINT` 为 `http://127.0.0.1:9000`，容器的 `S3_INTERNAL_ENDPOINT` 为 `http://minio:9000`；填写对应 `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` 的访问凭据与私有桶名，首次可显式开启 `S3_CREATE_BUCKET=true`。

## Windows / macOS 桌面端

桌面端采用 Tauri 2，复用同一份书页界面，使用独立的本机加密 SQLite 与系统凭据库，不依赖浏览器存储。首次迁移现有私书可使用完整备份。开发和构建需要 Rust 及对应系统的编译工具；Windows 还需要 C++ Build Tools 与 WebView2。本次本机 Rust 安装在忽略的 `.work/toolchains`，项目脚本会自动识别，不修改全局 PATH。

```powershell
pnpm dev:desktop
pnpm build:desktop
pnpm build:desktop:debug
pnpm test:desktop:storage
pnpm test:desktop:smoke
```

开发命令会复用已验证属于当前项目的 8081 服务，或自行启动；安装包内含前端，无需另外启动 Expo。Windows 安装包输出到 `apps/desktop/src-tauri/target/release/bundle/nsis`，macOS 构建需在 macOS 上执行。平台 API 仍单独部署或启动，服务端 CORS 需包含 Windows 的 `http://tauri.localhost` 和 macOS 的 `tauri://localhost`；`.env.example` 已包含这两个来源。

文件导出使用系统保存窗口；PDF 先打开独立书稿窗口，再用“私书 → 打印当前书稿”或 Ctrl/Cmd+P 保存为 PDF。原生窗口菜单连接私书、采集、导出与设置。深链接只处理产品打开入口，协议关联随安装包注册。当前 Windows 真实进程已验证离线采集、进程强制结束后的私书/任务恢复与书稿隔离；系统文件/打印对话框、安装后的协议关联、通知和 macOS 运行仍待实际验收。安装包尚未签名，也未自动安装到系统。详情见 [桌面运行 ADR](docs/adr/0003-desktop-runtime.md)。

## 移动端

```powershell
pnpm --filter @life/mobile start
pnpm --filter @life/mobile android
# iOS 原生编译需要 macOS 和 Xcode
pnpm --filter @life/mobile ios
```

Expo SDK 56，React Native 0.85.3。移动端 SQLite 中存放加密封装，照片和录音也以独立加密记录保存；密钥由系统 SecureStore 保管。Web 调试端使用 IndexedDB 与 Web Crypto，不代表相同级别的操作系统密钥保护。浏览器同源恶意脚本仍在信任边界内。

后台调度、锁屏、权限及断网恢复需要真机验收，Web 成功不代表原生验收完成。

## 检查

```powershell
pnpm typecheck
pnpm test
pnpm build:web
pnpm test:e2e
pnpm test:e2e:legacy  # only when checking the archived v1.8 shell
pnpm format:check
```

单元/集成测试覆盖丢失响应后的任务去重、预算并发预留、删除与执行竞争、加密存储恢复、离线并发保存、旧生成结果覆盖保护及来源约束。真实供应商、真机和容器验收单独记录，不用测试替身的结果冒充通过。

E2E 会先构建正式 Web 产物，再在 8082 端口启动独立静态服务；当前默认套件是 v2.5（桌面与 mobile-web），覆盖登录、三入口、AI 计划只读、素材输入、作品设定、轻翻偏好、导出入口和双面图像交叠。`pnpm test:e2e:legacy` 仅保留旧 v1.8 选择器套件，供历史回归检查，不作为 v2.5 CI 验收。受限环境可用 `PREVIEW_PORT` 覆盖端口，并用 `REUSE_E2E_SERVERS=1` 复用已启动的静态服务和协议夹具。4010 端口仅为测试启用本地模型协议夹具，不读取真实模型凭据。浏览器麦克风使用合成测试音源，验证实际 MediaRecorder 保存、授权上传和回听。开发界面仍使用 8081。`pnpm preview` 可查看已经构建好的 Web 产物。

## 目录

- `apps/mobile`：移动端与 Web 调试阅读器。
- `apps/api`：Hono API、加密持久化、模型任务与预算。
- `apps/worker`：BullMQ 独立执行器。
- `packages/core`：来源、书页、版本、删除及导出规则。
- `packages/book`：按月成书、来源附录、EPUB 封装与本地打印排版。
- `packages/ai`：结构化生成、来源验证、事实复核及错误边界。
- `packages/platform`：Web / native 加密存储、媒体及导出。
- `packages/sync`：本地写入序列、任务恢复、版本冲突保护。
- `packages/ui`：主题和基础界面组件。

私有参考仓库只保存在被忽略的 `.references/`，不随本仓库发布。参考范围见 [阅读记录](docs/REFERENCE-NOTES.md)。

## v2.5 design baseline

The current product follows the v2.5 single-record story model. The mobile/Web shell has exactly three destinations: `写 / 作品 / 我的`.

- `写` accepts today’s material, an inspiration, and an optional one-line direction. Each submission creates one unit story or one serial section.
- `作品` contains drafts, accepted stories, AI plan, work settings, the two-sided portrait, reading, and PDF/EPUB export.
- `我的` contains work settings, light page-turn preference, language, privacy, export, and sign out.

Stories share one work setting. Original materials remain in the encrypted local library; AI output is marked as generated fiction. The complete baseline is [life-scribe design book v2.5](docs/DESIGN-BOOK-V2.5.md).
