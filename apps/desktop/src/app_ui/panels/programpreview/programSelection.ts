/**
 * 程序预览面板的**选中集判据**（D266 / 规划 §15.4）。
 *
 * ## 为什么单列一个零依赖模块
 *
 * 与媒体预览的拆法同源（`mediaPreviewSelection.ts` 头注释）：**判据与 React 钩子分离**。
 * 选中集本身存在 `AppContext`（跨面板共享），本文件只回答"这一次手势要把选中集变成什么"
 * ——它是**纯函数**，门禁可以直接驱动它，而不必渲染 React。
 *
 * ## 一条容易写错的地方：Shift 范围必须按**当前显示顺序**
 *
 * 面板的排序是前端的（`programData.ts` 的"翻完再排序"），而且「跟随源」还会把命中项
 * **置顶**（`programLink.partitionByLink`）。因此"用户看到的顺序" ≠ `program.list`
 * 的返回顺序 ≠ `sortPrograms` 的原始顺序。
 *
 * 用户按住 Shift 点第二个格子时，他要的是"**屏幕上**这两格之间的所有格子"。
 * 传入原始顺序会让范围跨到别处去——这不是"顺序略有不同"，而是**选错了东西**。
 * ⇒ 本模块的所有范围判据都只吃 `order`（面板算好的显示顺序），并且**只按 `order` 的下标**算。
 */

/** 点击时按下的修饰键（与 `mediaPreviewSelection.SelectModifiers` 同形）。 */
export interface ProgramSelectModifiers {
  shift: boolean;
  ctrl: boolean;
}

/**
 * 一段闭区间范围（含两端）的 id 列表（**按 `order` 的顺序**）。
 *
 * 两端任一不在 `order` 里时返回空数组——"锚点已被筛掉 / 已不在当前列表里"是
 * 合法且常见的情形（跟随源、筛选、取消登记都会让锚点消失），此时**不能**猜一个
 * 位置出来：猜出来的范围会把用户没指过的条目选上。
 */
export function rangeIds(
  order: readonly string[],
  from: string,
  to: string,
): string[] {
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return [];
  const [start, end] = a <= b ? [a, b] : [b, a];
  return order.slice(start, end + 1);
}

/**
 * 这一次点击之后**新的选中集**。
 *
 * 三条分支与资源管理器 / 媒体预览同口径：
 *
 * | 手势 | 结果 |
 * | --- | --- |
 * | 无修饰 | 单选（清空其余） |
 * | `Ctrl` | 切换单项（其余不动） |
 * | `Shift` + 有锚点 | 从锚点到当前项的**连续范围**（**按显示顺序**），其余清空 |
 *
 * ## `Shift` 但锚点不可用时的退化方向
 *
 * 退化成**单选**，不是 `Ctrl` 切换、也不是"整个列表"。
 * 理由：锚点丢失时用户仍是在"指这一格"，单选是这个手势最少假设的解释；
 * 而"全选"会在锚点被筛选掉之后把几百个格子一起选中——那是这个手势**从未请求过**的事。
 *
 * ## 返回新集合，不改入参
 *
 * `current` 是 `AppContext` 里的不可变集合。就地改会让 React 看不到变化
 * （引用没换），表现是"点了没反应"。
 */
export function selectProgramIds(
  current: ReadonlySet<string>,
  fileId: string,
  order: readonly string[],
  anchor: string | null,
  mods: ProgramSelectModifiers,
): Set<string> {
  // Shift：范围选择（按**显示顺序**，见文件头）。
  if (mods.shift) {
    if (anchor !== null && anchor !== fileId) {
      const range = rangeIds(order, anchor, fileId);
      if (range.length > 0) return new Set(range);
    }
    // 锚点不可用（或就是自己）⇒ 退化单选，不猜范围。
    return new Set([fileId]);
  }
  // Ctrl：切换单项，其余不动。
  if (mods.ctrl) {
    const next = new Set(current);
    if (next.has(fileId)) next.delete(fileId);
    else next.add(fileId);
    return next;
  }
  // 无修饰：单选。
  return new Set([fileId]);
}

/**
 * 这一次手势之后**锚点该落在哪**。
 *
 * 标准口径（资源管理器 / 媒体预览一致）：
 * - 无修饰与 `Ctrl`：锚点移到被点的这一项；
 * - `Shift`：锚点**保持不动**——否则第二次 Shift 点选会以上一次的范围终点为起点，
 *   范围越来越窄，用户"往回调"时会发现怎么也选不回原来那段。
 */
export function selectionAnchorAfter(
  anchor: string | null,
  fileId: string,
  mods: ProgramSelectModifiers,
): string | null {
  if (mods.shift) return anchor ?? fileId;
  return fileId;
}

/** 方向键在网格里的移动方向（roving tabindex 的最小版）。 */
export type ProgramFocusKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

/**
 * 方向键的下一个焦点项（`null` = 这个键不该由本函数处理）。
 *
 * 口径：
 * - `ArrowLeft` / `ArrowUp`：前一个；`ArrowRight` / `ArrowDown`：后一个；
 * - `Home` / `End`：首 / 尾；
 * - **越界即停在原地**（不环绕）——与图像查看器的 `stepIndex` 同一条口径
 *   （"到头就停"是资源管理器的行为；环绕会让用户按了很久又回到开头却看不出来）。
 *
 * 「当前焦点不在列表里」（列表刚被筛选 / 跟随源换了顺序）时：向前取**第一项**、
 * 向后取**最后一项**。这不是猜位置，而是"从这一端开始"——比返回 `null`
 * （按下去毫无反应）更接近用户的预期。
 */
export function stepProgramFocus(
  order: readonly string[],
  current: string | null,
  key: ProgramFocusKey,
): string | null {
  const n = order.length;
  if (n === 0) return null;
  const index = current === null ? -1 : order.indexOf(current);
  switch (key) {
    case "Home":
      return order[0];
    case "End":
      return order[n - 1];
    case "ArrowLeft":
    case "ArrowUp":
      if (index < 0) return order[0];
      return order[Math.max(0, index - 1)];
    case "ArrowRight":
    case "ArrowDown":
      if (index < 0) return order[n - 1];
      return order[Math.min(n - 1, index + 1)];
    default:
      return null;
  }
}
