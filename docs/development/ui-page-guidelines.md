# Console 与插件页面开发规范

新增页面时，从最接近的列表、详情或表单实例开始。Console 负责把用户的主题偏好应用到页面根节点，`@modelsphere/ui` 提供 token 和公共组件，功能模块或插件负责业务数据、权限和交互含义。

## 1. 选择基准与接入方式

| 开发位置 | 做法 | 参考 |
| --- | --- | --- |
| Console 功能模块 | 从 `@modelsphere/ui` 具名导入组件。页面沿用宿主加载的基础样式、Tailwind preset 和主题偏好。 | [推理服务列表](../../web/src/modules/inferences/InferenceList.tsx) |
| 远程插件 | 使用同样的具名导入，通过 `definePluginConfig` 构建。SDK 把 UI 导入映射到宿主实例，插件页面可以直接使用表格的筛选上下文和主题。插件自有 Tailwind 类用共享 preset 编译，把生成的 CSS 随插件交付，选择器限定到插件范围。 | [插件开发与样式交付](plugins.md)、[SDK 共享导入](../../web/packages/plugin-sdk/src/shared-imports.ts) |
| 维护公共 UI | 在锁定的 Rise 版本中查 token、组件源码和页面实例。以锁文件中的 `files` 为同步范围，其中列出了源文件、目标文件和本地适配。其余组合组件按 ModelSphere 的公开 API 使用。 | [Rise 锁定清单](../../web/packages/ui/rise.lock.json)、[公共 UI 的同步方式与页面对照表](../../web/packages/ui/README.md) |

## 2. 按含义选 token

先判断颜色要告诉用户什么，再挑组件变体。切换主题时，交互强调随主色变化；运行状态和业务结果保留各自的含义。

| 页面需要表达什么 | 使用方式 | 模型服务示例 |
| --- | --- | --- |
| 当前可操作、被选中或被关联 | 链接用 `text-primary`，主操作用默认 `Button`，键盘焦点沿用组件的 `ring`。局部强调用 `primary` 的浅底和半透明边框。 | A100 标签平时用 `Badge variant="outline"`；匹配时文字用主色，边框用 50% 主色，底色用 10% 主色。 |
| 一整行与当前对象匹配 | 从主色和卡片底色派生背景。本次关联行采用 `color-mix(in oklab, var(--primary) 6%, var(--card))`，指针直接悬停该行时提高到 10%。 | 聚焦父行的 A100 标签，高亮同一服务中的 A100 实例。切换到紫色主题时，两处同时变紫。 |
| 静态属性、运行状态、业务结果 | 型号与类别优先用中性 `outline`。动态状态用带文字的 `StatusIndicator`。业务结果由调用方选 `Badge` 的语义变体。 | 「已就绪」用成功色。「调优」按产品约定默认用 `success`，包括未提供提升率和提升率为零；仅在提升率小于零时用 `warning`。 |
| 背景、文字、间距与圆角 | 页面和面板使用 `bg-surface-page`、`bg-card`，正文和辅助文字使用 `text-foreground`、`text-muted-foreground`。优先使用组件的尺寸变体及 preset 的间距、圆角和字体档位。 | 页面从宿主继承明暗色、密度和圆角；插件无需再保存一份主题选择。 |

把主题从橙色切到紫色时，服务名称、焦点和关联高亮应一起变化，正负提升仍能用文字及状态色辨认。[主题变量的应用](../../web/src/shell/theme/contract.ts) · [公共表格的行样式](../../web/packages/ui/src/components/resource-table.tsx)

## 3. 按页面类型复用布局

| 页面类型 | 组件组合与约定 | 可运行实例的源码 |
| --- | --- | --- |
| 资源列表 | 顶层放 `PageBanner`，下方内容区容纳 `ResourceTable`。搜索和 `FilterSelect` 进 `filters`，创建或部署进 `toolbarLeft`，刷新、列设置、分页交给表格。名称与「详情」使用同一条包含资源标识和命名空间的路由，展开箭头只控制子行。 | [InferenceList](../../web/src/modules/inferences/InferenceList.tsx) |
| 资源详情 | `DetailHeader` 放名称、状态、返回和主要操作；有多个内容区时用 `Tabs`、`PanelTabs` 与 `TabsContent`。概览字段用 `SectionCard`、`PropertyList`，成员列表继续用 `ResourceTable`。 | [InferenceDetail](../../web/src/modules/inferences/InferenceDetail.tsx) |
| 创建或编辑抽屉 | `SheetHeader` 放标题与说明，`SheetBody` 承载可滚动表单，`SheetFooter` 放取消、提交。页面负责字段验证、未保存的更改、权限和提交结果。 | [DeploySheet](../../web/src/modules/inferences/components/DeploySheet.tsx) |

下面是列表页的 JSX 骨架。例中的 `rows` 是调用方按 `query` 筛选后的数据，`columns`、文案和操作权限也由页面提供。

```tsx
import { Button, Input, PageBanner, ResourceTable } from "@modelsphere/ui";

// 放在页面组件的返回值中
<div className="flex h-full min-h-0 flex-col bg-surface-page">
  <PageBanner title={title} />
  <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
    <ResourceTable
      height="fill"
      toolbarLayout="inline"
      rowKey="id"
      columns={columns}
      data={rows}
      loading={loading}
      filters={
        <Input type="search" placeholder={searchLabel} value={query}
          onChange={(event) => setQuery(event.currentTarget.value)} />
      }
      toolbarLeft={canCreate && <Button onClick={openCreate}>{createLabel}</Button>}
    />
  </div>
</div>
```

- 父容器提供高度，内容区用 `min-h-0` 让表体滚动。服务端分页时传 `mode="remote"`、当前页、每页条数、总数和翻页回调。筛选条件改变时回到第一页。
- 筛选区的共享 `Input` 会在聚焦时展开，并响应系统的减少动态效果偏好。页面管理查询值、可选条件、已选条件及清除行为。[筛选输入框](../../web/packages/ui/src/components/ui/input.tsx)
- 示例中的自有布局类在插件中按其构建配置加作用域。例如模型服务插件将 `flex` 写为 `fleet:flex`，`ResourceTable`、`Input` 等宿主组件使用相同的 props。

## 4. 决定业务组件放在哪里

评审一个候选公共组件时，先写出它需要的 props。如果标题、值、视觉状态、插槽和回调就能描述组件，可复用已有公共组件，或把多个调用方共有的表现提到 `@modelsphere/ui`。如果实现需要解释资源类型、查 API、判权限、拼业务路由或匹配父子对象，把这部分留在所属插件或 Console 功能模块。

| 需求 | 公共层负责 | 业务层负责 |
| --- | --- | --- |
| 名称可以进入详情 | `ResourceNameCell`、`ValueText` 提供名称、标识、截断与复制的排版。 | 根据资源名和命名空间生成目标地址，名称链接和操作列共用；保留键盘导航。 |
| 硬件标签与实例行联动 | `Badge` 提供标签形状和变体，`ResourceTable` 提供展开区。 | 模型服务插件的 `HardwareTag` 与 `FleetHardwareProvider` 按服务、型号、成员匹配激活对象，同时响应鼠标和键盘。 |
| 配方调优、服务开关机 | `Badge`、`StatusIndicator`、`Button`、确认对话框负责呈现。 | 插件解释提升率和运行阶段，决定颜色、文案、可用操作、权限与请求。 |

例如，模型服务插件可以用下面的组件统一列表、快速创建和部署确认中的提升率判定。调用方决定配方是否已调优，公共 `Badge` 接收最终的 `variant`。

```tsx
import { Badge } from "@modelsphere/ui";

// 放在插件内。label 由调用方提供，例如「调优」或「调优 -3%」。
function TuningBadge({ uplift, label }: { uplift?: number; label: string }) {
  const variant = uplift !== undefined && uplift < 0 ? "warning" : "success";
  return <Badge variant={variant}>{label}</Badge>;
}
```

新增公共能力时，同时核对 UI 包的具名导出和目标 Console 宿主提供的版本。[公共导出](../../web/packages/ui/src/index.ts) · [宿主 UI 接入](../../web/src/shell/global-sdk/host.tsx)

## 5. 提交前如何验证

| 改动 | 验证 |
| --- | --- |
| 修改锁定的 token 或组件 | 在 `console/web` 执行 `npm run ui:check`。与本地上游检出比对时用 `npm run ui:check -- --upstream /path/to/rise-global`，随改动审阅锁定版本和适配差异。 |
| 新增 Console 页面或插件页面 | 运行对应工程的类型检查和构建。用两种主色和深色模式检查链接、焦点与状态色；用键盘操作搜索、名称链接与展开按钮。列表覆盖加载、错误、空结果、有数据，以及窄屏下的滚动和分页。 |
| 修改远程插件样式 | 在本地 Console 中打开安装后的插件，确认宿主实际提供了本次的 JS 和 CSS。用同一条业务数据验证宿主主题切换、标签与关联行是否同步。 |
