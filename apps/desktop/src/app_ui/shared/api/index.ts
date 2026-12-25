/**
 * app_ui API 层聚合入口 — 包装所有 Tauri invoke 调用，按域拆分后统一重导出。
 *
 * 命令名 snake_case；参数键 camelCase（Tauri v2 自动映射）。
 */

export * from "./repo";
export * from "./source";
export * from "./album";
export * from "./file";
export * from "./book";
export * from "./color";
export * from "./tag";
export * from "./rating";
export * from "./layout";
export * from "./plugin";
export * from "./taglib";
export * from "./fsops";
export * from "./blueprint";
export * from "./interfacePages";
export * from "./panelMarks";
export * from "./mcp";
export * from "./music";
export * from "./player";
export * from "./program";
export * from "./stats";
export * from "./app";
export * from "./assistant";
export * from "./update";
export * from "./manga";
export * from "./work";
export * from "./system";
