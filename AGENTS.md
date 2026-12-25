# 仓鼠颊（Hamster Pouch）工程协作指南

本仓库采用**「文档契约先行 + 单一事实来源 + 自动化门禁闭环」**的工程模式。无论是人类开发者还是 AI 编码代理，开展任何代码构建任务前，请严格遵循以下标准化流程（完整规范见 [docs/spec/development-workflow.md](docs/spec/development-workflow.md)）。

## 1. 构建前：先读文档，再动代码

1. 通读全局约束：[docs/architecture/overview.md](docs/architecture/overview.md)、[docs/architecture/file-structure.md](docs/architecture/file-structure.md)、[docs/architecture/decision-checklist.md](docs/architecture/decision-checklist.md)。
2. 根据改动域查阅 [docs/spec/](docs/README.md#2-权威规范清单docsspec) 下对应的域规范（命令事件、面板、控件、设置、蓝图、数据库、模块边界、DTO、插件等）。
3. 检查 [tools/gate-coverage.json](tools/gate-coverage.json)，了解相关目录与门禁分层（`text` / `compile` / `local-data`）。

## 2. 构建中：守住单一事实来源与质量底线

- **跨层类型生成**：修改 `crates/hp-dto` 后运行 `pnpm generate:types`。
- **声明镜像生成**：修改 `packages/config` 中的设置 / 面板 / 控件后，按需运行 `pnpm gen:setting-facts`、`pnpm gen:panel-facts`、`pnpm gen:control-facts`。
- **新建面板强制规划蓝图与 MCP**：每新建内置面板（新增 `BUILTIN_PANEL_IDS` 项），必须同步规划其蓝图节点角色与 MCP 工具集，在 `packages/config/src/panelMcpPlans.ts` 登记 `BUILTIN_PANEL_PLANS`（若刻意不暴露自身 MCP 工具，必须填写 `mcpRationale`），并补齐对应 Rust MCP 工具实现。
- **编码与体积约束**：UTF-8 无 BOM + LF 行尾；单文件不超过 1200 行（建议控制在 800 行内）；TS 禁止 `any` / `@ts-ignore`；Rust 生产代码避免裸 `unwrap()` / `expect()`。
- **测试补齐**：前端纯逻辑模块在同级目录补充 `*.test.ts`（`pnpm test:frontend`）；Rust 领域逻辑与集成行为在 `crates/*/tests/` 或 `*_tests.rs` 补充测试。

## 3. 构建后：更新文档对齐代码事实并过门禁

1. **同步文档**：根据改动范围更新 `docs/spec/*.md`、`docs/architecture/file-structure.md`、`docs/architecture/decision-checklist.md`、[README.md](README.md) 以及本地对账文档（若存在）。
2. **本地快速验收**：
   - `pnpm typecheck`
   - `pnpm test:frontend`
   - `pnpm check:doc-facts`、`pnpm check:doc-status`、`pnpm check:encoding`、`pnpm check:gate-coverage`、`pnpm check:workflow-sync`、`pnpm check:mcp`
3. **提交与推送**：
   - `git commit` 时 `pre-commit` 会自动执行 `rustfmt --check`、`typecheck`、`test:frontend` 与全部 `text` 档门禁。
   - `git push` 时 `pre-push` 会自动执行 `compile` 档门禁（含 `pnpm check:clippy`、`pnpm check:types`、`pnpm check:control-facts`）及双 Cargo workspace 全量测试。
