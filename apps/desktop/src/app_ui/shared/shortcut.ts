/**
 * 可自定义快捷键的规范化、录制与匹配纯逻辑。
 *
 * 格式约定：修饰键固定顺序 `Ctrl` / `Alt` / `Shift` / `Meta` + 主键名（如 `Escape`、
 * `Alt+ArrowLeft`、`Ctrl+Backspace`）。兼容 `Esc` 别名。
 */

export interface KeyboardEventLike {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
}

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);

function normalizeKeyToken(raw: string): string {
  const token = raw.trim();
  if (!token) return "";
  const lower = token.toLowerCase();
  if (lower === "esc" || lower === "escape") return "Escape";
  if (lower === "ctrl" || lower === "control") return "Ctrl";
  if (lower === "alt" || lower === "option") return "Alt";
  if (lower === "shift") return "Shift";
  if (lower === "meta" || lower === "cmd" || lower === "command" || lower === "win") {
    return "Meta";
  }
  if (lower === "space" || token === " ") return "Space";
  if (lower === "arrowleft" || lower === "left") return "ArrowLeft";
  if (lower === "arrowright" || lower === "right") return "ArrowRight";
  if (lower === "arrowup" || lower === "up") return "ArrowUp";
  if (lower === "arrowdown" || lower === "down") return "ArrowDown";
  if (lower === "backspace") return "Backspace";
  if (lower === "enter" || lower === "return") return "Enter";
  if (lower === "tab") return "Tab";
  if (token.length === 1) return token.toUpperCase();
  if (/^f([1-9]|1[0-2])$/i.test(token)) return token.toUpperCase();
  return token;
}

/** 规范化用户或设置里存储的快捷键字符串；为空或非法返回空串。 */
export function normalizeShortcut(raw: string | null | undefined): string {
  if (!raw) return "";
  const parts = raw
    .split("+")
    .map(normalizeKeyToken)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return "";
  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let main = "";
  for (const part of parts) {
    if (part === "Ctrl") ctrl = true;
    else if (part === "Alt") alt = true;
    else if (part === "Shift") shift = true;
    else if (part === "Meta") meta = true;
    else main = part;
  }
  if (!main) return "";
  const out: string[] = [];
  if (ctrl) out.push("Ctrl");
  if (alt) out.push("Alt");
  if (shift) out.push("Shift");
  if (meta) out.push("Meta");
  out.push(main);
  return out.join("+");
}

/** 从键盘事件生成标准化快捷键字符串；单独按修饰键或 IME 组合输入时返回 `null`。 */
export function shortcutFromEvent(ev: KeyboardEventLike): string | null {
  if (ev.isComposing) return null;
  if (MODIFIER_KEYS.has(ev.key)) return null;
  const main = normalizeKeyToken(ev.key);
  if (!main) return null;
  const out: string[] = [];
  if (ev.ctrlKey) out.push("Ctrl");
  if (ev.altKey) out.push("Alt");
  if (ev.shiftKey) out.push("Shift");
  if (ev.metaKey) out.push("Meta");
  out.push(main);
  return out.join("+");
}

/** 判断键盘事件是否精确命中给定快捷键绑定。 */
export function matchesShortcut(
  ev: KeyboardEventLike,
  binding: string | null | undefined,
): boolean {
  const normalized = normalizeShortcut(binding);
  if (!normalized) return false;
  const current = shortcutFromEvent(ev);
  return current !== null && current === normalized;
}
