# 仓鼠颊（Hamster Pouch）文档中心

本目录按「规范 / 决策 / 架构 / 路线图 / 缺陷」分层管理项目文档。

> 文本格式要求：所有文档统一 **UTF-8 无 BOM**、**LF** 行尾（由 `pnpm check:encoding` 与 git 钩子检查）。

## 1. 目录导航

| 目录 / 文件 | 定位 | 是否入库 | 说明 |
| --- | --- | --- | --- |
| [architecture/overview.md](architecture/overview.md) | 架构总览 | 是 | 合并已确认决策的入口文档，描述总体分层、核心概念与当前范围 |
| [architecture/decision-checklist.md](architecture/decision-checklist.md) | 决策清单 | 是 | 按编号 `D1..Dn` 沉淀的架构与产品决策台账 |
| [architecture/file-structure.md](architecture/file-structure.md) | 文件结构 | 是 | 仓库目录、模块职责与文件拆分约定 |
| [spec/](spec/) | 域规范 | 是 | 门禁直接校验的权威规范（面板、控件、设置、蓝图节点、命令事件、Schema、模块边界等） |
| [rfc/](rfc/) | RFC 决策记录 | 是 | 已定稿的专题设计方案（`0001`–`0013`） |
| [图片管理.md](图片管理.md) | 早期设计备忘 | 是 | 最初的本地图像管理概念备忘（历史参考） |
| `roadmap/` | 路线图与阶段计划 | 否（本地） | 各阶段施工计划与会话启动文档 |
| `issues/` | 缺陷与已知问题 | 否（本地） | 已发现缺陷的登记、证据与闭环记录 |
| `architecture/implementation-status.md` | 实现状态对账 | 否（本地） | 规范 ↔ 代码逐条盘点台账 |
| `architecture/command-event-drift.md` | 命令事件对账 | 否（本地） | 文档契约 / 后端注册 / 前端调用三方对账 |
| `architecture/schema-drift.md` | Schema 对账 | 否（本地） | 迁移 SQL / 规范 / Rust 存取层对账 |

## 2. 权威规范清单（`docs/spec/`）

| 文档 | 内容 | 关联门禁 |
| --- | --- | --- |
| [panel-standard.md](spec/panel-standard.md) | 内置面板注册表与插件面板声明规范 | `pnpm check:panels`、`pnpm check:doc-facts` |
| [control-standard.md](spec/control-standard.md) | 面板内部 26 种标准控件 schema 与校验 | `pnpm check:controls`、`pnpm check:doc-facts` |
| [ui-foundation-standard.md](spec/ui-foundation-standard.md) | 前端基础设计规范（色彩明度、圆角、控件尺寸与布局美学） | — |
| [blueprint-node-standard.md](spec/blueprint-node-standard.md) | 12 种内置蓝图节点类型、端口与边规则 | `pnpm check:blueprint-nodes`、`pnpm check:doc-facts` |
| [settings-standard.md](spec/settings-standard.md) | 「全部设置」系统界面与设置注册表 | `pnpm check:settings`、`pnpm check:settings-ui` |
| [commands-events.md](spec/commands-events.md) | Tauri 命令与事件契约目录 | `pnpm check:commands`、`pnpm check:event-names` |
| [database-schema.md](spec/database-schema.md) | 全局库 / 仓库库 / 词库 SQLite 表结构与迁移策略 | `pnpm check:db-boundary` |
| [module-boundaries.md](spec/module-boundaries.md) | Rust crate 与前端模块依赖边界 | `pnpm check:core-structure`、`pnpm check:stores` |
| [plugin-standard.md](spec/plugin-standard.md) | 插件 manifest 契约、信任等级与贡献点 | `pnpm check:plugin-wire`、`pnpm check:manifest` |
| [shared-types.md](spec/shared-types.md) | `hp-dto` → `packages/shared-types` 类型生成约定 | `pnpm check:types` |
| [readme-standard.md](spec/readme-standard.md) | 仓库根 `README.md` 结构与写作口径规范 | — |
| [development-workflow.md](spec/development-workflow.md) | 代码构建前读文档、构建后对齐文档的标准化工程流程 | `pnpm check:workflow-sync` |

## 3. RFC 专题索引（`docs/rfc/`）

| 编号 | 主题 |
| --- | --- |
| [0001](rfc/0001-file-identity-and-hash.md) | 文件身份与内容哈希（BLAKE3 + dHash） |
| [0002](rfc/0002-virtual-album-semantics.md) | 虚拟相册语义（固定型 / 跟随源型 / 同步相册） |
| [0003](rfc/0003-repository-isolation.md) | 仓库隔离边界 |
| [0004](rfc/0004-plugin-system.md) | 插件系统架构与信任模型 |
| [0005](rfc/0005-media-capabilities.md) | 视频、音频与媒体能力 |
| [0006](rfc/0006-tag-dictionary.md) | 多语言 tag 词库 |
| [0007](rfc/0007-blueprint.md) | 蓝图节点式显隐与组布局控制 |
| [0008](rfc/0008-tag-libraries.md) | tag 四库体系（总库 / 关系 / 分类 / 多语言别名） |
| [0009](rfc/0009-plugin-distribution.md) | 插件分发格式与校验 |
| [0010](rfc/0010-panel-and-node-registration.md) | 面板与蓝图节点注册 + 「全部设置」 |
| [0011](rfc/0011-layout-presets-and-repo-binding.md) | 布局预设与仓库绑定 |
| [0012](rfc/0012-app-self-update.md) | 应用原地自更新与回滚 |
| [0013](rfc/0013-image-render-backends.md) | 图像渲染后端 |

## 4. 文档维护与门禁

修改文档或同步代码与文档时，可运行以下门禁校验：

```powershell
pnpm check:encoding      # 校验 UTF-8 无 BOM 与 LF 行尾
pnpm check:doc-status    # 校验 docs/ 下无未决状态措辞
pnpm check:doc-facts     # 校验规范中的定量事实与代码派生值一致（面板数/控件数/节点数/迁移数）
pnpm check:status        # 校验 implementation-status.md 计数与路径引用（仅本地存在时）
```
