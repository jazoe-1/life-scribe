# life-scribe Phase 0 验收报告

日期：2026-10-28  
环境：Windows，PowerShell，Node.js 22，pnpm 10，Docker Desktop Linux engine

## 已通过

- `pnpm lint`：格式检查与 11 个 workspace 的 TypeScript 检查通过。
- `pnpm test`：44 个测试文件、278 项通过。
- `pnpm test:e2e`：桌面 Chrome 与 mobile-web 模拟设备共 72 项通过。浏览器使用 fake camera/microphone，协议服务使用 `127.0.0.1` 本地 fixture，不连接真实供应商。
- `pnpm test:desktop:storage`：Rust 原生存储 7 项通过。
- `pnpm test:desktop:smoke`：Windows 桌面运行时 Smoke 通过。
- `pnpm build:desktop`：生成 x64 NSIS 安装包 `apps/desktop/src-tauri/target/release/bundle/nsis/Life Scribe_0.1.0_x64-setup.exe`。
- `pnpm check:infra`：Compose 静态 wiring 通过。
- `pnpm seed:reset`：在受保护的 workspace 临时目录成功重建本地 seed 目录。

## 网络与预算口径

Phase 0 使用本地 loopback 协议 fixture 模拟文本、视觉、ASR、生图和 API 调用。fixture 明确标记为非真实供应商，测试不发送密钥或用户原文到外网。客户端默认月度预算上限为 10 CNY（10,000,000 micros），保留 80% 警告和 100% 暂停规则；需要更高额度时由产品配置显式调整，不在 Phase 0 测试中关闭安全边界。

## 阻塞与未运行

- Docker Desktop 仍卡在 `starting`。日志显示 `disk not found: no sd* disk in /sys/block with wwid ...`，WSL 只挂载系统盘，随后等待 WSL init control API。数据文件本身可读，真实根目录为 `F:\Docker`，VHDX 为 `F:\Docker\desktop-data\wsl\disk\docker_data.vhdx`。只读 `qemu-img` 检查提示 VHDX 元数据日志待回放；没有执行会修改 VHDX 的 repair/factory reset。因此 T2.1/T2.3 记录为 blocked，不能伪造 Compose 运行通过。
- `pnpm db:migrate` 已注册为幂等迁移命令，但因 PostgreSQL 引擎不可用尚未运行。
- macOS 构建不能在 Windows 主机验收，需 macOS runner。
- 正式 100–200 条内容安全语料和系统打印对话框属于后续阶段；现阶段只验收隐私、举报、屏蔽、运营审核和导出预览规则。

完整命令、故障排查和记录规则见 [`PHASE0-RUNBOOK.md`](./PHASE0-RUNBOOK.md)，逐项台账见 [`config/test-ledger.csv`](../config/test-ledger.csv)。
