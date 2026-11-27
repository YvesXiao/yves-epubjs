# WebView 83 集中兼容计划

目标：由 core 统一提供标准 API 兼容层，业务代码保留标准 API 调用。

架构：同步加载 core-js/stable，再加载 FormatJS Intl.Segmenter polyfill；core 与 demo 构建目标为 chrome83。FormatJS 依赖纳入 core 转译，避免发布产物引用未经降级的新语法。入口标记副作用，防止消费端 tree-shaking 删除初始化。

## 行为约束

| 状态                           | 操作                 | 结果                                 |
| ------------------------------ | -------------------- | ------------------------------------ |
| 缺少 replaceAll、at、Segmenter | 导入 core            | 同步补齐后才能调用阅读器             |
| 原生 Segmenter 可用            | 导入 core            | 保留原生构造器                       |
| 兼容层已初始化                 | 重复导入或创建阅读器 | 使用已就绪 API                       |
| 资源加载中                     | 完成回填             | 原有代际检查继续生效，字符串替换可用 |
| 已关闭或切书                   | 旧资源返回           | 原有 generation 屏障继续拦截         |

用户入口为包导入与 LayoutEngine；同步初始化没有中间可交互状态。副作用是当前 JS realm 的标准 API 补齐。RN 旧补丁等新 core 接入并验证后再移除。

## 实施与验证

1. 新建集中 polyfills 模块，配置依赖、初始化顺序及 sideEffects。
2. core 构建与 demo 消费构建固定 chrome83；业务代码保持现有调用。
3. 缺失 API 环境验证重复替换、数组负索引、组合字符、emoji 和实际 Pretext 排版；原生环境验证 Segmenter 保留。
4. 发布检查加入缺失 API 下 ESM/CJS 加载；浏览器产物检查初始化保留。
5. 执行 typecheck、lint、测试、build、包检查和包体积检查。根据实测记录集中 polyfill 的体积成本。

回归风险：Unicode 分词边界差异、初始化被移除、依赖语法未降级、全局补齐的副作用与包体积增长。模拟 API 缺失覆盖已知运行时条件；最终设备验收仍需真实 WebView 83。

## 2026-11-27 验证记录

生产构建浏览器用例 `opens and navigates with missing WebView 83 APIs` 通过。页面启动前删除 String.prototype.replaceAll、Array.prototype.at 和 Intl.Segmenter 后，可以打开 EPUB、通过目录切到 Chapter Two，三个 API 均被补齐，页面脚本异常列表为空。

该用例使用当前 Playwright Chromium，验证 API 缺失条件下的真实页面行为。ADB 当前没有在线设备，Android WebView 83 的内核兼容验收仍待执行。

集中兼容层的体积成本：demo gzip 401309 bytes，超过原预算 117309 bytes；预算脚本已明确增加兼容额度。FormatJS 的泰文分词边界与原生实现存在差异，设备验收需要覆盖泰文窄行。
