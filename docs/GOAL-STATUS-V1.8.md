# v1.8 Goal 状态

更新时间：2026-10-30

本轮已完成并推送：

- **G0 基础 token**：共享颜色、字体、间距、圆角、动效、断点和 44px 触控目标已集中到 `packages/ui/src/tokens.ts`；Dialog 和 Button 使用系统无衬线层级。
- **G1 主壳**：移动端和 mobile-web 只保留 `回响 / 书 / 社区 / 我的` 四个底部入口；设置和素材从“我的”进入。桌面侧栏保留助手、邮册、素材和设置。
- **G2 回响与书**：回响改为内容优先的空态和收敛动作；书页改为真实统计、目录/最近页和小封面；删除伪章节、营销空态和硬编码示例统计。
- **G3 双面画像**：新增 `DualPortrait`，桌面左右、移动上下，默认 50/50，拖动吸附到 0/50/100，160px 融合带、96px 液体玻璃带，支持单面记录范围、方向键无障碍操作和 reduced motion。
- **G4 动效首版**：阅读翻页支持 360ms / reduced-motion 120ms / 用户关闭动效；共享 motion token 已统一，邮册收起信件提供 680ms 邮箱投递动画和可跳过操作。
- **G5 设置与来信**：供应商、自动整理、设备同步、费用账单默认折叠为标题+状态；来信状态统一为未读/已回/已合上，空态统一为“还没有内容”。
- **文案 lint**：清除 v1.8 禁止的英文 eyebrow、内部产品名和旧引导语；社区空态统一为“还没有内容”。
- **截图回归**：已生成 [`.work/v18-screens`](/F:/AI/life-scribe/.work/v18-screens)，包含桌面和 mobile-web 的回响、书、社区、我的、设置、素材，以及桌面的助手和邮册。

验证结果：`pnpm --filter @life/mobile typecheck`、`pnpm --filter @life/ui typecheck`、`pnpm format:check`、`git diff --check` 通过；Windows 完整 E2E（desktop + mobile-web）最终 72/72 通过，单元测试 44 文件 / 279 项通过。

仍待完成：信鸽 900ms 发送路径尚未接入真实发信流程、Note9 独立 development build 相机黑帧复测，以及 Windows 原生 APK 的 Gradle 依赖下载和逐屏真机验收。Android 原生项目与阻塞证据见 [ANDROID-DEVELOPMENT.md](./ANDROID-DEVELOPMENT.md)。
