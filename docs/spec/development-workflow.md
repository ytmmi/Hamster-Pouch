# 代码构建流程规范

状态：正式草案。本文规定在本仓库进行需求开发、重构与缺陷修复时的标准化工程流程，确保「先理解架构再动代码，改完代码必对齐文档事实」。

## 1. 流程总览

```text
1. 构建前阅读文档  ──▶  2. 构建中守住单源与边界  ──▶  3. 构建后对齐文档事实  ──▶  4. 门禁与测试验收
```

## 2. 阶段一：代码构建前（阅读文档，理解架构）

在修改代码或新增模块前，必须先确认当前架构约束与既有决策，避免重复造轮子或破坏模块边界：

1. **必读架构入口**（了解全仓分层、目录约定与已裁决约束）：
   - [docs/architecture/overview.md](../architecture/overview.md)：总体分层与核心概念。
   - [docs/architecture/file-structure.md](../architecture/file-structure.md)：目录结构、单文件 ≤ 1200 行、单一职责与按域归类原则。
   - [docs/architecture/decision-checklist.md](../architecture/decision-checklist.md)：按 `D1..Dn` 沉淀的产品与架构决策（避免推翻已确认口径）。
2. **按改动域精读对应规范**（见下表，涉及哪个域就读哪份规范）：

| 改动域 | 必读规范 | 对应门禁 |
| --- | --- | --- |
| Tauri 命令与事件 | [docs/spec/commands-events.md](commands-events.md) | `pnpm check:commands`、`pnpm check:event-names` |
| 面板注册、设置与 UI | [docs/spec/panel-standard.md](panel-standard.md) | `pnpm check:panels`、`pnpm check:panel-facts` |
| 26 种标准控件 | [docs/spec/control-standard.md](control-standard.md) | `pnpm check:controls`、`pnpm check:control-facts` |
| 「全部设置」与设置项 | [docs/spec/settings-standard.md](settings-standard.md) | `pnpm check:settings`、`pnpm check:setting-facts`、`pnpm check:settings-ui` |
| 蓝图节点与连线规则 | [docs/spec/blueprint-node-standard.md](blueprint-node-standard.md) | `pnpm check:blueprint-nodes`、`pnpm check:blueprint-connect` |
| 数据库 Schema 与迁移 | [docs/spec/database-schema.md](database-schema.md) | `pnpm check:db-boundary` |
| Rust / 前端模块依赖边界 | [docs/spec/module-boundaries.md](module-boundaries.md) | `pnpm check:core-structure`、`pnpm check:stores` |
| 跨层 DTO 类型生成 | [docs/spec/shared-types.md](shared-types.md) | `pnpm check:types` |
| 插件契约与签名分发 | [docs/spec/plugin-standard.md](plugin-standard.md) | `pnpm check:plugin-wire`、`pnpm check:manifest` |
| 基础视觉与对比度规范 | [docs/spec/ui-foundation-standard.md](ui-foundation-standard.md) | `pnpm check:ui-foundation` |
| 根 README 更新 | [docs/spec/readme-standard.md](readme-standard.md) | — |

3. **专题设计先行**：若涉及跨层架构调整或新子系统，先在 `docs/rfc/` 查阅或沉淀专题 RFC，再进入编码。

## 3. 阶段二：代码构建中（单一事实来源与质量底线）

1. **单一事实来源（Single Source of Truth）**：
   - 修改跨层 DTO（[crates/hp-dto](../../crates/hp-dto)）后，必须运行 `pnpm generate:types` 同步生成 `packages/shared-types/`，禁止手改生成产物。
   - 修改 `packages/config` 下的设置/面板/控件声明后，必须运行对应生成命令：`pnpm gen:setting-facts`、`pnpm gen:panel-facts`、`pnpm gen:control-facts`。
   - **新建内置面板强制规划蓝图节点与 MCP 工具**：每新增 `BUILTIN_PANEL_IDS` 项，必须在 [packages/config/src/panelMcpPlans.ts](../../packages/config/src/panelMcpPlans.ts) 的 `BUILTIN_PANEL_PLANS` 中登记 `blueprintRole`、`blueprintNotes` 与 `mcpTools`（若刻意不开放自身 MCP 工具则必须填写 `mcpRationale`），并补齐对应后端 MCP 工具实现。
   - 修改默认蓝图后，必须运行 `pnpm generate:blueprint-fixture` 同步夹具。
2. **代码质量与边界**：
   - 前端（TypeScript）：严禁使用 `any`、`@ts-ignore`、`@ts-expect-error`；新增纯逻辑工具与 Store 需补充 `*.test.ts` 单元测试（`pnpm test:frontend`）。
   - 后端（Rust）：生产代码严禁新增裸 `.unwrap()` / `.expect()`；遵循 `hp-core` 零外部运行时依赖、`hp-db` 仅提供骨架等边界；双 Cargo workspace 均须保持 `clippy` 零 warning。
   - 文本与文件体积：所有源文件与文档统一 UTF-8 无 BOM + LF 行尾；单文件禁止超过 1200 行（建议拆分至 800 行以内）。
3. **新增顶层目录或门禁脚本**：必须同步登记至 [tools/gate-coverage.json](../../tools/gate-coverage.json)，否则 `pnpm check:gate-coverage` 会拦截。

## 4. 阶段三：代码构建完毕（更新文档对齐代码事实）

代码修改完成后，必须对照下表将变更同步回文档，做到**同一次提交内文档与代码事实一致**：

| 代码变更内容 | 必须同步更新的文档 / 动作 |
| --- | --- |
| 新增 / 修改 / 废弃 Tauri 命令或事件 | 更新 [docs/spec/commands-events.md](commands-events.md) |
| 新增 / 修改面板、控件、设置、蓝图节点 | 更新对应 `docs/spec/*.md`（含定量事实句式）并运行对应 `gen:*-facts` |
| 新增 SQLite 迁移或变更表结构 | 更新 [docs/spec/database-schema.md](database-schema.md) |
| 新增 / 拆分子模块、变更目录职责 | 更新 [docs/architecture/file-structure.md](file-structure.md) 与受影响门禁脚本的源码路径 |
| 形成新的架构 / 产品设计裁决 | 在 [docs/architecture/decision-checklist.md](decision-checklist.md) 追加编号 `Dn` |
| 功能、脚本命令、环境要求或依赖变更 | 按 [docs/spec/readme-standard.md](readme-standard.md) 同步更新 [README.md](../../README.md) |
| 本地对账账本存在时（`docs/architecture/implementation-status.md` 等） | 同步更新其中的路径、行号证据与计数，确保 `pnpm check:status` 通过 |

## 5. 阶段四：门禁与测试验收

1. **提交前验证**（与 `tools/hooks/pre-commit` 对齐，秒级）：
   - `pnpm typecheck`（覆盖 `apps/desktop` 与 `packages/*`）
   - `pnpm test:frontend`
   - `pnpm check:encoding`、`pnpm check:line-count`、`pnpm check:doc-status`、`pnpm check:doc-facts`、`pnpm check:gate-coverage`、`pnpm check:workflow-sync`、`pnpm check:mcp` 及受影响域的 `check:*`（提交时 `pre-commit` 会自动跑全量 `text` 档门禁与 `rustfmt --check`）。
2. **推送前验证**（与 `tools/hooks/pre-push` 对齐，分钟级）：
   - `compile` 档门禁：`pnpm check:clippy`、`pnpm check:types`、`pnpm check:control-facts`、`pnpm check:fmt`
   - 全量 Rust 测试：`cargo test --workspace --all-targets` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets`
3. **禁止绕过门禁**：不得为图省事使用 `--no-verify` 提交未通过校验的代码，也不得通过放宽门禁断言来掩盖真实缺陷。
