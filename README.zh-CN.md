# Yves EPUB 阅读器引擎

[English](README.md) | 简体中文

`yves-epubjs` 是一个面向浏览器的 TypeScript EPUB 阅读器引擎。你可以用 [`@yves-epub/core`](packages/core/README.zh-CN.md) 在自己的界面里打开和渲染 EPUB，也可以先运行 React Demo 体验阅读功能。

引擎负责阅读，书架、文件来源、账号、数据存储、界面和外链策略由宿主应用决定。

## 运行 Demo

建议使用与 CI 一致的 Node.js 20 和 pnpm 10。在仓库根目录执行：

```bash
pnpm install
pnpm dev
```

打开 Vite 输出的地址，选择一个 `.epub` 文件，即可切换滚动或分页模式、通过目录跳转，或搜索书中的文本。

## 接入你的应用

```bash
pnpm add @yves-epub/core
```

传入已挂载且有明确高度的容器，以及用户选中的 `File`。引擎也接受 `Blob`、`ArrayBuffer` 和 `Uint8Array`。

```ts
import { EpubReader } from "@yves-epub/core"

export async function mountReader(container: HTMLElement, file: File) {
  const reader = new EpubReader({
    container,
    preferences: { mode: "scroll" }
  })

  try {
    await reader.open(file)
    await reader.render()
    return reader
  } catch (error) {
    reader.destroy()
    throw error
  }
}
```

阅读界面卸载时调用 `reader.destroy()`。如果在同一个界面换书，复用现有实例，再调用一次 `open()` 和 `render()`。完整的接入示例见 [Demo 阅读控制器](packages/demo/src/use-reader-controller.ts)。

### 接入常用阅读功能

| 你想做什么               | 从这些 API 入手                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| 目录跳转、书内链接和翻页 | `goToTocItem()`、`goToHref()`、`next()`、`prev()`、`goToPage()`                                |
| 保存和恢复阅读位置       | 订阅 `relocated`；用 `open(input, { initialLocator })` 或 `restoreLocation()` 恢复             |
| 全书搜索和结果跳转       | `search()`、`goToSearchResult()`                                                               |
| 管理书签和批注           | `createBookmark()`、`restoreBookmark()`、`createAnnotationFromSelection()`、`setAnnotations()` |
| 调整排版或切换阅读模式   | `submitPreferences()`                                                                          |
| 排查布局或渲染问题       | `getRenderMetrics()`、`getRenderDiagnostics()`、`getVisibleSectionDiagnostics()`               |

阅读位置、书签、批注和偏好由宿主保存，引擎不负责持久化。书籍专属的数据可以用 `getPublicationId()` 返回的标识作为存储键。远程嵌入资源默认被阻止，按需设置 `allowExternalEmbeddedResources`；外链点击则由 `onExternalLink` 单独处理。

### 选择渲染策略

`renderStrategy` 在创建 `EpubReader` 时设置，与滚动（`scroll`）或分页（`paginated`）模式独立。切换渲染策略需要创建新实例。

| 策略             | 行为                                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hybrid`（默认） | 按章节在 Canvas 和 DOM 之间选择，在内容需要时使用 DOM。                                                                                                                     |
| `dom`            | 所有章节都以 DOM 渲染。                                                                                                                                                     |
| `canvas`         | 只用 Canvas 渲染，不自动回退。书中包含固定版式章节、封面或单图页时，`open()` 会在替换当前书籍之前抛出 `UnsupportedCanvasSectionError`。复杂流式 CSS 的效果可能与 DOM 不同。 |

在 Demo 地址后加上 `?renderStrategy=hybrid`、`?renderStrategy=dom` 或 `?renderStrategy=canvas`，可以对照三种策略。

## 开发与验证

| 目录                             | 内容                                        |
| -------------------------------- | ------------------------------------------- |
| [`packages/core`](packages/core) | EPUB 解析、书籍模型、阅读运行时、排版和渲染 |
| [`packages/demo`](packages/demo) | Vite + React Demo 和 Playwright 冒烟测试    |
| [`test-fixtures`](test-fixtures) | EPUB 样本与回归测试资源                     |

```bash
pnpm ci:check                    # 格式、类型、lint、测试、构建和包检查
pnpm exec playwright install chromium
pnpm test:e2e                    # 浏览器冒烟测试，自动启动 Demo 服务
```

进一步阅读：[核心包指南](packages/core/README.zh-CN.md)、[公开 API 边界](docs/architecture/core-public-api.md)、[渲染流程](docs/rendering-flow.md)。

## 支持范围

引擎不处理 DRM/LCP、OPDS 书目、Media Overlay（音文同步）或内置朗读。固定版式和双页跨页已有基础支持，上线前建议用实际书源验证。
