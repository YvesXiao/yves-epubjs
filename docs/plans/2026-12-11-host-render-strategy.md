# 宿主渲染策略实施计划

**目标：** 宿主创建 `EpubReader` 时选择 `hybrid`、`dom` 或 `canvas`，默认行为不变，不支持热切换。

**实现：** 在 `ReaderOptions` 增加独立于阅读模式和偏好的 `renderStrategy`，构造时保存。沿用分页、滚动和章节路由，不改渲染器实现。Demo 通过 `?renderStrategy=dom|canvas|hybrid` 演示；不修改 RN/Harmony 宿主或锁文件。

| 状态 × 操作                                 | 结果                                                                             |
| ------------------------------------------- | -------------------------------------------------------------------------------- |
| 默认或 `hybrid` × 渲染                      | 保留硬性 DOM 路由和复杂度分析                                                    |
| `dom` × 分页、滚动或切换阅读模式            | 章节视觉输出为 DOM；允许现有内部测量、容器和控制层                               |
| `canvas` × 打开兼容书                       | 分页和滚动都以 Canvas 输出章节内容；并非出版社复杂 CSS 的等价渲染                |
| `canvas` × 打开含固定版式、封面或单图页的书 | 检出首个不支持章节，在提交新书、发出 `opened` 前拒绝；宿主可以提示并新建混合实例 |
| 打开中 × 销毁或另一本书先打开               | 沿用出版物代际就绪屏障，不提交旧结果或发事件                                     |

## 实施与验收

1. 在 `packages/core/src/model/types.ts` 和 `packages/core/src/runtime/reader.ts` 加入策略类型与构造快照；在根入口明确导出 `UnsupportedCanvasSectionError`，更新公共符号快照。
2. 在 `reader-runtime-api-controller.ts` 解析后、提交前检查严格 Canvas；用同一规则维护 `reader-runtime-render-controller.ts` 的默认混合路由。错误暴露首个章节的 href 和原因。
3. 增加生命周期测试（失败不提交新书），并在 Demo 浏览器测试验证三种策略、分页/滚动、目录跳转和不支持提示。已有模式切换和真实书用例保留。
4. 执行 `rtk proxy pnpm ci:check` 与 `rtk proxy pnpm test:e2e`，确认大小预算、包产物、旧浏览器 polyfill 探针和默认混合回归。真实书和 RN/Harmony 真机验证单独记录，不能用 Demo 代替。

## 验证结果

- `pnpm ci:check` 通过，Vitest 487 项通过；Playwright 11 项通过，3 项因未配置外部 EPUB 跳过。
- 章节交界重绘保留显式 locator 的章节归属；如果恢复的视口锚点位于另一章或章节间隙，不会再用显式锚点覆盖已恢复的滚动偏移。
- 区分开书请求与已提交出版物的代际。严格 Canvas 拒绝新书后，旧书正在等待字体的模式切换仍可完成；成功换书或销毁仍会使旧操作失效。
- 未修改 RN/Harmony 宿主，未发布新版本。
