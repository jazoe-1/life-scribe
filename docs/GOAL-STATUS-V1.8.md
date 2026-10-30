# v1.8 Goal 状态

更新时间：2026-10-30

本轮已完成并推送：

- **G0 基础 token**：共享颜色、字体、间距、圆角、动效、断点和 44px 触控目标已集中到 `packages/ui/src/tokens.ts`；Dialog 和 Button 使用系统无衬线层级。
- **G1 主壳**：移动端和 mobile-web 只保留 `回响 / 书 / 社区 / 我的` 四个底部入口；设置和素材从“我的”进入。桌面侧栏保留助手、邮册、素材和设置。
- **G2 回响与书**：回响改为内容优先的空态和收敛动作；书页改为真实统计、目录/最近页和小封面；删除伪章节、营销空态和硬编码示例统计。
- **G3 双面画像**：新增 `DualPortrait`，桌面左右、移动上下，默认 50/50，拖动吸附到 0/50/100，160px 融合带、96px 液体玻璃带，支持单面记录范围、方向键无障碍操作和 reduced motion。
- **文案 lint**：清除 v1.8 禁止的英文 eyebrow、内部产品名和旧引导语；社区空态统一为“还没有内容”。
- **截图回归**：已生成 [`.work/v18-screens`](/F:/AI/life-scribe/.work/v18-screens)，包含桌面和 mobile-web 的回响、书、社区、我的、设置、素材，以及桌面的助手和邮册。

验证结果：`pnpm --filter @life/mobile typecheck`、`pnpm --filter @life/ui typecheck`、`pnpm format:check`、`git diff --check` 通过；完整 Windows E2E 在固定 preview server 下为 68/72，通过修正书页选择器和双面画像移动高度后，书页 8/8、portrait 2/2 通过。

仍待完成：阅读翻页 360ms/120ms 分段动效、邮册投递 680ms/900ms 动效、设置页面分组收敛、完整社区/来信文案收尾、Note9 独立 development build 相机黑帧复测，以及 Windows 原生和真机的逐屏截图验收。
