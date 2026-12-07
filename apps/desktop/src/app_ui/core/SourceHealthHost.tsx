/**
 * 路径健康状态的**宿主**（D258）：在 `AppContext.Provider` 内部取一次全仓库的
 * 源路径状态，写进模块级 store。
 *
 * ## 为什么需要一个独立组件
 *
 * `useSourceHealth` 依赖 `useApp()`（仓库 id / 刷新计数），因此它**必须**跑在
 * `AppContext.Provider` 里面；而 `AppUiApp` 自己在 Provider **外面**——在那里调 hook
 * 会抛「useApp 必须在 AppContext.Provider 内使用」。这与 `InterfacePagesHost` 是
 * 同一类问题，处理方式也相同：拆成子组件，天然落在 Provider 之内。
 *
 * ## 为什么它渲染 `null`
 *
 * 它不画任何东西，只负责一次取数。放进 `AppUiApp` 的渲染树里纯粹是为了拿到
 * Provider 的上下文——把它做成「有副作用的组件」而不是「有 UI 的组件」是刻意的：
 * 将来若要加一个「路径失效」的角标，这里就是它的家。
 */

import type { JSX } from "react";

import { useSourceHealth } from "./useSourceHealth";

export function SourceHealthHost(): JSX.Element | null {
  useSourceHealth();
  return null;
}
