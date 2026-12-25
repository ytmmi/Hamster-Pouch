# 命令与事件契约

状态：正式草案。本文定义命令与事件的载荷契约，供 Tauri 桥接层与前端共享类型实现参考；载荷字段可按实现细化，但不得修改已确认决策（D6 AI 覆盖规则、D7 命令命名）。

## 1. 命名规则

- 核心域命令使用 `domain.action` 风格（决策 D7），例如 `repo.open`、`source.scan`、`album.sync`。
- 插件命令使用 `plugin.{pluginId}.{action}` 命名空间。
- 所有插件命令必须携带仓库上下文，并经过启用状态与能力授权校验（RFC 0004）。
- Tauri 桥接层只做参数校验、权限检查、调用 crate、转发事件；不承载业务规则。
- **事件名**：契约里沿用点分（如 `scan.progress`），但 **Tauri 2 的线上事件名不允许点号**
  （只允许 `[A-Za-z0-9\-/:_]`）。因此两侧都在**唯一入口**把 `.` 映射为 `:`
  （`scan.progress` → `scan:progress`）：后端 `commands/shared/events.rs`（D201 前是单文件 `commands/shared.rs`）的 `wire_event` /
  `EmitHp::emit_hp`，前端 `app_ui/shared/events.ts` 的 `listenHp` / `emitHp`。
  与命令侧 `domain.action` ↔ `domain_action` 是**同一条口径**。由 `pnpm check:event-names` 守护。
  （缺陷 0022：事件侧此前漏了这层映射，且发送失败被 `let _ =` 吞掉，整族事件静默失效。）

## 2. 通用载荷约定

- 请求/响应均为 JSON；响应统一包装为 `{ ok, data?, error? }`。
- 所有长任务返回任务 ID，并通过 `task.*` 与进度事件推进。
- 真实文件操作（`fsops.*`）必须返回操作记录 ID。

```ts
// 统一错误模型
interface HpError {
  code: string;      // validation | not_found | permission | plugin | io | conflict
  message: string;
  details?: Record<string, unknown>;
}
```

### 2.1 迁移状态与推进方式（D76，2026-09）

**现状（2026-09 更新）**：**基础设施与第一批命令已落地**——
`apps/desktop/src-tauri/src/commands/shared/response.rs` 提供 `ApiResponse<T>` / `ApiError` / `api_from_hp`，
`crates/hp-core/src/error.rs` 的 `HpError::code()` 给出 D76 的**闭集错误码**，
前端 `apps/desktop/src/app_ui/shared/api/response.ts` 提供统一解包层 `unwrapApi` 与
`code → i18n` 文案映射（三套语言都有 `error.code.*` 键）；**调用侧的唯一出口**是
`apps/desktop/src/app_ui/shared/api/call.ts` 的 `invokeApi<T>(command, args?)`（D204）。
**已按新口径落地**：`setting.get/set/list/reset`（见 3.13）与 `plugin.panelSchema` / `plugin.validateControl`（见 3.11）。
**D76 已收尾（2026-11-14 复核）**：桥接层 144 条 `#[tauri::command]` **全部**返回 `ApiResponse<T>`（126 条）或 `ApiAsync<T>`（18 条），**0 条裸返回**，`hp_err_to_string` 只剩 `ApiAsync` 的内部通道；前端 `test_ui` 的 22 处裸 `invoke` 也在 D182 改成 `invoke<ApiResponse<T>>(...).then(unwrapApi)`；**D204 起这批手抄全部收进 `call.ts`**——`app_ui/shared/api/*.ts` 与 `test_ui/api/*.ts` 的 163 处统一写成 `invokeApi<T>(...)`，`unwrapApi` 的调用点只剩 `call.ts` 一处。逐条差异见 `docs/architecture/command-event-drift.md` 与第 3 节各表的「迁移状态」列。

**两处**有意的**排序调整**（不改 D76 的批次口径，只说明实际执行顺序）：

- `setting.*` 提前落地：契约 3.13 的规则③（插件项不满能力返回 `permission`）**只有在结构化错误下**才对前端可判定，因此这一组必须先于 `repo/layout` 批完成包装；
- `plugin.panelSchema` / `plugin.validateControl` 是**新增命令**，按上表"新增命令一律直接按新口径实现"处理，因此 `plugin.*` 呈现「两条已包装、其余裸返回」的**显式半迁移态**——每行都标注了状态，不属于模糊态。

**决策**：**保留本节契约**（不改文档去迁就代码），并按下述方式推进：

| 规则 | 内容 |
| --- | --- |
| 新增命令 | `setting.*` / `panel.*` 及 RFC 0010 相关命令**一律直接按新口径实现**（包装 + `HpError`），不留技术债 |
| 旧命令迁移批次 | **file → album → source → tag → ~~media~~（2026-11-11 退役，D163）→ plugin → blueprint → ai → fsops → repo/layout**；每批同时改后端桥接层与前端 `api/*` 封装与类型 |
| **文档标注义务** | 迁移完成前，第 3 节每条命令**必须**标注其当前是「已包装」「裸返回」还是「未实现（契约先行）」，**不得**让文档停在"说了包装、实际裸返回"的模糊态 |
| 错误文案 | `HpError.message` **仅作诊断**；前端**不得**直接显示它，必须按 `code` 走 i18n 键渲染（D27：三套语言，主流错误串直显会导致错误提示无法切换语言） |

### 2.2 事件载荷字段名统一驼峰（D77，2026-09）—— ✅ 已落地

- 全部事件 DTO 统一 `#[serde(rename_all = "camelCase")]`；前端事件类型随之改驼峰（`apps/desktop/src/app_ui/shared/types/events.ts`）。
- 理由：命令侧的 Tauri v2 IPC 参数本就是 camelCase ↔ snake_case 自动映射，事件统一驼峰后**全局只留一套心智**；本节第 4 节事件表一直是驼峰，无需改动。
- **落地情况（2026-09）**：本批给 10 个事件 DTO 补上该属性——
  `commands/source.rs` 的 6 个（`scan.progress` / `scan.completed` / `scan.error` /
  `source.unmount.progress` / `source.unmount.completed` / `source.unmount.error`）、
  `commands/album.rs` 的 2 个（`album.sync.progress` / `album.sync.conflict`；2026-09 追加 `album.sync.failed`，同带该属性）、
  `commands/color.rs` 的 `color.extracted`、`commands/repo.rs` 的 `setting.changed`；
  `blueprint.changed` / `plugin.changed` / `plugin.error` **原本就合规**。
- **前端同批改完**：`events.ts` 全部改驼峰；监听点 `core/taskStore.ts`（6 条）、
  `panels/ColorPanel.tsx`、`shared/blueprintRuntime.ts`、`core/AppUiApp.tsx`、
  `settings/SettingsApp.tsx` 一并核对（`test_ui` 的三个面板同步）。
- **不经 Rust DTO 的事件**：`repo.changed` / `panel.restore` 由**前端自己 emit**（一直是驼峰）；
  不受本规则影响（`media.surface.click` 已于 2026-11-11 随 D163 删除）。
- **防回归**：`pnpm check:commands` 断言「每个 `emit(..., Dto {` 的结构体定义都带该属性」
  且 `events.ts` 里没有蛇形字段。

## 3. 命令目录

### 3.1 `repo.*`

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `repo.create` | 创建仓库 | `{ name, dbPath? }` | `{ ok, data: { repoId } }` | **已包装** | **D76 批次 `repo/layout`（最后一批，2026-09）已迁移**。线上 `data` 是 `{id,name,schema_version}`；空名 → `validation`；路径非合法 UTF-8 也报 `validation`（原先 `.expect("路径非 UTF-8")` 会 panic，已改） |
| `repo.open` | 打开仓库 | `{ repoId }` | `{ ok, data: { repoId, name, schemaVersion } }` | **已包装** | 线上 `data` 是 `{id,name,schema_version}`；仓库不存在 → `not_found`。**D256**：打开成功后**同步执行一次启动期数据检查**（格式归一 + 完整性清理，结果见事件 `data.check`），失败只记日志、**不阻断开仓** |
| `repo.close` | 关闭仓库 | `{ repoId }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`（序列化为 `null`） |
| `repo.list` | 列出已注册仓库 | `{}` | `{ ok, data: { items } }` | **已包装** | 线上 `data` 是裸 `RepoListItem[]` |
| `repo.backup` | 备份仓库库 | `{ repoId, destPath }` | `{ ok, data: { backupId } }` | **已包装** | 线上 `data` 是裸字符串；空目标路径 → `validation`；建目录/复制失败 → `io`；**前端封装本批一并补上**（此前只有代码没有封装） |
| `repo.rename` | 重命名仓库 | `{ repoId, name }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`；空名 → `validation`；若改的是当前打开仓库，同时同步仓库库 meta |
| `repo.delete` | 删除仓库（仅注册与仓库库文件） | `{ repoId }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`；仓库不存在 → `not_found` |
| `repo.setDefault` | 设为默认仓库（启动自动打开） | `{ repoId }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()` |
| `repo.getDefault` | 读取默认仓库 ID | `{}` | `{ ok, data: { repoId \| null } }` | **已包装** | 线上 `data` 是裸 `string \| null` |

关键错误：`not_found`（仓库不存在）、`conflict`（仓库库损坏需重建/导出）、`io`（路径不可写）。

`repo.delete` 删除当前打开仓库时先关闭；不删除真实媒体源文件（D26）。

### 3.1.1 `layout.*`（布局预设与仓库绑定）

RFC 0011：布局是**应用级预设**（`layout_presets`，一份布局 = 一行，各层在 `layers_json` 内），
仓库通过 `layout_bindings` 可选覆盖；解析链 = 仓库绑定 → `app_settings['layout.default']` → 前端内建形状。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `layout.save` | 保存预设内**当前层**那一格（无预设则新建） | `{ name, layoutJson, layerKey?, blueprintIds? }` | `{ ok, data: LayoutItem }` | **已包装** | `layerKey` 缺省 = `""`（层无关）；`blueprintIds` 省略则不动绑定。线上 `data` 字段为蛇形 `layer_keys` / `blueprint_ids` / `updated_at`；结构不合法 → `validation` |
| `layout.list` | 列出全部应用级预设（最新在前） | `{}` | `{ ok, data: LayoutItem[] }` | **已包装** | 线上 `data` 是裸 `LayoutItem[]` |
| `layout.get` | 读取预设某层布局 JSON | `{ name, layerKey? }` | `{ ok, data: string \| null }` | **已包装** | 当前层缺失回退该预设的 `""` 层；**不跨预设**借行；预设不存在 → `not_found` |
| `layout.rename` | 重命名预设 | `{ name, newName }` | `{ ok, data: null }` | **已包装** | 默认指针与绑定按 id 引用，自动跟随；空新名 → `validation`；重名 → `conflict`；同名 no-op |
| `layout.delete` | 删除预设 | `{ name }` | `{ ok, data: null }` | **已包装** | **命中应用级默认或任一仓库绑定 → 拒绝**（`validation`） |
| `layout.setDefault` | 设为应用级默认 | `{ name }` | `{ ok, data: null }` | **已包装** | 预设不存在 → `not_found` |
| `layout.getDefault` | 读取生效布局名 | `{ repoId? }` | `{ ok, data: string \| null }` | **已包装** | 给 `repoId`：绑定优先、否则应用级默认（即解析链前两层）；都没设 → `null` |
| `layout.blueprints` | 读取预设绑定的蓝图 id | `{ name }` | `{ ok, data: string[] }` | **已包装** | 预设不存在 → `not_found` |
| `layout.bindRepo` | 设置/清除仓库覆盖 | `{ repoId, name? }` | `{ ok, data: null }` | **已包装** | `name` 省略或空串 = 清除绑定（回到应用级默认）；预设不存在 → `not_found` |
| `layout.export` | 导出预设为 JSON 文本 | `{ name, path? }` | `{ ok, data: string }` | **已包装** | 格式 `{ format: "hamster-pouch.layout", version: 1, name, layers, blueprintIds }`；给 `path` 则同时写文件（Rust 侧 `std::fs`，I/O 失败 → `io`） |
| `layout.import` | 导入 JSON 文本/文件为新预设 | `{ json?, path? }` | `{ ok, data: LayoutItem }` | **已包装** | 校验 format/version/layers 与布局结构（非法 → `validation`）；重名自动追加 `-2` / `-3`…，**不覆盖、不改绑定** |
| `layout.ensureSeed` | 首次运行播种出厂布局 | `{ name, layersJson, blueprintIds? }` | `{ ok, data: { seeded, replaced, name } }` | **已包装** | 仅当库里没有任何预设时插入（`origin='seeded'`）；已存在时只替换**未被用户改动**的播种预设（开发版手动更新默认布局后写入 `app_settings['layout.dev_override']`，重启跳过自动覆写） |
| `layout.syncBuiltin` | 开发版（Alpha/dev）强制同步内置出厂默认布局 | `{ name, layersJson, blueprintIds? }` | `{ ok, data: { seeded, replaced, name } }` | **已包装** | 仅 `pipeline === "dev"` 放行；正式版返回 `validation` 错误；同时清除 `layout.dev_override` 标记 |

布局不再按仓库隔离（D1 的"按仓库"口径由本表取代，见 RFC 0011 / decision-checklist）；
**每层一份布局**（D53 延续：`layers_json[layer_key]`），保存/套用都针对**当前层**；
重命名按 id 跟随、删除命中默认/绑定即拒绝。

### 3.2 `source.*`

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `source.mount` | 挂载媒体源（UI 只传选取的文件夹路径） | `{ repoId, localPath, alias?, parentSourceId? }` | `{ ok, data: { sourceId } }` | **已包装** | **D76 批次 `source` 已迁移**（2026-09）。线上 `data` 是完整 `SourceItem`（文档写 `{ sourceId }`）；空路径 → `validation` |
| `source.unmount` | **完全卸载**媒体源（后台任务，不可恢复） | `{ repoId, sourceId }` | `{ ok, data: { taskId } }` | **已包装** | 异步命令用 `ApiAsync`；线上 `data` 是裸 `taskId` 串。空 `sourceId` → `validation`；已有任务在跑 → `conflict`；未打开仓库 → `not_found`。任务的失败经 `source.unmount.error` 事件上报 |
| `source.unmount.preview` | 完全卸载影响预估（只读，供警告弹窗） | `{ repoId, sourceId }` | 见下 | **已包装** | 线上 `data` 的相册元素字段为 `album_id`（文档写 `albumId`） |
| `source.rename` | 重命名别名（**仅添加后**） | `{ repoId, sourceId, alias }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`（序列化为 `null`） |
| `source.scan` | 扫描/索引媒体源 | `{ repoId, sourceId, full? }` | `{ ok, data: { taskId } }` | **已包装** | 异步命令用 `ApiAsync`；线上 `data` 是裸 `taskId` 串；已有任务在跑 → `conflict` |
| `source.list` | 列出媒体源 | `{ repoId }` | `{ ok, data: { items } }` | **已包装** | 线上 `data` 是裸 `SourceItem[]` |
| `source.tree` | 列出媒体源目录树 | `{ repoId }` | `{ ok, data: { nodes } }` | **已包装** | 线上 `data` 是裸 `SourceTreeNode[]`；**被排除的子目录（D149）不出现**。**D264 起每个节点多两个字段**：`isProgram`（这个目录**是不是已登记的程序根**——源面板的右键菜单据此分档）与 `programFileId`（该程序行的 `files.id`，供「取消登记」用；程序根的**后代**也带**拥有**它们的那个程序行 id）。判据是**前缀比对**（`a/b` 命中 `a/b` 自身与 `a/b/...`），与扫描器的剪枝判据**同一份清单** |
| `source.exclusions` | 列出被排除的子目录 | `{ repoId, sourceId? }` | `{ ok, data: { items } }` | **已包装** | 省略 `sourceId` = 整个仓库（面板据此决定「取消排除」是否出现） |
| `source.exclude` | **排除**一个子目录（含全部后代，软排除） | `{ repoId, sourceId, relativePath }` | `{ ok, data: { items } }` | **已包装** | `items` = 该源排除后的最新清单。源不存在 → `not_found`；空路径 / 含 `.` `..` 段 → `validation`；重复排除幂等（不刷新 `excluded_at`） |
| `source.unexclude` | 取消排除（逐个勾选恢复） | `{ repoId, sourceId, relativePaths }` | `{ ok, data: { removed, items } }` | **已包装** | `removed` = 实际删掉的排除行数；`items` = 该源剩余清单；空数组 → `removed: 0`（不是错误） |
| `source.health` | 列出各源的**路径三态** + 相册的可疑源映射（**只读**） | `{ repoId }` | `{ ok, data: { items, suspectAlbumSourceIds } }` | **已包装** | **D258 新增**。`items` = 逐源的 `{ sourceId, rootState, fileCount, pathInvalid }`，`rootState` ∈ `available`（在线）/ `deleted`（路径被删除）/ `offline`（盘没插）。判据只有一条：**父目录还在不在**（`hp_scanner::classify_source_root`）。`suspectAlbumSourceIds` = 相册 id → 该相册成员中**路径可疑**的源 id。源不存在 / 仓库未打开 → `not_found` |
| `source.relocate` | 把源指向**新的本地路径**（源目录被删除 / 移走后） | `{ repoId, sourceId, localPath }` | `{ ok, data: { sourceId, localPath, fileCount } }` | **已包装** | **D258 新增**。**不删任何一行**：索引行原样留着，下一轮扫描靠**移动识别**（内容哈希一致 + 旧路径已消失）接回原 id，标签 / 评分 / 相册成员因此不丢。路径不是现存目录 → `validation`；源不存在 → `not_found` |

> **本批的 D76 落地细节**：`source.*` 七条 + `task.*` 四条（见 3.7）一并包装；
> `source.exclusions` / `source.exclude` / `source.unexclude` 是 2026-11 追加的三条（D149），
> 同样是同步命令、同样返回 `ApiResponse`，**不发事件、不占长任务闸门**——排除只是往一张小表里
> 写一行，没有需要进度上报的工作量。
> 两个长任务命令（`source.scan` / `source.unmount`）是**异步命令**，用 `ApiAsync`
> （Tauri 对含引用的 async 命令强制要求 `Result`，包装仍落在成功值里）。
> 错误码口径：空路径 / 空 ID → `validation`；未打开仓库 → `not_found`；
> **已有任务正在进行 → `conflict`**（原先是裸串，前端无法区分"忙"与"参数错"）；
> 仓库锁中毒 → `io`。事件里的 `error` 字段仍是诊断串（事件契约形状不变）。

`source.unmount.preview` → `{ fileCount, albums[{ albumId, name, members }], memberCount, tagCount,
ratingCount, colorCount, aiUndoCount, syncAlbumCount, childSourceCount }`。

### 3.2.1 源路径的三态（D258）

**为什么要有三态**：源根目录不在，此前一律被当作「源离线」整源跳过。于是「文件夹被删掉」与
「移动硬盘没插」成了同一件事——前者是**该清的陈旧索引**，后者是**该等的离线盘**。
混在一起的后果是：路径已被删除的源，它的旧索引永远停在 `missing_status = 0`，
界面照常显示一排点不开的空格子，而点源、点相册**都不会触发任何清理**。

**判据只有一条：父目录还在不在**（`hp_scanner::classify_source_root`，单一实现）：

| 根目录 | 父目录 | 状态 | 含义 | 动作 |
| --- | --- | --- | --- | --- |
| 在 | — | `available` | 在线 | 正常遍历与校验 |
| 不在 | **在** | `deleted` | **路径被删除**（文件夹被删掉或被移走） | 整源索引行**置缺失位**（不删行）；点该源/相册时自动发起一次「扫描-基础」 |
| 不在 | 不在 | `offline` | **源离线**（盘没插、网没连） | **整源跳过**，一行都不动 |

**为什么「路径被删」只置位、不删行**：根目录没了，库里的行**很可能只是搬走了**
（文件还在磁盘上，只是换了位置）。置位后行仍在库里、标签 / 评分 / 相册成员也仍在；
用户用 `source.relocate` 把源指向新位置后，下一轮扫描靠**移动识别**
（内容哈希一致 + 旧路径已消失）把行接回**原 id**，用户数据因此完整回来。
真删留到「重新定位之后、源根目录重新可用时」的那一轮扫描（D233 的两步法不变）。

**`missing_status` 分两档（这是 D258 的关键取舍）**：

| 档 | 含义 | 谁写的 | 谁能删它 |
| --- | --- | --- | --- |
| `1` | **文件确实没了**——上一轮**完整遍历**确认过它不在磁盘上 | 源扫描 | 下一轮完整遍历仍不在 → **真删** |
| `2` | **源根目录被删除**——只 stat 了一下，**根本没遍历过**，文件可能只是搬走了 | 启动检查 / 扫描的「根目录被删」分支 | **只有一次完整遍历**才能把它升级成 `1`；升级后的**下一轮**才真删 |

**为什么必须分两档**：混为一谈的后果是**真删用户数据**——开发数据的「音乐」源重新定位后，
启动检查会在扫描的移动识别之前把那 256 行连同 256 条相册成员与 1 条评分一起删掉，
移动识别根本没机会把它们接回原 id。启动检查**只 stat、不遍历**，因此**没有资格**下
「文件确实没了」的结论；它能下的结论只有「源根目录没了」。

**三处消费方，同一条口径**：

| 位置 | 行为 |
| --- | --- |
| 启动期完整性检查（`data_check::missing`） | `deleted` → 整源置缺失位；`offline` → 整源跳过 |
| 源扫描（`Scanner::scan_source_inner`） | `deleted` → 置缺失位并如实回报 `rootMissing`（**不报错**）；`offline` → 报 `not_found`（「源离线」） |
| 界面点击（`source.health` + `core/sourceHealthStore.ts`） | 只有 `deleted` 的源在点击时自动发起「扫描-基础」；`offline` 与 `available` 都不扫 |

**为什么点健康源不扫描**：增删改的检测是**实时监听 + 定期全量校验兜底**（D9）的职责；
点一下就起长任务会让界面很吵。点源只切换视图。

**为什么点相册的范围是「该相册有成员、且路径可疑的源」**：相册成员可跨源，
把健康大源一起扫了既慢又没必要。`source.health` 的 `suspectAlbumSourceIds` 就是这个映射，
界面点相册时**不必再查一次库**。

**完全卸载语义（用户已确认的口径）**：`source.unmount` 是后台任务，带进度浮窗，
在**一个事务**里删除该源在本仓库的**全部数据**，最后删除源记录：

| 表 | 处理 |
| --- | --- |
| `files`（`source_id`） | 删除文件索引 |
| `file_tags` / `file_auto_tags`（`file_id`） | 删除人工 / 自动 tag 关联（`tags` 词条实体保留） |
| `ratings` / `color_refs`（`file_id`） | 删除评分与色彩参考 |
| `album_member`（`file_id`） | 删除相册成员关系 |
| `ai_tag_undo`（`file_id`） | 删除 AI 覆盖撤销记录（可撤销的 tag 已不存在） |
| `album_sync_rule` / `album_sync_state`（`source_id`） | 删除规则与状态；对应跟随相册 **kind 降级为 `fixed`**（否则相册会指向已删除的源） |
| `sources.parent_source_id`（自引用） | **子源摘挂**为顶层源（子源是独立对象，不连带删除） |
| `sources` | 删除源记录本身 |

**磁盘上的真实文件一律不动**（D26）。刻意保留的仓库级数据：`tags` / `tag_relations`（tag 词条与关系）、
`albums`（用户对象，成员已清空）、`blueprints`、`repo_meta`、`ops_history`（操作审计留痕），
以及按内容哈希寻址、跨源共享的缩略图缓存。

删除顺序自下而上（子表 → `files` → 其它引用 `sources` 的表 → `sources`），
因为 `foreign_keys = ON`。取消时**整个事务回滚**（不会留半清理状态）；重试幂等。

卸载前必须先 `source.unmount.preview` 取影响面，并弹**警告弹窗**（与进度浮窗同款卡片样式）
如实告知将删除的条目数与受影响相册。

事件：`source.unmount.progress`（`phase` ∈ `counting`/`syncRules`/`children`/`derived`/`files`/`source`，
`total = 0` 表示该阶段总数未知）、`source.unmount.completed`
（`{ cancelled, files, tags, ratings, colors, members, syncAlbums, childSources }`）、`source.unmount.error`。

**历史"离线"能力仍在**（不删数据的 `RepoDb::unmount_source`：`mounted = 0`），仅供**历史离线行**与
恢复场景使用，界面上的「卸载」走完全卸载。相关读取规则不变，且是历史数据的兜底：

- `source.list` / `source.tree` 只返回在线源（`mounted = 1`）。
- `file.query` 与相册可见成员（`AlbumService::visible_members`）过滤离线源。
- 跟随源相册的根源离线时同步为空操作（否则 `mirror` 会误清空相册）。
- `source.mount` 遇到同仓库内路径相同且**当前离线**的行会复用它（翻回在线、保留原别名），
  避免重建源 ID 导致旧索引与解释数据变成取不回的孤儿。

**子目录排除语义（D149，2026-11，用户已确认的口径）**：右键一个**子文件夹**选「排除」，
它连同全部后代从目录树与媒体库视图里消失；右键**源根**选「取消排除」弹出被排除清单，
逐个勾选恢复（附「全部恢复」）。与「卸载」的对照是本功能的全部要点：

| | 卸载（`source.unmount`） | 排除（`source.exclude`） |
| --- | --- | --- |
| 范围 | 整个源 | 源内某个子目录（含后代） |
| 数据 | 删索引 / 标签 / 评分 / 色彩 / 相册成员 | **一行不删**，只写 `source_exclusion` |
| 可逆 | 不可恢复（磁盘文件除外） | 取消排除即刻原样还原（含标签与评分） |
| 树上呈现 | 源消失 | 该子树消失（用户口径：完全不显示，不做灰显） |
| 命令形态 | 后台长任务 + 进度浮窗 + 3 条事件 | 同步命令，无事件 |
| `source.list` / 图标 | 源不再出现 | 源照常在列，只是 `file_count` 变小 |

- 语义是**路径前缀**：排除 `a/b` 会连带藏着 `a/b/c`，但 **`a/bc` 不受影响**。
- **扫描仍遍历被排除的目录，但只建索引**（D164）：拒绝的是"跳过遍历"，不是"照常处理"——
  若扫描不遍历，增量扫描会把既有行判成 `missing` 并清掉，那等于删除数据，与"软排除"自相矛盾。
  因此遍历照旧，但命中的行只写索引（路径 / 类型 / 大小 / 时间 / 标记）：**不读内容、不算内容哈希、
  不算感知哈希、不取调色板、不 probe 媒体信息、不出缩略图**，落库时 `files.index_only = 1`。
- **排除时当场清衍生产物**：`source.exclude` 写完排除记录后必跑一次
  `purge_excluded_derivatives`（`crates/hp-scanner/src/derivatives.rs`）：按内容哈希分组，**同一哈希只要还
  有可见行引用就整组跳过**（缓存按哈希分片、跨路径共享，删了会连累没被排除的那份）；其余组把缓存
  按哈希删掉（`ThumbnailCache::purge_hash`），并把该子树这些行标成 `index_only = 1`、清空
  `content_hash` / `perceptual_hash` / `media_info_json`（`thumb_status` 归 0）。清理失败不阻断命令，
  下次扫描再收敛（扫描开始时也会跑一次，兜住上次失败或外部改动）。
- **取消排除不自建扫描**：恢复的行 `index_only = 1`，下一次扫描发现"标记与当前排除状态不一致"
  即强制重算（重新哈希 → 缩略图按需重建）。界面只承诺"下次扫描重建"，不在命令里偷偷起扫描任务。
- 过滤点共四处，缺一处就会出现"这里没了、那里还在"：`file.query`（`RepoDb::query_files`）、
  相册成员分页（`RepoDb::query_album_members_page`）、相册全量可见成员
  （`hp-album` 的 `visible_members`）、以及 `source.tree` 建树**之前**的相对路径过滤。
  判定口径单点定义在 `EXCLUDED_PATH_PREDICATE`（`crates/hp-repo/src/source_exclusion_repo.rs`）。
- `count_files` / `count_album_members` 这类**原始计数**刻意不带过滤（它们回答"库里有多少行"）；
  界面数字请用过滤版本 `RepoDb::count_visible_album_members`——**它自 D270（D-7）起与
  `query_album_members_page` 吃同一组五个媒体属性布尔**（形参顺序与分页逐一对应，调用方从
  `AlbumMediaType::member_flags()` 一次展开），因此"相册行尾的数字"恒等于"点进去的条数"。
  修正前它只走子树 CTE、不按属性过滤，属性被子相册**继承**收窄时会计出比列表大的数
  （界面表现：行尾写 3、点进去一个也没有）。
- 排除整个源不在本功能范围内：那正是卸载。

添加媒体源由**原生文件夹对话框选取目录**触发，UI **不传 `alias`**：源名称默认取所选文件夹名（`source_tree` 在 `alias` 为空时回退到路径末级段）。别名的创建入口只在「已添加的媒体源」条目上（`source.rename`），添加时不可填别名。`alias` 参数保留在命令契约中以兼容桥接层与嵌套源场景。

### 3.3 `file.*`

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `file.query` | **游标分页**查询文件 | `{ repoId, filter?, cursor?, limit? }` | `{ ok, data: { items, nextCursor } }` | **已包装** | 代码 `commands/file.rs` 的 `file_query`；**D76 批次 `file` 已迁移 + D78 游标分页已落地（2026-09）**。`filter` = `{ mediaTypes?, sourceId?, dirPrefix? }`（`mediaTypes` 为**集合**、缺省/空 = 不筛；2026-10-08 由单值 `mediaType` 改为集合，见 D95）；`limit` **只是页大小**；把 `nextCursor` 原样回传即可续页，`null` = 末页。**排序键 = `(relative_path, source_id, id)` 升序**（`relative_path` 单独不是全序：同名不同源会并列）。游标是**不透明字符串**（当前编码 `{路径字节长度}`+US+路径+US+sourceId+US+id，先读长度再按字节切，因此路径里出现分隔符也不歧义）；非法游标 → `validation`，**不静默从头开始**。键集游标在翻页途中库内容变动时**不漏项/不重复**（原 `offset` 分页会），用例 `crates/hp-repo/tests/m2_source_file.rs` 的 `cursor_pagination_is_stable_under_inserts` |
| `file.backfill` | 手动触发一轮图片尺寸回填（`files.width` 为 `NULL` 的图片行） | `{}` | `{ ok, data: { taskId } }` | **已包装** | **后台任务**（2026-11-11 第 37 轮裁决 2，缺陷 0043 阶段 2）：登记 `TaskKind::Backfill` → 独立仓库库连接上按 `id` **键集分页**读 `width IS NULL` 的图片行，逐行读头写显示尺寸（EXIF 方向已应用）。**平时不用调**——`repo.open` 之后后端自动跑一轮（已有任务在跑则直接跳过，不排队）。进度/收尾用独立事件 `file.backfill.progress` / `file.backfill.completed`（不复用 `scan.progress`：两者的"总量"口径不同）；**没有暂停点**。前端 `api/file.ts` 的 `fileBackfill()` |
| `file.reverify` | 重新校验单个文件 | `{ repoId, fileId }` | `{ ok, data: { verifyStatus } }` | **已包装** | 代码 `commands/file.rs` 的 `file_reverify`；线上 `data` 是**裸状态串**（文档写 `{ verifyStatus }`，差异随 D78/D76 收尾一并处理） |
| `file.metadata` | 读取文件元数据 | `{ repoId, fileId }` | `{ ok, data: { size, mtime, hash, mediaType, ... } }` | **已包装** | `data` 是 `FileMetadataResult` 对象，字段为蛇形：`content_hash`（文档 `hash`）、`source_id`、`relative_path`、`media_type`、`subtype`、`verify_status`、`media_info_json`、`exif_json` |
| `file.path` | 取文件绝对路径（供前端 `convertFileSrc` 预览） | `{ repoId, fileId }` | `{ ok, data: { path } }` | **已包装** | 线上 `data` 是裸路径串；前端 `api/file.ts` |
| `file.reveal` | 在系统文件管理器中定位并选中文件（Windows `explorer /select,<path>`） | `{ repoId, fileId }` | `{ ok, data: null }` | **已包装** | 线上 `data` 是 `()`；供媒体播放器右键菜单等处定位源文件；前端 `api/file.ts` 的 `fileReveal` |
| `thumb.get` | 按需生成并取缩略图绝对路径（前端 `convertFileSrc` 预览） | `{ repoId, fileId, size? }` | `{ ok, data: { path \| null } }` | **已包装** | 线上 `data` 是 `string \| null`；`null` = 无内容哈希 / 生成失败 / 不支持的类型，前端降级为占位；缓存命中直接返回。**请求形状与缓存键（D159，2026-11-11 定稿）**：`size` 是期望的**设备像素长边**（可选，缺省 = 首档 320），后端把它**向上吸附**到档梯 `320 / 480 / 640 / 960 / 1280`（`hp_media::image_thumb_dim_for`；低于 320 归 320、高于 1280 归 1280，全程不放大），**缓存键 = 内容哈希 + 媒体类型 + 该档长边**：图片 320 档沿用旧名 `<hash>.webp`（升级不重算已有缓存），更高档 `<hash>@<dim>.webp`；视频/音频只有一档，忽略 `size`。**大图可回退原图**（仅图片）：原图扩展名在 Chromium 可解码白名单内、索引里的显示尺寸 `max(width, height) <= dim`、原文件 ≤ 4 MiB 三者**同时**成立时直接返回原图路径（此时缩略图已无像素收益，故回退判定放在缓存命中**之前**）；否则最多到 1280 档，**绝不为大图解码全尺寸**；前端 `api/file.ts`。**落盘格式按媒体类型分流**（用户 2026-10-08 口径："同像素和质量的情况下，选择体积更小的格式"）：**图片缩略图 = 有损 WebP**（默认**进程内 `libwebp-sys`**，失败退 ffmpeg 子进程的 `libwebp`；质量 70，档梯命名见上；实测等 SSIM 下体积约为 JPEG 的 **0.53–0.57**，真实生产路径 60/60 张更小、省 42.8%），**视频首帧 = JPEG**（`<hash>.jpg`，因为其 dHash 取自缩略图本身，换编码会扰动已入库的感知哈希；**片头黑屏跳过（D143）**：抽帧前先在 5 s 有界窗口内找第一帧非黑画面，窗口内全黑则回退首帧——因此这里的"首帧"读作"片头黑屏之后的第一帧非黑画面"），**音频 = 波形图 PNG**（`<hash>.png`，2026-10-17 / D115：ffmpeg `showwavespic` 出图、**透明背景**；音频没有"内容缩略图"，它在网格那一格显示的就是这张波形——因此**与图片/视频共用同一条取图命令与同一份前端缓存**，前端不再 `decodeAudioData`）；ffmpeg 缺失或无 `libwebp` 时图片降级为 JPEG（内容自描述，后缀仍是 `.webp`）；`hp_media::ThumbFormat` |
| `preview.get` | 按需生成并取**全分辨率**预览绝对路径（原始尺寸 JPEG、质量 90；供 Chromium 无法解码的 HEIC/HEIF 查看，缺陷 0019） | `{ repoId, fileId }` | `{ ok, data: { path \| null } }` | **已包装** | 线上 `data` 是 `string \| null`；**仅图片**，`null` = 无内容哈希 / 生成失败 / 非图片；与 `thumb.get` 同源缓存（`<content_hash>.preview.jpg`，互不冲突）；生成走 `hp_media::generate_image_preview`（**不缩放**，用户 2026-10-06 裁定不要 2048 有界预览），缓存命中直接返回；前端 `api/file.ts` |
| `file.rename` | 重命名文件（**磁盘重命名** + 更新索引相对路径） | `{ repoId, fileId, newName }` | `{ ok, data: { file } }` | **已包装** | 新名不得为空/含路径分隔符（→ `validation`），目标已存在 → `conflict`；前端 `api/file.ts` |
| `file.trash` | 批量移入系统回收站，并从索引移除 | `{ repoId, fileIds }` | `{ ok, data: { removed } }` | **已包装** | 线上 `data` 是裸计数（`u32`）；前端 `api/file.ts` |
| `file.setMarks` | **增删**一组对象（文件或程序）的**自身标记**（可多值） | `{ repoId, fileIds, add?, remove? }` | `{ ok, data: { changed } }` | **已包装** | 线上 `data` 是裸计数（`u32`）。**标记**（D102 / D277）是**可多值**、**与类目正交**的一维，`add` / `remove` 各自幂等。存 `file_marks` 表（迁移 **0010**，按 `file_id` 存，重扫不变；旧 `files.subtype` 列**已废弃**）。取值支持**系统/插件命名空间 ID**与**仓库级共享自定义标记 `custom:<名称>`**（D277：名称非空、无首尾空白与连续空白、无控制字符、1–32 字符）；命令校验 `is_valid_mark_token`，未注册的标记允许写入。继承自对象集合的标记**不写入** `file_marks`，只在链路/读取/展示时动态并入。**不存在的 id 静默跳过**，返回实际改动的文件数 |
| `file.purgeMark` | 从仓库内所有对象上级联移除指定标记 | `{ repoId, mark }` | `{ ok, data: { removed } }` | **已包装** | 线上 `data` 是裸计数（`u64`）。校验 `is_valid_mark_token`；用于删除仓库级共享自定义标记（`custom:<名称>`，D277）时同步清理 `file_marks` 表 |
| `file.reanalyze` | 重新分析单个文件（重算哈希 / 缩略图 / 媒体信息 / **调色板**）并更新索引 | `{ repoId, fileId }` | `{ ok, data: { taskId } }` | **已包装** | **后台任务**（2026-09 用户口径："右键分析文件要和源全量同款弹窗"）：登记 `TaskKind::Analyze` → 独立仓库库连接上跑 `rescan_file(full: true)`，进度浮窗/取消/完成状态全部复用 `scan.progress` / `scan.completed` / `scan.error` 事件族（`taskStore` 只认事件不认命令）。单文件分析**没有暂停点**，故进度帧带 `pausable: false`（浮窗不显示暂停按钮）；取消只在**开工前**生效（与源扫描"每文件之间检查"同款）。前端 `api/file.ts` |

> **本批的 D76 落地细节（批次 `file`，2026-09）**：全部命令改为返回
> `{ ok, data?, error? }`；`未打开仓库` → `not_found`、文件不存在 → `not_found`、
> 未知媒体类型 / 名字非法 → `validation`、目标已存在 → `conflict`、
> 磁盘/回收站/父目录失败 → `io`。`thumb.get` 是**异步命令**：Tauri 的
> `#[tauri::command]` 对含引用的 async 命令强制要求返回 `Result`，因此它用
> `ApiAsync<T>`（`commands/shared/response.rs`）——包装仍落在**成功值**里（恒 `Ok`），
> 前端只需一套 `invokeApi`（内部调 `unwrapApi`）。界面侧的错误显示改为 `errorTextOf(t, e)`：
> 已迁移域按 `code` 走 i18n，**未迁移域仍是裸串**时原样显示（不丢信息），
> 该域迁移后自动收敛。

`filter` 可含 `mediaTypes`（**集合**：`image`/`video`/`audio`/`text`/`pdf`；**缺省或空数组 = 不筛**），用于相册显示过滤（D10）与源视图筛选。**2026-10-08 由单值 `mediaType` 改为集合**（D95，用户口径「媒体预览不包含 text 类型，text 类型在图书预览显示」；**2026-10-11 PDF 沿同一条口径**，见 D110）：媒体预览的「全部」指的是**图片 / 视频 / 音频这三个**（不是"索引里的一切"），图书预览指的是**文本 + PDF** 这两个——单值表达不出前者，"全部"就只能落到"不筛"上，于是 `text` 与 `pdf` 会漏进媒体预览。取值不在闭集内一律 `validation`（**不静默丢掉那一项**）。

> **"书"的两个类目**：`text`（2026-10 新增的文本媒体类型：`txt` / `md` / `markdown` / `epub`，扩展名判定、不做内容兜底）与 **`pdf`**（2026-10-11 新增：`pdf` 扩展名**且** `%PDF-` magic bytes 内容兜底——PDF 有可靠的 magic bytes，与文本类刻意相反）。两者是否属于"书"由 `hp-core` 的 `MediaType::is_book()` **唯一**判定；相册的排除集与图书预览的收录集**共用它**。

> **蓝图侧的同名取值域也在 2026-10-10 补齐**（D101；**2026-10-11 加入 `pdf`**，D110；**2026-11-01 / D135 扩为 7 项**并追加 `album` / `source`）：类目节点的 `media_type` 增加 `text`（此前只有 image/video/audio，文本类**没有任何类目能表达**）与 `pdf`（PDF 是**独立类目**，不并入 `text`），再追加 `album`（相册）与 `source`（源）——后两者**不是文件媒体类型**，只用于 `albums` / `sources` 两个面板的类目，且**按面板分域**（`media` → image/video/audio、`bookpreview` → text/pdf、`albums` → album、`sources` → source、未注册 → 全量 7 项，见 `docs/spec/blueprint-node-standard.md` §2.0.2）。注意两者**不是同一个东西**：`file.query` 的 `mediaTypes` 是**取数过滤**（前端分区，仍是 image/video/audio/text/pdf **五项**，不含 `album` / `source`），类目的 `media_type` 是**蓝图匹配**（规则求值）；它们共用 `text` / `pdf` 这些字面量，但消费方不同。

`file.rename` / `file.trash` 是**真实磁盘操作**，当前**不留操作记录**（无 `opRecordId`），与第 3.6 节 `fsops.*`「真实文件操作必须返回操作记录 ID」的口径不一致；缺口如实记录，是否补记录属另议（见 `docs/architecture/command-event-drift.md`）。`file.trash` 只删除索引行，不连带清理 tag/评分/相册成员。

**`file.query` 分页形态（D78，2026-09；2026-11-14 复核已落地）**：按本表实现 **`cursor` / `nextCursor`**（`limit` 为页大小），**不**改用 `limit`/`offset`。理由：`offset` 分页在库内容变动时会漏项/重复，而前端列表、蓝图对象作用域与元数据面板都依赖该查询。键集游标落在 `crates/hp-repo/src/file_repo.rs:526`（`query_files`，游标类型 `FileQueryCursor` 在 `:73`、编码在 `:82`），命令层 `apps/desktop/src-tauri/src/commands/file.rs:340` 透传并在 `:303` 把 `next_cursor` 序列化成 `nextCursor`（缺陷 0042 的回归钉子），回归用例 `crates/hp-repo/tests/m2_source_file.rs:264` 的 `cursor_pagination_is_stable_under_inserts`（`docs/issues/0005` 已修复）。

### 3.3.1 `book.*`（图书元数据；2026-10 新增）

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `book.content` | 读取**查看器**要显示的正文一页（`txt` / `md` / `markdown` / `epub` / **`pdf`**） | `{ repoId, fileId, cursor? }` | `{ ok, data: { format, encoding, text, blocks, next_cursor, section, section_count, title, capped } }` | **已包装** | 代码 `commands/book/mod.rs` 的 `book_content`（2026-10-09，用户口径"查看器新增 txt / epub 查看、显示开头内容、范围为查看器面板大小"；2026-10-10 追加 **md 渲染**，D100；**2026-10-11 追加 PDF**，D110）。**分页接口**（用户追问后裁定"固定上限 + 面板内滚动看更多，字符缓存不需要大、滚动时按需缓存"）：`cursor` 缺省 = 第一页，纯文本的游标是**字符偏移**、md 是**块序号**、epub 是**章节序号**、**pdf 是页码**；`next_cursor: null` = 没有更多（**到末尾不是错误**）。`format` 为 `text` / `markdown` / `epub` / **`pdf`**（空串 = 非"书"，**不是错误**）。**`blocks` 不是 HTML**：EPUB 的 XHTML 与 Markdown 都由 `hp-book` 过一遍**受控白名单**后转成**同一套纯数据块**（`block.rs` 的 `BookBlock`：`heading` / `paragraph` / `image` / `code_block` / `blockquote` / `list` / `rule` / `table` / `footnote` / `definition_list`），行内是 `BookSpanItem`（`text` / `styles` / `href` / `image`）；前端用 React 元素渲染——前端因此**没有**可注入 HTML 的入口（安全边界见 `hp-book` 的 `block` / `epub_text` / `markdown` 模块文档；`<script>` / `<style>` / `<head>` 内容整段丢弃）。**三种格式共用一套块模型**，因此前端只有**一份渲染器**。**PDF 是这条链上唯一的"位图"**：PDF 是版式描述而非文本流（分栏 / 表格 / 乐谱 / 公式的位置与字形都在绘制指令里），因此由 `hp-pdf` 把第 N 页**栅格化**（目标宽 `PDF_PAGE_WIDTH = 1200`）编成 JPEG 落盘成 `<hash>.book-<页码>-0.jpg`，返回**一个 `image` 块**——与 EPUB 的章节插图**同一个块种类**，前端渲染器一行都不用改（用户裁决："逐页栅格化为图片、滚动看后续页"）。纯文本与 Markdown 的编码由 `hp-book::text` 判定（BOM → UTF-8 合法性 → `chardetng` → GBK 可解码性兜底），`encoding` 回传判定结果供面板提示。**epub 章节插图**落到缩略图缓存 `<hash>.book-<章节>-<序号>.<ext>`（按内容哈希失效），`path` 是**已落盘**的绝对路径；**Markdown 的图片**则在解析侧按文档所在目录解析并**确认文件在盘上**（远程 URL / `data:` / 缺图一律不落成 `img`，跳过的进 `warnings`），前端拿到的每个 `image` 都可渲染。解析 / 栅格化都在**阻塞线程**里跑；非"书" / 无内容哈希 / 解析失败 → **空结果而不是 `io` 错误**（与 `book.meta` 同口径：一本书打不开不该让查看器变成错误态）。**PDF 的游标越界回落最后一页**而不是报错（翻页游标不该成为新的错误来源）。前端 `api/book.ts`，消费方 `panels/ViewerPanel.tsx` → `panels/viewer/` |
| `book.covers` | **批量**读一组文件的封面覆盖（用户自设的颜色 / 图片） | `{ repoId, fileIds }` | `{ ok, data: [{ file_id, kind, value }] }` | **已包装** | 代码 `commands/book/cover.rs` 的 `book_covers`（2026-10-09，用户口径"txt 右键可以更换封面颜色或自定义图片"）。**只返回真有覆盖的文件**——没有覆盖的书不在数组里（面板按默认封面渲染），因此返回体大小与"用户设过多少封面"成正比，而不是与"列了多少本书"成正比。**为什么是批量**：图书预览一页可能几百本，逐本发一次 `book.cover` 就是几百次往返；调用方按**一页**（≤ `FILE_QUERY_MAX_LIMIT`）传 id，`IN (...)` 长度因此有界。`kind` 为 `color`（`value` = `#rrggbb`）/ `image`（`value` = **已落盘**绝对路径，供 `convertFileSrc`）；图片文件不在盘上时**整条不返回**（面板回落默认封面，而不是显示坏图）。结果按 `file_id` 升序（顺序稳定）。前端 `api/book.ts`，消费方 `panels/bookpreview/` |
| `book.cover` | 读**单个**文件的封面覆盖 | `{ repoId, fileId }` | `{ ok, data: { kind, value } }` | **已包装** | 两个字段同为 `null` = **没有覆盖**（不是错误）。服务"菜单打开时确认当前状态"这类单点查询；主路径走批量的 `book.covers` |
| `book.setCover` | 设置封面覆盖（颜色或自定义图片） | `{ repoId, fileId, kind, value }` | `{ ok, data: { kind, value } }` | **已包装** | `kind: "color"` 时 `value` 必须是 `#rrggbb`（`hp_core::normalize_cover_color` 规范化，**只接受这一种形态**——三位简写 / 颜色名 / `rgb()` 一律拒绝）→ 非法为 `validation`；`kind: "image"` 时 `value` 是**源图片的绝对路径**，桥接层把它**拷贝**进 `data\user\covers\` 并改名成 `<file_id>.<ext>`（扩展名按 **magic bytes** 判定、不信任后缀名）——拷贝而非记住原路径：原图可能被移动/删除，而封面是"这本书的属性"。文件不存在 → `not_found`；认不出的图片格式 / 含分隔符的 file_id → `validation`。**图片先落盘再落库**：落盘失败不留下指向不存在文件的记录。前端 `api/book.ts` |
| `book.clearCover` | 清除封面覆盖，回到默认封面 | `{ repoId, fileId }` | `{ ok, data: { kind: null, value: null } }` | **已包装** | 同时删掉落盘的图片文件（否则 `covers\` 里会留下再也没人引用的文件）。未设过覆盖时也成功（幂等） |
| `book.meta` | 读取一本书的作者 / 简介 / 封面路径（EPUB 内嵌封面 / **PDF 第一页**） | `{ repoId, fileId }` | `{ ok, data: { author, description, cover_path } }` | **已包装** | 代码 `commands/book/mod.rs` 的 `book_meta`。**新增命令一律直接按新口径落地**（D76 §2.1）。只有**"书"**（`MediaType::is_book()` = `text` 或 `pdf`）且能拿到内容哈希时才有内容；其余类型返回三个 `null`（**不是错误**）。`cover_path` 是**已落盘**的封面绝对路径（供前端 `convertFileSrc`），`null` = 这本书没有封面（`txt` / `md` 本来就没有；epub 里也确实有没封面的书；**PDF 打不开时也没有**）。**两种封面形态共用一条缓存路径**（`<hash>.cover.<ext>`）：`epub` 走 `hp-book`（自实现最小 ZIP + OPF）取**内嵌封面、原格式不转码**；**`pdf` 走 `hp-pdf` 把第一页栅格化成 JPEG**（用户口径"封面为 pdf 第一页"，实测 20–122 ms）。解析 / 栅格化在**阻塞线程**里跑；结果按**内容哈希**缓存到缩略图缓存目录（外加 `<hash>.bookmeta.json` 存作者 / 简介 / 封面扩展名），因此同一本书只解一次。**解析失败降级为"没有元数据"而不是 `io` 错误**——一本书打不开不该让整个图书预览面板变成错误态。**PDF 的元数据如实记录**：`author` 来自 `/Author`、`description` 来自 `/Subject`；实测 11 份真实 PDF 里只有 1 份带前者、0 份带后者（PDF 不是电子书，多数生成器不写这两个字段），面板按既定口径渲染 `—`。`/Title` **刻意不读**（与 EPUB 侧同口径：内嵌标题与文件名常不一致）。前端 `api/book.ts`，消费方 `panels/bookpreview/` |
| `book.toc` | 读取一本书的**目录**（**图书阅读器**的章节栏；点一下即跳章） | `{ repoId, fileId }` | `{ ok, data: { format, entries: [{ title, level, cursor }], total } }` | **已包装** | 代码 `commands/book/toc.rs` 的 `book_toc`（2026-10-16，用户口径"构建面板『图书阅读器』……点击可以展开目录等"）。来源：`epub` 取 `nav`（EPUB3）→ NCX（EPUB2）→ 各章 `<title>` 兜底；`md` / `markdown` 取**顶层标题块**；**纯文本按内置小说章节规则识别**（用户口径"txt 文件使用内置规则识别创建目录（针对小说的优化）"——`第<数字><章回节篇卷…>`、`Chapter 12` / `Part 2` / `Prologue`、`楔子 / 序章 / 番外 / 后记`，另有"行不超 60 字 / 不以句读收尾 / 『第 + 数字』后必须紧跟章节量词"三条防误判约束）；**`pdf` 没有目录**（版式描述里没有章节语义）→ 空数组。**`entries[].cursor` 与 `book.content` 的 `cursor` 同语义**（epub = 章节序号、纯文本 = **字符偏移**、md = 顶层块序号），因此"跳章"就是把该值原样回传给 `book.content`——前端**不做任何换算**（这条游标往返由 `book_tests.rs` 的用例钉住）。`level` 是层级（1 = 顶层；EPUB 取自 nav / NCX 嵌套、md 用标题层级、纯文本按卷/部/集分组）；`title` **可能是空串**（EPUB 缺 `<title>`），此时前端按 i18n 显示序号（后端不内联用户可见文案）。`total` 是全书总单位数（纯文本 = 字符数、md = 顶层块数；`epub` / `pdf` 为 `null`，它们的进度用 `book.content` 的 `section` / `section_count`），阅读器据此算进度；`null` 表示"算不出来"（界面显示 `—`，不假装 0%）。**纯文本与目录都必须覆盖全书**，但**都不再把整本读进内存**（2026-10-18 用户实测"打开一本 txt 内存涨到 5 GB 以上并卡死"，需求 2）：`book.content` 的纯文本通路按**字节窗口**渐进读取（`hp_book::read_text_page_window`：按字符偏移定位、只读该页所需的窗口再解码，内存与一页成正比），本命令的纯文本目录改用 `hp_book::text_toc_stream` **流式扫描**（逐块读盘、逐行匹配既有小说章节标题规则，峰值内存 = 一个 256 KiB 块 + 一行，命中即回调）。两者都用 `book/toc.rs` / `book/mod.rs` 传下来的 **`content_hash` 作为锚点表的内容身份**（换内容必然换表）；旧机制的 `ReaderTextCache` / `with_reader_text` / `reader_text_key` / `AppState.book_text` 与 64 MiB 的 `READER_MAX_BYTES` 已**全部删除**，闸门语义改为"数到哪儿为止"（`hp_book::TEXT_SCAN_MAX_BYTES` = 512 MiB，畸形巨文件仍按 `capped` 如实降级）。游标口径不变（纯文本 = 字符偏移、与 `book.content` 同源），因此"跳章"仍只是原样回传该值。空目录 / 非"书" / 无内容哈希 / 读不出目录 → **空数组而不是错误**（与 `book.meta` / `book.content` 同口径）。前端 `api/book.ts` 的 `bookToc`，消费方 `panels/bookreader/` |
| `book.search` | 全书关键词检索（支持 `txt` / `md` / `epub`；`pdf` 返回空数组） | `{ repoId, fileId, query, limit? }` | `{ ok, data: [{ cursor, excerpt, chapterTitle }] }` | **已包装** | 代码 `commands/book/search.rs` 的 `book_search`。游标与 `book.content` / `book.toc` 同语义（纯文本流式按窗口扫描，不整本加载内存）。`limit` 默认 50、夹紧到 `1..=200`。前端 `api/book.ts` 的 `bookSearch`，消费方 `panels/bookreader/` |

### 3.3.2 `reader.*`（阅读批注：书签 / 笔记 / 高亮；2026-10 新增）

> **为什么与 `book.*` 分开命名**：`book.*` 是"从**文件**里读出东西"（元数据 / 正文 / 目录）
> ——那些都是**内容的属性**，命令只认 `file_id` 且**不写任何东西**。批注是"**读者**留下的
> 东西"：会写库、按仓库隔离、与文件内容无关（同一本书换个副本，批注不跟过去）。
> 两者是不同的域，因此分命名空间（`domain.action` 口径）。
>
> 位置口径与 `book.*` **共用同一个游标**：`cursor` 与 `book.content` 同语义
> （epub = 章节序号、纯文本 = **字符偏移**、md = 顶层块序号），由前端原样带来
> （来自 `book.toc` 或当前页的 `next_cursor`）。桥接层**不做数值校验**——越界游标由
> `book.content` 按"回落第一页 / 最后一页"兜底（既有的"翻页游标不该成为新的错误来源"口径）。
> 存储见 `docs/spec/database-schema.md` 第 4.5.2 节与迁移 **0011**。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `reader.annotations` | 列出某文件的**全部阅读批注**（书签 / 笔记 / 高亮） | `{ repoId, fileId }` | `{ ok, data: [{ id, kind, cursor, progress, title, excerpt, note, created_at }] }` | **已包装** | 代码 `commands/reader.rs` 的 `reader_annotations`（2026-10-16，D113）。**按创建时间升序**（读者留痕的先后顺序）——不按位置：`cursor` 是 TEXT（三种格式语义不同），字典序会把"第 10 章"排在"第 2 章"前面。`kind` 为 `bookmark` / `note` / `highlight`（**未知取值的那一行被跳过**，不退化成某一种——猜错会把书签显示成空白笔记）。`progress` 是**保存时**的阅读进度（0–10000 = 两位小数百分比），**仅供列表展示**，不参与跳转（跳转恒用 `cursor`）；它冗余存一份是因为按 `cursor` 反推进度需要知道全书总量（要再读一次 `book.toc`）。文件不存在 → `not_found`；**空数组不是错误**。前端 `api/book.ts` 的 `readerAnnotations`，消费方 `panels/bookreader/` |
| `reader.addAnnotation` | 新建一条阅读批注 | `{ repoId, fileId, kind, cursor, progress, title, excerpt, note }` | `{ ok, data: { id, kind, cursor, progress, title, excerpt, note, created_at } }` | **已包装** | 代码 `commands/reader.rs` 的 `reader_add_annotation`。`id`（UUID）与 `created_at` 由**后端**生成，因此前端**新增后回读列表**而不是本地拼装（拼假的 id 会让紧接着的删除失败）。**内容校验在仓储侧**（`hp_core::validate_annotation_content`）：① 种类与内容必须匹配——**书签不需要正文**（它只有位置），**笔记 / 高亮至少要有一项非空**（一条没有文字的高亮在列表里就是一行空白，用户会以为没存上）；② **游标非空**（没有位置的批注跳不回去，等于一条坏记录）；③ 文本不超 `ANNOTATION_TEXT_MAX_CHARS`（20000 字符，防"整章正文被当 excerpt 传进来"）。违约 → `validation`（**不是静默写一条坏记录**）。`excerpt` 是**选中的原文快照**（冗余存原文是刻意的：正文可能因换编码 / 换版本而变，但"我当时划的是这句话"是读者的记录，不该跟着正文漂移）；`note` 是读者写的话——**分两列**，合成一列就无法区分"这段是原文"与"这段是我写的"，而两者在界面上的排版完全不同（原文引用块 vs 我的批注）。前端 `api/book.ts` 的 `readerAddAnnotation` |
| `reader.deleteAnnotation` | 删除一条阅读批注 | `{ repoId, annotationId }` | `{ ok, data: null }` | **已包装** | 代码 `commands/reader.rs` 的 `reader_delete_annotation`。**幂等**：删一个不存在的 id 也成功（用户在列表里连点两下删除不该报错，与 `file.setMarks` 的"增删各自幂等"同一口径）。**不按 `file_id` 限定**：主键 `id` 已经全局唯一，多带一个条件只会让"删别的书的批注"从"找不到"变成"静默无操作"（更难排查）。**没有"编辑"命令**是刻意的：批注是**留痕**，改一条旧笔记会让"我当时怎么想的"变得不可信——要改就删了重写（与"标签是活的、批注是历史"同一思路）。前端 `api/book.ts` 的 `readerDeleteAnnotation` |

### 3.3.3 `player.*`（音乐播放器的**旁挂取料**；2026-11-13 新增）

> **为什么需要一条命令**：播放本身不需要后端（`file.path` + DOM `<video>`，D163），
> 但音乐播放器要显示的两样东西**不是文件系统里的路径**：封面常常**内嵌在音频容器里**
> （attached picture），歌词常常是**同目录同名 `.lrc`**（还得判编码）。
> 这条命令只做这两件"取料"的事，**不碰播放状态**——播放/暂停/切歌全在前端。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `player.media` | 取音乐播放器要显示的**封面绝对路径**、**自定义纯色**、**歌词正文**、**封面主色**、**标签**与**收藏态** | `{ repoId, fileId }` | `{ ok, data: { cover_path, cover_color, lyrics_text, haze_colors, title, artist, album, favorited } }` | **已包装** | 代码 `commands/player.rs` 的 `player_media`。**只对音频有意义**：非 `audio` 类型一律返回空结果（四个 `null` + 空色板 + `favorited: false`）。自定义封面覆盖（`file_covers`）优先于内嵌封面与同目录同名图片；纯色覆盖时 `cover_color` 返回 `#rrggbb` 并作为色晕种子。标签优先直接解析 `files.media_info_json`（零子进程），缺失时回退 `hp_media::read_audio_tags`；歌词仍优先读同目录 `.lrc`，缺失时回退内嵌标签。前端 `api/player.ts` 的 `playerMedia`。 |
| `music.favorites` | 列出当前仓库全部已收藏的文件 ID | `{ repoId }` | `{ ok, data: string[] }` | **已包装** | 代码 `commands/music.rs` 的 `music_favorites`。读 `file_favorites`（迁移 0024），按 `created_at DESC, file_id ASC`。前端 `api/music.ts` 的 `musicFavorites`。 |
| `music.setFavorite` | 设置单个文件的收藏状态（幂等） | `{ repoId, fileId, favorited }` | `{ ok, data: { file_id, favorited } }` | **已包装** | 代码 `commands/music.rs` 的 `music_set_favorite`。前端 `api/music.ts` 的 `musicSetFavorite`。 |
| `music.setFavoritesBatch` | 事务内批量设置或取消收藏 | `{ repoId, fileIds, favorited }` | `{ ok, data: number }` | **已包装** | 代码 `commands/music.rs` 的 `music_set_favorites_batch`。返回实际变更行数。前端 `api/music.ts` 的 `musicSetFavoritesBatch`。 |
| `music.metaBatch` | 零子进程批量读取音频元数据、收藏态与已缓存/覆盖封面 | `{ repoId, fileIds }` | `{ ok, data: MusicTrackMetaItem[] }` | **已包装** | 代码 `commands/music.rs` 的 `music_meta_batch`。直接解析 `files.media_info_json` + `file_covers` + `file_favorites` + 已缓存封面，不起 ffmpeg/ffprobe。前端 `api/music.ts` 的 `musicMetaBatch`。 |
| `music.cover` | 按需解析单首音频封面（覆盖 → 内嵌缓存/提取 → 同目录同名图） | `{ repoId, fileId }` | `{ ok, data: MusicCoverResult }` | **已包装** | 代码 `commands/music.rs` 的 `music_cover`。复用 `player::resolve_cover`。前端 `api/music.ts` 的 `musicCover`。 |
| `music.setCover` | 为音频设置自定义封面（`color` / `image`） | `{ repoId, fileId, kind, value }` | `{ ok, data: MusicCoverResult }` | **已包装** | 代码 `commands/music.rs` 的 `music_set_cover`。复用 `book` 的 `file_covers` 与 `data/user/covers/` 原子拷贝/清理。前端 `api/music.ts` 的 `musicSetCover`。 |
| `music.clearCover` | 清除音频自定义封面覆盖并返回回退封面 | `{ repoId, fileId }` | `{ ok, data: MusicCoverResult }` | **已包装** | 代码 `commands/music.rs` 的 `music_clear_cover`。前端 `api/music.ts` 的 `musicClearCover`。 |
| `player.probeTracks` | 异步探测视频容器的视频轨、音轨、内封/外挂字幕轨、MKV 字体附件与章节 | `{ repoId, fileId }` | `{ ok, data: PlayerMediaTracksResult }` | **已包装** | 代码 `commands/player_video.rs` 的 `player_probe_tracks`；经 `MediaServer::probe_tracks_cached` 按 `(path, size, mtime)` 缓存复用单次 `ffprobe`（含 `-show_chapters`、色域范围 `color_range`、交错 `field_order`/`is_interlaced`、VFR 判定 `r_frame_rate`/`avg_frame_rate`/`is_vfr` 与 `is_hdr`）；前端 `api/player.ts` 的 `playerProbeTracks` |
| `player.openSession` | 打开或刷新本地 HTTP 播放会话（决定 Range 直通或 fMP4 零拷贝转封装） | `{ repoId, fileId, clientId }` | `{ ok, data: PlayerStreamSessionResult }` | **已包装** | 代码 `commands/player_video.rs` 的 `player_open_session`；复用 `probe_tracks_cached`；切换视频时先终止同 `clientId` 的旧 FFmpeg 子进程；返回 `direct_url`、`remux_url_template`（含 `&deint=`/`&hwdec=`）、真实探活的 `hwaccel_backend`/`hw_encoder`、`is_interlaced`/`is_vfr`；`media_server` 另提供 `GET /m/{token}/keyframe/{file_key}?t={sec}` 与 `X-HP-Actual-Start` 响应头校准 `remux copy` 关键帧 PTS；前端 `api/player.ts` 的 `playerOpenSession` |
| `player.closeSession` | 关闭指定播放客户端的活跃转封装子进程 | `{ clientId }` | `{ ok, data: null }` | **已包装** | 代码 `commands/player_video.rs` 的 `player_close_session`；面板卸载时调用，确保无残留 `ffmpeg.exe`；前端 `api/player.ts` 的 `playerCloseSession` |
| `player.loadSubtitle` | 加载外挂或内封字幕（SRT/WebVTT、ASS/SSA 与字体附件、PGS/SUP 位图） | `{ repoId, fileId, source, subIndex?, kind, externalPath?, startSec? }` | `{ ok, data: PlayerSubtitleLoadResult }` | **已包装** | 代码 `commands/player_video.rs` 的 `player_load_subtitle`；内封字幕先用 `-ss`/`-copyts`/`-t` 快速返回当前窗口（`partial: true`），同时后台线程全量抽取落盘缓存，前端非阻塞轮询升级为全片字幕；ASS 按需抽取并注册 MKV 字体附件；前端 `api/player.ts` 的 `playerLoadSubtitle` |
| `player.saveFrame` | 保存前端 Canvas 导出的当前帧 PNG 到用户选定路径 | `{ pngBase64, savePath, width?, height? }` | `{ ok, data: PlayerCaptureFrameResult }` | **已包装** | 代码 `commands/player_video.rs` 的 `player_save_frame`；主路径保留旋转/翻转与视频增强滤镜（所见即所得，不含性能 OSD 与字幕）；前端 `api/player.ts` 的 `playerSaveFrame` |
| `player.captureFrame` | FFmpeg 抽帧截图兜底（Canvas 导出失败或无首帧时使用） | `{ repoId, fileId, timeSec, rotation, flipH, flipV, savePath }` | `{ ok, data: PlayerCaptureFrameResult }` | **已包装** | 代码 `commands/player_video.rs` 的 `player_capture_frame`；调用 `hp_media::capture_video_frame_ffmpeg` 应用旋转/翻转后写 PNG；前端 `api/player.ts` 的 `playerCaptureFrame` |

### 3.4 `album.*`
| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `album.create` | 创建相册 | `{ repoId, name, kind, mediaType?, parentAlbumId?, sourceId?, fileIds? }` | `{ ok, data: { albumId } }` | **已包装** | 代码 `commands/album.rs` 的 `album_create`；**D76 批次 `album` 已迁移**（2026-09）。线上 `data` 是 `{ album_id }`（蛇形）；另接受 `syncMode` / `includeSubsources` / `filterJson`。`mediaType` 取值域含 **`unlimited`**（D139）。空名 / 未知 `kind` / 跟随源缺 `sourceId` / 未知媒体属性 → `validation` |
| `album.setMediaType` | 修改媒体属性 | `{ repoId, albumId, mediaType }` | `{ ok, data: { removedCount, opRecordId } }` | **已包装** | 线上 `data` 是 `{ removed_count, op_record_id }`（蛇形）；未知媒体属性 → `validation` |
| `album.addMember` | 手动加成员 | `{ repoId, albumId, fileIds }` | `{ ok, data: { added } }` | **已包装** | 线上 `data` 是 `{ added }`（与文档的 `{ ok: true }` 形状不同，差异随收尾统一） |
| `album.removeMember` | 移除成员 | `{ repoId, albumId, fileIds }` | `{ ok, data: { removed } }` | **已包装** | 线上 `data` 是 `{ removed }` |
| `album.sync` | 执行同步 | `{ repoId, albumId }` | `{ ok, data: { taskId } }` | **已包装** | 线上 `data` 是裸 `taskId` 串；异步命令用 `ApiAsync`（Tauri 对含引用的 async 命令强制 `Result`，包装仍落在成功值里）。空 `albumId` → `validation`；**结果分三种事件**（2026-09 按缺陷 0004 定稿）：整体失败走 `album.sync.failed`，逐文件冲突走 `album.sync.conflict`（带真实 `fileId`），计数汇总走 `album.sync.progress` |
| `album.list` | 列出仓库下全部相册 | `{ repoId }` | `{ ok, data: { items } }` | **已包装** | 线上 `data` 是裸数组；元素 `AlbumItem` 为蛇形：`repo_id` / `parent_album_id` / `media_type` / `sync_root_album_id` / `sync_dir_path` / `sort_order` / `member_count` / `created_at` / `updated_at`（`member_count` = 该相册**子树**的可见成员数（自身 + 全部后代相册、按文件去重，D244），与 `album.members` 的分页同一个递归 CTE，因此行尾数字与点进去看到的条数永不脱节；`sync_root_album_id` 在同步根上指向自己、非镜像相册为 `null`，`sync_dir_path` 是镜像的源内相对目录，`""` = 源根，见 D128；`sort_order` 是同一父级内的展示顺序、0 起递增，读侧按 `(sort_order, created_at)` 升序，见 D132）；前端 `api/album.ts` |
| `album.members` | **游标分页**列出相册**子树**的可见成员（自身 + 全部后代相册、按文件去重；按有效媒体属性过滤，离线源被排除） | `{ repoId, albumId, cursor?, limit? }` | `{ ok, data: { items, nextCursor } }` | **已包装** | **2026-10 改为游标分页**（缺陷 0018）：旧实现返回裸 `AlbumFileItem[]` 且**无上限**——5 万成员的相册会把全部行读进内存，前端还会为每个成员建一个 `IntersectionObserver`（`mediaPreviewCell.tsx`）。现与 `file.query` **同形**（D78 先例）：`limit` 只是页大小（默认 500，上限 `ALBUM_MEMBERS_MAX_LIMIT` = 1000），把 `nextCursor` 原样回传即可续页、`null` = 末页。**排序键 = `(added_at, file_id)` 升序**（`added_at` 可能同值，必须带 `file_id` 才是全序）。游标是**不透明字符串**（编码同 `FileQueryCursor`：先写长度再写值），非法游标 → `validation`、**不静默从头开始**。媒体属性过滤（D10 含嵌套继承）与离线源排除**语义不变**，只是下推到了 SQL；相册不存在 → `not_found`（不返回空列表）。**D244 起成员按子树聚合**：递归 CTE `ALBUM_SUBTREE_CTE` 沿 `parent_album_id` 收下全部后代相册的成员，`added_at` 取最早一次加入（同一文件同属父子相册时只出现一次）——"拖拽相册 a 成为相册 b 的子相册，b 的计数不变"正是这条生效前的表现（拖拽只改父级、不动成员行）。元素字段为蛇形 `source_id` / `relative_path` / `media_type`，并含 **`album_id`**（D246：本条成员**真正所属**的相册 id——子树聚合后父相册的列表里会混进子相册的成员，界面据此把"自己的"与"来自子相册的"分开，两者**平行**）；前端 `api/album.ts`。**内部仍保留** `AlbumService::visible_members`（全量、无上限），供确实需要全量的逻辑使用，**界面取数不得用它** |
| `album.rename` | 重命名相册 | `{ repoId, albumId, name }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`（序列化为 `null`），空名 → `validation`；前端 `api/album.ts` |
| `album.delete` | 删除相册（**成员关系与同步规则一并清理**） | `{ repoId, albumId }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`（序列化为 `null`）；前端 `api/album.ts` |
| `album.createSnapshot` | **创建为相册（仅当前对象）**：把源/目录当前的对象一次性复制成固定型相册 | `{ repoId, name, mediaType?, parentAlbumId?, sourceId, relativePath?, includeSubsources? }` | `{ ok, data: { album_id } }` | **已包装** | 代码 `commands/album.rs` 的 `album_create_snapshot`（D128）。**快照语义**：创建后不再跟随源，之后源内新增/删除都不影响该相册。`relativePath` 省略 = 源根；内部按 `media_type` 与目录前缀筛选后 `add_members`。空名 → `validation`；缺 `sourceId` → `validation` |
| `album.createSync` | **创建为同步相册**：建立持续跟随源的相册，并按源目录层级自动维护镜像子相册 | `{ repoId, name, mediaType?, parentAlbumId?, sourceId, relativePath? }` | `{ ok, data: { album_id } }` | **已包装** | 代码 `commands/album.rs` 的 `album_create_sync`（D128）。创建的是**同步根**（`sync_root_album_id` 指向自己）；`sync_mode` 固定 `add_only`（**只增不删**），用户手动移除的对象写入 `album_sync_exclusion` 后不再被同步加回。缺 `sourceId` → `validation` |
| `album.move` | 拖拽改变相册的父相册（`parentAlbumId` 为 `null` = 移到顶层），并可在同级中插到指定兄弟之前 | `{ repoId, albumId, parentAlbumId?, beforeAlbumId? }` | `{ ok, data: { parent_changed, parent_album_id, order_changed } }` | **已包装** | 代码 `commands/album.rs` 的 `album_move`（D128 / D132）。**禁止互相包含**：目标是自己 → `validation`（`相册不能成为自己的子相册`）；目标在当前相册子树内 → `validation`（`目标相册是当前相册的子相册，不能形成互相包含`）。上溯最多 `MAX_ALBUM_DEPTH`(64) 层，超限即视为成环；`parentAlbumId = null` 同时是相册面板「拖到列表空白处 = 移出为独立相册」的落点（D131）。**排序（D132）**：`beforeAlbumId` 指定同级落点（插到该兄弟之前），省略 / `null` = 排到同级末尾；落点必须属于 `parentAlbumId` 那一级，否则 → `validation`（`排序落点不是目标父级下的相册`）——静默塞到别处会让"插在中间"变成"随便放一个地方"。只重排目标父级的 `sort_order`（`reorder_albums` 事务内整体重编号），父级未变且插回原位时 `parent_changed = false`、`order_changed = false` 且**不写库**（空操作不产生无意义的 `updated_at` 抖动） |
| `album.unsync` | **取消同步**：同步相册退化为一般（固定型）相册，成员全部保留 | `{ repoId, albumId }` | `{ ok, data: { released_children } }` | **已包装** | 代码 `commands/album.rs` 的 `album_unsync`（D128）。同步根连同其镜像子相册一起解绑（`released_children` = 随同解绑的镜像子相册数）：删 `album_sync_rule` / `album_sync_state`、`kind` 改回 `fixed`、清空 `sync_root_album_id` / `sync_dir_path`。非同步根 → `validation`（`该相册不是同步相册`） |

- `mediaType` 取值域 = `unlimited` / `multimedia` / `image` / `video` / `audio`（**D139 新增 `unlimited`**，2026-11-05）。**协议层缺省仍是 `multimedia`**（D10：省略 = 继承父相册、顶层视作 `multimedia`），但**界面创建相册时一律显式传 `unlimited`**（相册面板的新建与新建子相册、源面板的 `album.createSnapshot` / `album.createSync`）——「无限制」是新建相册的默认属性；两者在成员查询上**同义**（`query_album_members_page` 只认 image/video/audio 三个文件媒体字面量），差别在：`unlimited` **不自动打标记**、且可作为相册属性被用户显式选回来。`album.setMediaType` 会移除不匹配成员，移除前 UI 确认并写操作历史（返回 `opRecordId`）。
- `album.addMember` 对不匹配相册 `media_type` 的文件返回 `validation` 并拒绝（D10）。
- 固定型无同步规则；跟随源型按 `add_only|mirror` 维护成员（RFC 0002）。`album.setMediaType` 对跟随型相册联动更新 `album_sync_rule.media_type`（D13）。
- **同步相册（D128）**：只能由源创建（`album.createSync`），创建后与一般相册无异——可被包含进其他相册、可创建子相册、可增删移成员。同步时**只增不删**，且按源目录层级自动维护镜像子相册（`sync_dir_path` 定位，源子相册被删则在下次同步时重建，位置与源一致，用户改的名字保留）。取消同步用 `album.unsync`。
- **相册同级排序（D132）**：`albums.sort_order` 是同一父级内的展示顺序（0 起递增），读侧一律按 `(sort_order, created_at)` 升序，迁移前的老相册默认 `0` 因而仍保持"先建的在前"。拖拽排序只重排**目标父级**的序号（跨父级拖动 = 换父 + 重排，一次 `album.move` 完成），不参与全局重编号。`album.create` 新相册取同级 `MAX(sort_order) + 1` 排在末尾。

### 3.5 `tag.*` / `rating.*`

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `tag.add` | 添加人工 tag（仅限对象） | `{ repoId, fileIds, tagName }` | `{ ok, data: { ok: true } }` | **已包装** | **D76 批次 `tag` 已迁移**（2026-09；`rating.*` 一并）。线上 `data` 是 `()`；空 tag 名 → `validation`。**D277**：校验 `fileIds` 中每一项必须在 `files` 表中存在（文件或已登记程序对象），拒绝相册/源/普通目录等集合 ID，避免产生孤儿 tag |
| `tag.remove` | 移除人工 tag | `{ repoId, fileIds, tagName }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()` |
| `tag.forFile` | 列出文件 tag | `{ repoId, fileId }` | `{ ok, data: { manual, auto } }`（人工/自动两组，D21） | **已包装** | 线上 `data` 是 `{manual,auto}`，元素字段为蛇形 |
| `tag.relation.add` | 建立 tag 关系（层级/关联） | `{ repoId, fromTagId, toTagId, relationKind }` | `{ ok, data: { relation } }` | **已包装** | `data` 是 `TagRelationItem`（蛇形 `from_tag_id` / `to_tag_id` / `relation_kind` / `created_at`）；未知 `relationKind` → `validation`；前端 `tagRelationAdd`（2026-09 补齐，见下方 D79 说明） |
| `tag.relation.remove` | 删除 tag 关系 | `{ relationId }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`；前端 `tagRelationRemove` |
| `tag.relation.list` | 列出仓库 tag 关系 | `{ repoId }` | `{ ok, data: { relations } }` | **已包装** | 线上 `data` 是裸数组；前端 `tagRelationList` |
| `tag.relation.parents` | 列出直接上级 | `{ tagId }` | `{ ok, data: { tags } }` | **已包装** | 线上 `data` 是裸数组；前端 `tagRelationParents` |
| `tag.relation.children` | 列出直接下级 | `{ tagId }` | `{ ok, data: { tags } }` | **已包装** | 线上 `data` 是裸数组；前端 `tagRelationChildren` |
| `tag.tree` | 读取 tag 层级树 | `{ repoId }` | `{ ok, data: { nodes } }`（含 `is_cross` 交叉标记） | **已包装** | 线上 `data` 是裸数组 |
| `tag.createRoot` | 新建根 tag | `{ repoId, name }` | `{ ok, data: { tag } }` | **已包装** | `data` 是 `TagItem` |
| `tag.createChild` | 新建子 tag | `{ repoId, parentTagId, name }` | `{ ok, data: { tag } }` | **已包装** | `data` 是 `TagItem` |
| `tag.createSibling` | 新建同级 tag（共享上级；同名则复用 → 交叉） | `{ repoId, refTagId, name }` | `{ ok, data: { tag } }` | **已包装** | `data` 是 `TagItem` |
| `tag.rename` | 重命名 tag | `{ tagId, name }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()` |
| `tag.move` | 移动 tag（拖拽 = 移动） | `{ tagId, newParentId? }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`；跨仓库/成环由领域层拒绝 |
| `tag.detach` | 解除全部层级上级（移到根） | `{ tagId }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`；前端 `tagDetach` |
| `tag.delete` | 删除 tag 实体（连同人工/自动关联与 tag 关系） | `{ tagId }` | `{ ok, data: { ok: true } }` | **已包装** | **D225**：领域层 `delete_tag` 早已是完整删除，此前无命令/无界面入口；线上 `data` 是 `()`；前端 `tagDelete`，界面先 `window.confirm` |
| `tag.list` | 列出仓库内**全部 tag 实体**（D23 按仓库隔离） | `{ repoId }` | `{ ok, data: { items } }` | **已包装** | 线上 `data` 是裸数组；元素 `TagItem` 为蛇形：`id` / `repo_id` / `name` / `color`（无层级信息，层级走 `tag.tree` / `tag.relation.*`）；前端 `api/tag.ts` |
| `rating.set` | 设置评分 | `{ repoId, fileId, rating }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`；越界评分 → `validation` |
| `rating.get` | 读取文件评分 | `{ repoId, fileId }` | `{ ok, data: { rating \| null } }` | **已包装** | 线上 `data` 是 `i64 \| null`；`null` = 该文件无评分行（**不是** 0 分）；前端 `api/rating.ts` |

tag 实体按仓库独立（D23）；人工 tag 与自动 tag 的关联使用独立表，同名可共存（D21）；tag 关系为多父级 DAG，是关系图谱数据源（D22）。

- `tag.tree` 中多父级 tag 在每个上级下各出现一次并标记 `is_cross`（前端以浅蓝色标示，D24）。
- `tag.createChild` / `tag.createSibling` 若同名 tag 已存在，则**复用该实体并建立层级**（即建立交叉），不重复创建。
- `tag.move`：`newParentId` 有值则替换层级上级；为空则移到根。会校验跨仓库与成环（不能移到自己的下级）。
- **D79 前端封装补齐（2026-09）**：这 6 条关系/摘挂命令（`tag.relation.add/remove/list/parents/children`、`tag.detach`）后端**早已实现**，缺的只是 `apps/desktop/src/app_ui/shared/api/tag.ts` 的封装，现已补上（D79 决定「保留契约 + 补前端封装」）。
  - **口径说明（比 D79 多一条）**：D79 只明列五条（`remove`/`list`/`parents`/`children`/`detach`），`tag.relation.add` 在对账里被归到「名称或载荷不一致」（`docs/architecture/command-event-drift.md:141`），但该行备注已注意到"前端 `api/tag.ts` 未封装"。**没有 `add` 就只能删不能建**，其余五条因此不可用，故一并补齐——这是把同类的封装缺口一次补齐，**不改 D79 的任何决定**。
  - 这 6 条**已随 `tag` 批次一起完成 D76 迁移**（2026-09）：现在标 `已包装`，并由 `pnpm check:commands` 双向守护（文档标已包装 → 代码必须真包装；标裸返回 → 代码不许已包装）。

### 3.6 `fsops.*`

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `fsops.copy` | 源间复制 | `{ repoId, fileIds, targetSourceId, targetPath? }` | `{ ok, data: { opRecordId, affected } }` | **已包装** | **D76 批次 `fsops` 已迁移**（2026-09）。线上 `data` 是 `{ op_record_id, affected }`（文档只写 `{ opRecordId }`）；`opRecordId` **必须返回**（真实文件操作要留操作记录）；前端 `api/fsops.ts` |
| `fsops.move` | 源间剪切/移动 | `{ repoId, fileIds, targetSourceId, targetPath? }` | `{ ok, data: { opRecordId, affected } }` | **已包装** | 同上；移动保留解释数据（tag/评分/相册成员跟随原 ID） |

内容哈希一致则 tag/评分/相册成员不丢失（RFC 0001）。操作必须可记录。

### 3.7 `task.*`

**并发与幂等口径（2026-09，缺陷 0003 修复后定稿）**：

1. **单任务闸门**：同一时刻**至多一条长任务**（扫描或卸载）。新任务在闸门被占用时返回 `conflict`（`已有任务正在进行中…`），不会排队或并行。
2. **一切按 `taskId` 定位**：`task.cancel` / `task.pause` / `task.resume` 都**必须**带 `taskId`（契约从第一天就是这么写的；实现此前用全局标志，已修正）。后端按 `task_id` 登记控制块，请求只作用于**命中的那一条**。
3. **幂等，不把竞态当错误**：目标不是当前任务（已结束 / 从未存在，例如浮窗按钮与任务收尾的竞态）时，取消返回 `cancelled: false`、暂停/恢复返回 `accepted: false`，**HTTP 层仍是成功**；只有空 `taskId` 才是 `validation`。
4. **暂停/恢复只对扫描成立**：卸载的清理循环在单事务里推进、没有暂停点，对它暂停返回 `accepted: false`（不是错误）。扫描的暂停在**下一个文件处理前**生效。
5. **取消是协作式的**：置位取消标志后，任务在下一个检查点收尾，并**照常发出终止事件**（`scan.completed` 带 `cancelled: true` / `source.unmount.completed` 带 `cancelled: true`）——取消不是错误。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `task.cancel` | 取消**指定**长任务 | `{ taskId }` | `{ ok, data: { cancelled } }` | **已包装** | **2026-09 已修（缺陷 `docs/issues/0003`）**：`commands/source.rs` 的 `task_cancel(task_id, …)`；`cancelled` = 请求是否命中当前任务（`false` = 任务已结束，**不是错误**）；空 `taskId` → `validation`；前端 `api/source.ts` 的 `taskCancel(taskId)` |
| `task.pause` | 暂停**指定**扫描任务 | `{ taskId }` | `{ ok, data: { accepted, paused } }` | **已包装** | **2026-09 已修（缺陷 0003）**：只有扫描可暂停，其余一律 `accepted: false`；`paused` = 调用后的挂起状态（受理后为 `true`）；**前端已封装**（`taskPause(taskId)`），浮窗按任务给出暂停按钮 |
| `task.resume` | 恢复**指定**已暂停的扫描任务 | `{ taskId }` | `{ ok, data: { accepted, paused } }` | **已包装** | **2026-09 已修（缺陷 0003）**：受理后 `paused` 恒为 `false`——单看 `paused` 无法区分"已恢复"与"任务已结束"，故并列回报 `accepted`；前端 `taskResume(taskId)` |
| `task.status` | 长任务快照（前端进度浮窗的对账依据） | `{}` | `{ ok, data: { busy, taskId, kind, paused } }` | **已包装** | 线上另有 `taskId` / `kind`（`scan` \| `analyze` \| `unmount` \| `backfill`；**2026-09 追加 `analyze`** = `file.reanalyze` 的单文件分析任务；**2026-11-11 追加 `backfill`** = 图片尺寸回填，缺陷 0043 阶段 2）/ `paused`（仅扫描任务有值，无任务为 `null`）：浮窗重建后要先问清"当前是哪条任务"才能按 `taskId` 操作（缺陷 0003）；浮窗若因界面线程繁忙丢掉终止事件，可据 `busy` 收起「永远转圈」的浮窗；前端 `api/source.ts` 的 `taskStatus()` |

### 3.8 `ai.*`

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `ai.tagging.submit` | 提交 AI 打标 | `{ repoId, fileIds, providerConfigId, options }` | `{ ok, data: { taskId } }` | **已包装** | **D76 批次 `ai` 已迁移**（2026-09）。线上 `data` 是 `Vec<String>`（文档写单值 `taskId`）；**前端未封装**（当前无调用方） |
| `ai.config.create` | 创建 AI 提供方配置引用（**不保存密钥明文**） | `{ provider, model?, configJson }` | `{ ok, data: { config } }` | **已包装** | 线上 `data` 是 `AiConfigItem`（蛇形 `config_json` / `created_at`）；**应用级**（全局库），不带 `repoId`；未打开全局库 → `not_found`；前端未封装 |
| `ai.config.list` | 列出 AI 提供方配置 | `{}` | `{ ok, data: { items } }` | **已包装** | 线上 `data` 是裸数组、应用级、无参数；前端未封装 |
| `ai.config.remove` | 删除 AI 提供方配置 | `{ configId }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`、应用级；前端未封装 |
| `ai.tagging.status` | 查询单个打标任务状态 | `{ taskId }` | `{ ok, data: { task \| null } }` | **已包装** | 线上 `data` 是 `{task_id,status} \| null`；`null` = 队列中无该任务；前端未封装 |
| `ai.tagging.run` | 执行队列中的打标任务并返回汇总 | `{}` | `{ ok, data: { processed, written, overwritten, undoIds } }` | **已包装** | 线上 `data` 是 `AiRunSummary`（蛇形 `undo_ids`）；骨架阶段用占位提供方，不产生候选 tag；前端未封装 |

AI 输入/输出/回写遵循决策 D6 + D21：输入含文件 ID、图像访问句柄、模型/提供方配置、任务选项；输出含候选 tag、置信度、来源模型、生成时间；回写**只写自动组**（`file_auto_tags`）并标记来源/置信度/生成时间，**不得修改人工 tag**（`file_tags`），自动组内高置信更新必须生成撤销记录。

### 3.9 `media.*`（**已退役**，2026-11-11 / D163）

libmpv 播放路径 2026-09 起休眠（播放器面板改走 DOM `<video>`，缺陷 0001 / RFC 0005），
2026-11-11 随休眠代码一起删除（缺陷 0047 / **D163**）：

- 桥接层 `apps/desktop/src-tauri/src/commands/media.rs`（11 条命令）与 `embed_window.rs`（Win32 原生渲染子窗口）整文件删除；`main.rs` 的命令注册段与 `AppState` 的 `media` / `media_embed` 字段同步移除。
- `crates/hp-media/src/player.rs`（`MediaProcess` / `DEFAULT_PIPE_PATH`）与其 `#[ignore]` 生命周期测试删除，crate 不再依赖 `windows` crate（唯一用途是 mpv 的 `PeekNamedPipe`）。
- 前端 `app_ui/shared/api/media.ts`、`app_ui/shared/types/media.ts`、`test_ui/api/media.ts`、`test_ui/panels/MediaPlayerPanel.tsx` 删除——四者自 2026-09 起就是 0 引用的死代码。
- mpv 二进制资产已于同日移出仓库（**D162**），发布包不再分发它。

**原命令表（11 条 `media.*` 的请求 / 响应 / 错误码口径）与 D76 批次迁移细节保留在 git 历史**
（本文件 2026-11-11 之前的版本）与 `docs/architecture/command-event-drift.md`（2026-09 漂移清单）。
将来若真要重启原生播放，必须按当时的契约重新裁决，**不得**从历史残页推断"这些命令还在"。

**播放器面板的交互（2026-09 用户裁决，仍有效）**：面板**不放**播放/暂停/定位/停止按钮；
**单击画面 = 暂停 / 继续**（DOM `<video>` 实时 `.paused`，无状态过期），画面下方一根
**进度条**（可拖动定位，实时同步进度）。画面区**不显示**「单击暂停/播放」提示文字。
进度来自 `<video>` 的 `timeupdate` / `loadedmetadata` 事件；面板**不能**用"自己发起过
播放"来判断是否有会话，因为蓝图双击是宿主直接发起播放的。

**播放器面板的音量（2026-11-07 用户要求，D142，仍有效）**：进度条行**最右端**一枚**音量图标**
（静音 / 有声 / 过半三态，语义只走 `aria-label`），点击在图标上方弹出**竖状控制条**（0–100
百分比；再点图标、点浮层之外、按 `Esc` 收起）。音量是**输出**控制，不属于上面被禁的
播放/暂停/定位/停止四类传输控制，故与「面板不放按钮」不冲突。它**不经过**本文件的任何
`media.*` 命令或事件：音量存成面板设置 `panel.player.volume`（默认 `100` = 原声），
读走 `usePanelSettingValue`（含声明缺省与热更新），写走 `setting.set` + 本地
`setting.changed` 广播，仅由面板把值应用为 `video.volume` / `video.muted`。

**`media.*` 命令必须都是 `async fn`（2026-09 修复）**：`#[tauri::command]` 对普通 `fn`
用 `ExecutionContext::Blocking`，命令体**在主线程执行**；而本组命令会做阻塞操作
（`media.play` 等 mpv 建管道最长 5s、其余要抢同一把 `media` 锁）。若在主线程上阻塞，
整个界面会卡死（实测：从媒体预览连续双击两次必现）。因此这些命令统一 `async fn`，
阻塞部分交给 `spawn_blocking`；触碰 `state.media` 锁的命令都走同一条阻塞线程池。

嵌入窗口几何使用**主窗口客户区坐标、物理像素**（`apps/desktop/src/app_ui/shared/types/media.ts:35` 注释）；渲染目标从独立窗口切到面板嵌入时，后端会重启常驻子进程以应用新 `--wid`（`commands/media.rs:89-95`）。

### 3.10 `color.*`

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `color.extract` | 浏览时按需提取调色板（仅图片） | `{ repoId, fileId }` | `{ ok, data: { taskId } }` | **已包装** | **D76 批次 `repo/layout/color` 已迁移**（2026-09）。异步命令，用 `ApiAsync`；线上 `data` 是裸 `taskId` 串。非图片在**后台**报 `validation` 并广播空调色板的 `color.extracted`（提取失败按空结果收敛，不阻塞界面） |
| `color.set` | 手动调整/锁定色值 | `{ repoId, fileId, colorJson }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()` |
| `color.get` | 读取文件色彩参考 | `{ repoId, fileId }` | `{ ok, data: { colorJson \| null } }` | **已包装** | 线上 `data` 是 `string \| null`；`null` = 该文件尚无色彩参考；存的是 `color_json` 全文（提取后形如 `{"version":2,"colors":[...],"locked":false}`；`version` 是**缓存格式版本**，与 `hp_media::PALETTE_FORMAT_VERSION` 同源，前端 `shared/paletteJson.ts` 据此把旧版本缓存当「未提取」自动重算，`locked:true` 的手动锁定结果不受版本影响）；前端 `api/color.ts` |

色彩参考仅图片（D18）；自动提取结果可被手动调整覆盖；按仓库隔离。**面板侧口径（D81）**：色彩参考面板只保留调色板（8 色色带），点击色块显示色值并可复制（格式由 `color.valueFormat` 切换），调色板由**全面分析**（源扫描 / 源全量重扫 / 「重新分析该文件」）顺带提取，界面不再触发提取（`color.extract` 保留但无界面调用方，见 D82）；`color.set` 的手动锁定暂无面板入口但命令与数据保留。

### 3.11 `plugin.*`

插件命令统一走 `plugin.{pluginId}.{action}` 命名空间，请求体必须含 `repoId`，由宿主校验该插件在当前仓库已启用且已获对应能力授权（RFC 0004）。

以下是**宿主侧插件管理命令**（实现在 `apps/desktop/src-tauri/src/commands/` 下的插件域文件：`plugin.rs`（安装 / 发现 / 版本）、`plugin_lifecycle.rs`（启用 / 禁用 / 状态 / 加载）、`plugin_contributions.rs`（注册视图）、`plugin_control_channel.rs`（`plugin.panelSchema` / `plugin.validateControl`）、`plugin_control_event.rs`（`plugin.controlEvent`），另有两条自成一体的通道 `plugin_catalog.rs`（`plugin.catalog`）与 `plugin_panel_data.rs`（`plugin.panelData`），以及 Python 运行时状态 / 自检的 `python_runtime.rs`（`plugin.pythonRuntimeStatus` / `plugin.pythonRuntimeSelftest`，issues/0040）；注册于 `main.rs`）。它们操作**全局**插件注册表与应用数据目录下的插件根，因此 `plugin.*` 中只有按仓库生效的那几条带 `repoId`：`plugin.enable` / `plugin.disable` / `plugin.state` / `plugin.load` / `plugin.controlEvent` 带，`plugin.list` / `plugin.discover` / `plugin.installLocal` / `plugin.installBundled` / `plugin.versions` / `plugin.rollback` **不带**。上面第 1 节「请求体必须含 `repoId`」的规则约束的是**插件自身实现**的 `plugin.{pluginId}.{action}` 命令，不适用于本表的管理命令。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `plugin.list` | 列出已安装插件 | `{}` | `{ ok, data: { items } }` | **已包装** | **D76 批次 `plugin` 已迁移**（2026-09）。线上 `data` 是裸数组；元素 `PluginItem` 为蛇形：`trust_level` / `source_kind` / `source_ref` / `runtime_kind` / `installed_at`；应用级、无参数；前端 `api/plugin.ts` |
| `plugin.discover` | 扫描目录下的插件包（**不安装**） | `{ dir }` | `{ ok, data: { items } }` | **已包装** | 线上 `data` 是裸数组；元素仅 `id` / `name` / `version`；无状态、无应用数据目录访问；前端 `api/plugin.ts` |
| `plugin.installLocal` | 安装本地路径插件包并注册 | `{ path }` | `{ ok, data: { plugin } }` | **已包装** | **来源与信任由宿主判定**：注册表 `source_kind` / `trust_level` 同源于 `InstallSource::LocalPath`（本地路径恒为 `local-path` / `local-dev`），manifest 自称的 `source` 一律忽略（RFC 0009 / 缺陷 0008），推导在 `crates/hp-plugin-host/src/install.rs:161`；落盘到插件根后写全局注册表；前端 `api/plugin.ts` |
| `plugin.installBundled` | 安装**随应用分发**的 system 插件包（`plugins/system/*`）并登记注册表 | `{}` | `{ ok, data: { root, items } }` | **已包装** | **命令不带参数**：既不接受路径也不接受插件 id——"能指定安装位置"的 `system` 入口等于把缺陷 0008 从后门放回来。来源与信任由宿主判定，同源于 `InstallSource::Bundled`（恒为 `system`），推导在 `crates/hp-plugin-host/src/install.rs`（`install_registry_row` / `install_or_reuse_registry_row` 共用同一处推导）；逐项 `status` ∈ `installed` / `alreadyInstalled`（**幂等**：同版本目录按 RFC 0004 不可变，复用而不覆盖）/ `skipped`（目录内没有 `plugin.manifest`）/ `failed`（单项失败不阻塞其余，`message` 为诊断串）；元素字段为**蛇形**（`plugin_id`），与 `plugin.list` 的管理命令同口径（命令返回值不是事件载荷，不受 D77 约束）。**根目录解析**：`HP_BUNDLED_PLUGINS_DIR` 优先 → 否则自工作目录 / 可执行文件目录向上查找 `plugins/system`。**随包分发已落地（2026-10）**：`tools/package-build.mjs` 把 `plugins/system/` 与 `external-cli/`（ffmpeg 运行时子集）复制到**包内 exe 同级**，与仓库内布局同构，故上述"向上查找"从 exe 目录**第一跳**即命中、包整夹搬走后仍可用；打包脚本带 fail-closed 自检（缺 `plugin.manifest` 等即失败），`pnpm check:bundled-runtime` 守护该口径。`tauri.conf.json` 仍**没有** `bundle.resources` —— 本仓库走 `tauri build --no-bundle` + 打包脚本的**便携文件夹包**形态，不生成安装器，因此随包分发由打包脚本承担（当初记的"打包边界未落地"即此缺口，已按该形态补齐）。找不到根目录 → `not_found`。安装**不广播** `plugin.changed`（同 `plugin.installLocal`：刚装上的插件尚未按仓库启用）。前端 `api/plugin.ts:pluginInstallBundled`，触发点 `apps/desktop/src/app_ui/panels/PluginPanel.tsx` |
| `plugin.controlEvent` | 把**控件交互**回传给插件（控件标准第 6 节 / D63） | `{ repoId, panelId, controlId, event, eventId, value?, target? }` | `{ ok, data: { panel_id, plugin_id, control_id, event, event_id, method } }` | **已包装** | **命令形态是 2026-09 的落地裁决**：本契约第 6 节写的字面命令名 `plugin.{pluginId}.{eventId}` 要求**动态注册**，而 Tauri 命令是**静态注册**的。因此拆成两段——「前端 → 宿主」用这一条**通用**命令，「宿主 → 插件」仍发**契约的字面方法名** `plugin.{pluginId}.{eventId}`（`crates/hp-plugin-host/src/channel.rs:52` 的 `CONTROL_EVENT_METHOD_PREFIX` / `:55` 的 `control_event_method`）。**插件侧看到的协议与规范一致**，偏差只落在宿主命令这一层。<br>**载荷**：插件侧参数与第 6 节逐字一致（`{ panel_id, control_id, event, value?, target? }`）——**事件 id 由方法名承载、不进载荷**，因此没有扩展载荷结构。<br>**fail-closed 校验（全在宿主侧，不靠前端自证）**：面板归属 + 该插件在该仓库已启用且已获 `ui.panel`（复用 `panel_owner_enabled`）；`event` 必须是宿主谓词表六个之一（`cancel` 不在表内）；`eventId` 必须在 manifest `events` 里**声明过**；`value` 只收标量。失败码：未启用/未获能力 → `permission`、无归属 → `not_found`、事件名非法 / id 未声明 / `value` 非标量 → `validation`、入口缺失 / 超时 / 超限 / JSON-RPC error → `plugin`。<br>**未声明在 schema `on` 里的事件不调用本命令**（调用方先判映射，缺失即记一次忽略，规范第 6 节）。<br>**交付代价如实记录**：沿用 `external-process` 的一次一问一答，**每次点击起一个插件进程**；常驻进程与重启退避/不健康标记（`external-process` 监督）仍未实现。<br>**同时作为蓝图事件源上报**：同名触发词（`click` / `double_click` / `selection_change`）上报 `BlueprintEngine`，`control` 节点按既有 `panel_id` 匹配（`BlueprintTargetRef.panelId`，选择加入式 → 不带 `panelId` 的上报零回归）；**`controlId` 不参与匹配**（那是 2026-09 已取消的 D56「浮动控件」绑定口径）。<br>代码 `apps/desktop/src-tauri/src/commands/plugin_control_event.rs:73`，注册 `apps/desktop/src-tauri/src/main.rs:187`；前端 `api/plugin.ts:pluginControlEvent`，接线点 `apps/desktop/src/app_ui/panels/PluginPanelHost.tsx:213`，事件映射 `apps/desktop/src/app_ui/shared/control/controlEvents.ts` |
| `plugin.enable` | 按仓库启用并授权能力 | `{ repoId, pluginId, grants }` | `{ ok, data: { state } }` | **已包装** | 线上 `data` 是 `PluginStateItem`（蛇形 `plugin_id` / `repo_id`）；`grants` 取值受能力枚举校验，未知能力 → `validation`；启用后广播 `plugin.changed`；前端 `api/plugin.ts` |
| `plugin.disable` | 按仓库禁用插件 | `{ repoId, pluginId }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`；禁用后广播 `plugin.changed`；前端 `api/plugin.ts` |
| `plugin.state` | 查询插件在某仓库的启用与授权状态 | `{ repoId, pluginId }` | `{ ok, data: { state \| null } }` | **已包装** | 线上 `data` 是 `PluginStateItem \| null`；`null` = 该仓库从未启用过该插件；前端 `api/plugin.ts` |
| `plugin.load` | 加载插件（**生命周期骨架**） | `{ repoId, pluginId }` | `{ ok, data: { pluginId, repoId, runtimeKind, apiVersion, grants } }` | **已包装** | 线上 `data` 是 `PluginLoadItem`，字段为蛇形 `plugin_id` / `repo_id` / `runtime_kind` / `api_version`；前端 `api/plugin.ts` |
| `plugin.versions` | 列出某插件在磁盘上已安装的版本 | `{ pluginId }` | `{ ok, data: { versions } }` | **已包装** | 线上 `data` 是裸 `string[]`；无 `repoId`；前端 `api/plugin.ts` |
| `plugin.rollback` | 回滚到指定已安装版本（**目录切换，不依赖网络**） | `{ pluginId, version }` | `{ ok, data: { path } }` | **已包装** | 线上 `data` 是裸目录路径串；无 `repoId`；版本目录不存在 → `not_found`；前端 `api/plugin.ts` |
| `plugin.panelSchema` | 向插件查询面板控件 schema（请求名 `ui.panel.schema`，控件标准第 2 节 / D61） | `{ repoId, panelId }` | `{ panelId, pluginId, pluginVersion, apiVersion, schemaJson, cached }` | **已包装** | 代码 `commands/plugin_control_channel.rs:268`；**D76 新增命令走新口径**（`{ ok, data?, error? }`）。失败（超时 2s / 输出 >256 KiB / JSON-RPC error / 入口缺失 / 插件未启用或未获 `ui.panel`）→ `error.code = plugin`（未启用为 `permission`、无归属为 `not_found`）并广播 `plugin.error`（D197 起**归属解析失败也广播**，四条失败路径同一入口）；结果按 `(plugin_id, panel_id, plugin_version)` 缓存且**只缓存成功**（`crates/hp-plugin-host/src/channel.rs`）。当前支持 `external-process` 与 `python`（后者由宿主执行随包 Python 核心的 `python-core.exe --run <版本目录>/<entry>`，见 `docs/spec/control-standard.md` 第 2 节）；`wasm`/`dynamic-library` 返回 `plugin` 错误。面板归属由注册表反查（`hp_plugin_host::PluginHost::find_panel_owner`），不靠 id 字符串切分；前端 `api/plugin.ts:pluginPanelSchema`，消费点 `apps/desktop/src/app_ui/panels/PluginPanelHost.tsx:70` |
| `plugin.panelData` | 面板 `bind` 的**受控取数**（请求名 `ui.panel.query`，控件标准第 5 节） | `{ repoId, panelId, selectedFileId?, binds: [{ kind, name, args? }] }` | `{ panelId, pluginId, pluginVersion, results, missing }` | **已包装** | 代码 `commands/plugin_panel_data.rs`（`plugin_panel_data` + `fetch_panel_data`）；**D76 新增命令走新口径**。`results` 的键是**宿主构造**的快照键 `"{kind}:{name}"`（与前端 `makeControlDataSnapshot` 的查键、Rust `PanelQuerySpec::snapshot_key` 三处逐字一致——`check:controls` 有断言）。`missing` 是插件**未返回**的键：按空结果渲染空态，**不是错误**。**fail-closed**：`bind.name` 必须在 manifest `data_queries` 声明过（未声明 → `validation`），`bind.kind` 是闭集 `panel`/`selection`（`repo` 未开放）。**一次问完**（全部 `bind` 装在一次请求里）；**不缓存**（数据陈旧风险与 schema 不同）。失败口径与 `plugin.panelSchema` 相同（2s / 256 KiB / `plugin.error`）；`binds` 为空时**不起进程**，直接返回空结果。**范围边界**：不校验单条结果与 manifest `returns` 的匹配（`PanelOwner` 只带查询名）。前端 `api/plugin.ts:pluginPanelData`，消费点 `apps/desktop/src/app_ui/panels/PluginPanelHost.tsx` |
| `plugin.catalog` | 「扩展」菜单的**已安装插件目录**：**每个插件一行**（面板内嵌），**含未启用**的 | `{ repoId }` | `{ ok, data: { items } }` | **已包装** | 代码 `commands/plugin_catalog.rs`（`plugin_catalog` → `hp_plugin_host::PluginHost::plugin_catalog`）；**D76 新增命令走新口径**。**与 `plugin.contributions` 是两条不同口径，不要合并**：那个只报该仓库**已启用**的插件（注册表用——启用即授权能力，属安全口径），本命令报**全部已安装**的并附带 `enabled`，让"装了但没启用"在界面上可见。元素字段驼峰：`pluginId` / `pluginName` / `trustLevel` / `runtimeKind` / `enabled` / `stateless`（**无启用语义**：纯数据包装完即生效，界面**不得**画启用开关，RFC 0008 D36.9）/ `capabilities`（manifest 声明能力，界面据此发起启用，**禁止硬编码** `repo.read`）/ `panels`（`[{ id, titleKey }]`，**可为空**）。**重构背景（issues/0038）**：旧口径是「面板目录」——一行一个面板、无面板用 `panel = null` 哨兵硬塞，「有没有面板」被当成「有没有启用语义」；随包 system 插件 `python-core`（`external-process` + `contributions: []`）因此被误判为纯数据扩展、不给开关。现每插件一行、面板内嵌，**只按 `stateless`（运行时形态）归组**：`stateless=false` 的全部带开关（含无面板系统插件），`stateless=true` 的整组排**最后**、不给开关。`repoId` 为空仍可调用（后端按空仓库处理，`enabled` 全为 false）。宿主 API 版本不兼容的插件整条缺席（不是错误）。前端 `api/plugin.ts:pluginCatalog`，消费点 `apps/desktop/src/app_ui/menu/MenuBar.tsx`（插件行：名字 + 右侧启用开关；其 `panels` 另作可打开的子行；数据扩展行：只列、无开关） |
| `plugin.validateControl` | 业务级控件校验（控件标准第 7 节 / D62） | `{ panelId, schemaJson }` | `{ errors, warnings }` | **已包装** | 代码 `commands/plugin_control_channel.rs:276`；**D76 新增命令走新口径**。复用 `crates/hp-core/src/control.rs` 的 `ControlSchema::validate`（不另写口径）；JSON 不可解析时以 `errors` 返回而**不是**命令级失败，故 `ok: true` 不等于 schema 可用；声明表（`data_queries` / `events`）来自 `find_panel_owner`，面板无归属插件时声明表为空（fail-closed）；前端 `api/plugin.ts:pluginValidateControl` |
| `plugin.pythonRuntimeStatus` | 查随包 Python 核心 system 插件的**安装 / 启用 / 启动器**状态（纯读，不拉起进程） | `{ repoId }` | `{ ok, data: { pluginId, installed, version, trustLevel, runtimeKind, enabled, launcher, launcherExists } }` | **已包装** | 代码 `commands/python_runtime.rs`；**issues/0040**。`enabled` 是**该仓库有效启用**：`plugin_repo_state` 无状态行按**默认启用**（随包 python 插件开箱可用），仅显式 `enabled=false` 才停用；与 `plugin.catalog` 里 python-core 行的 `enabled` 同源于 `hp_plugin_host::python_core_enabled`（`crates/hp-plugin-host/src/python_core.rs`）。`repoId` 为空仍可调用（按默认启用上报）。`installed=false` / `launcherExists=false` 用于诊断随包分发缺失，不是错误。前端 `api/plugin.ts:pluginPythonRuntimeStatus` |
| `plugin.pythonRuntimeSelftest` | **真正拉起** `python-core.exe --selftest`，回报解释器版本 | `{ repoId }` | `{ ok, data: { enabled, output } }` | **已包装** | 代码 `commands/python_runtime.rs`；**issues/0040**。**闸门与运行时一致**：`python_core_enabled` 为 false 时直接 `permission` 拒绝、**不拉起解释器**（MCP 真机验收据此验证「停用 → 自检失败 → 启用 → 自检成功」）。取路径在全局库锁内完成，**起进程前丢锁**（自检可能阻塞到 `SELFTEST_TIMEOUT_SECS=10`）；`output` 是 `python-core.exe --selftest` 打印的文本（含 CPython 版本）。`hp_plugin_host::python_core_selftest` 用 std 线程 + `mpsc::recv_timeout` 兜底，不新增依赖。前端 `api/plugin.ts:pluginPythonRuntimeSelftest` |

### 3.12 `blueprint.*`

蓝图命令（RFC 0007；载荷经 `hp-dto` 生成 shared-types）。所有命令带 `repoId`，按仓库隔离。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `blueprint.list` | 列出仓库蓝图 | `{ repoId }` | `{ ok, data: { items } }` | **已包装** | **D76 批次 `blueprint` 已迁移**（2026-09）。线上 `data` 是裸数组 |
| `blueprint.get` | 读取蓝图文档 | `{ repoId, blueprintId }` | `{ ok, data: { blueprint \| null } }` | **已包装** | 线上 `data` 是裸 JSON 串；行不属于该仓库时按"不存在"处理 |
| `blueprint.getDefault` | 读取**库存**默认蓝图文档（D58） | `{ repoId }` | `{ ok, data: { blueprintJson \| null } }`（无库存默认 → `null`；**常量回退与补种由前端运行时完成**，见 RFC 0007 决策 2） | **已包装** | 线上 `data` 是裸 `string \| null` |
| `blueprint.create` | 新建蓝图（可带结构骨架/模板） | `{ repoId, name, fromTemplateId?, blueprintJson? }` | `{ ok, data: { blueprint } }` | **已包装** | 线上 `data` 是 `BlueprintItem`；空名 → `validation`、模板不存在 → `not_found`、文档校验不过 → `validation` |
| `blueprint.save` | 整文档保存（校验后） | `{ repoId, blueprintId, name?, blueprintJson }` | `{ ok, data: { updatedAt } }` | **已包装** | 线上 `data` 是 `BlueprintItem`（文档写 `{ updatedAt }`）；未给 `name` 时沿用库中现有名称；校验不过 → `validation`；正式版禁止修改「默认」蓝图，开发版允许并保留 `origin='seeded'` |
| `blueprint.syncBuiltin` | 开发版（Alpha/dev）强制同步内置出厂默认蓝图 | `{ repoId, name, blueprintJson }` | `{ ok, data: BlueprintItem }` | **已包装** | 仅 `pipeline === "dev"` 放行；广播 `blueprint.changed` |
| `blueprint.export` | 导出蓝图为格式化 JSON | `{ repoId, blueprintId, path? }` | `{ ok, data: string }` | **已包装** | 行不属于该仓库 → `not_found`；给 `path` 时同时落盘 |
| `blueprint.delete` | 删除蓝图 | `{ repoId, blueprintId }` | `{ ok, data: { ok } }` | **已包装** | 线上 `data` 是 `()`（序列化为 `null`）；行不属于该仓库 → `not_found` |
| `blueprint.setDefault` | 设为默认 | `{ repoId, blueprintId }` | `{ ok, data: { ok } }` | **已包装** | 线上 `data` 是 `()` |
| `blueprint.validate` | 校验图文档 | `{ repoId, blueprintJson }` | `{ ok, data: { errors, warnings } }` | **已包装** | **`ok: true` 不等于文档有效**：硬错误在 `data.errors`（服务端复算结果），前端必须自己看 `errors`；只有"命令层失败"（未打开仓库等）才走 `error` |
| `blueprint.currentLayer.get` | 读取该仓库的当前层（D54） | `{ repoId }` | `{ ok, data: { layerKey \| null } }` | **已包装** | 线上 `data` 是裸 `string \| null` |
| `blueprint.currentLayer.set` | 记住该仓库的当前层（D54，多窗口后写覆盖） | `{ repoId, layerKey }` | `{ ok, data: { ok } }` | **已包装** | 线上 `data` 是 `()` |
| `blueprint.template.list` | 列出全局模板 | `{}` | `{ ok, data: { items } }` | **已包装** | 线上 `data` 是裸 `BlueprintTemplateItem[]` |
| `blueprint.template.install` | 模板复制进仓库 | `{ repoId, templateId, name? }` | `{ ok, data: { blueprint } }` | **已包装** | 线上 `data` 是 `BlueprintItem`；模板不存在 → `not_found`；未给 `name` 时用 `templateId` 作名字 |

- **`validate` 必须同时返回 `errors` 与 `warnings`**（硬错误拒绝保存；`warnings` 为"未接通"软告警，不阻塞）。
- **生效蓝图优先级（D58）**：当前布局绑定的第一个蓝图 → 该仓库 `is_default` → 内置默认。
- **层（D51/D53/D54）**：层是文档内部结构，命令载荷仍是**整文档**；层的增删改名排序由**前端编辑器**完成（不新增层的 CRUD 命令），**当前层**按仓库持久化走 `blueprint.currentLayer.get/set`（应用设置键 `blueprint.currentLayer.{repoId}`，D54）。
- **布局 → 蓝图自动同步（D59）**：`layout.save` 会增量补 `control`/`group` 节点与 `contains` 边（D59：不用 `memberOf`），并**广播 `blueprint.changed`**；该行为可开关（默认开）。

### 3.13 `setting.*`（「全部设置」系统界面，RFC 0010 决策 7）

「全部设置」是**应用级系统界面**（`docs/spec/settings-standard.md`）：**不按仓库隔离**，因此本组命令**不带 `repoId`**（例外见下），读写全局库 `app_settings` 键值对。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `setting.get` | 读取单个设置值 | `{ key, repoId? }` | `{ ok, data: { value \| null } }` | **已包装** | `commands/repo.rs` 的 `setting_get`（D76 口径：`{ ok, data?, error? }`）；值在线上是**字符串**，逻辑类型由注册表 `kind` 在前端解码（`decodeSettingValue`）；`repoId` 仅对 `scope = "repo"` 项有意义（键 `{key}.{repoId}`），**其余项忽略**；未知键 → `validation` |
| `setting.set` | 写入单个设置值（标量） | `{ key, value, repoId? }` | `{ ok, data: { ok: true } }` | **已包装** | `commands/repo.rs` 的 `setting_set`；**四条规则全部在宿主执行**（见下方规则节）：未知键 → `validation`、按注册表 `kind` 校验值、插件项未获 `requires_capability` → `permission`、仅 `scope = "repo"` 项拼 `repoId`；写入后广播 `setting.changed` |
| `setting.list` | 列出全部设置值（渲染「全部设置」用） | `{ repoId? }` | `{ ok, data: { items: [{ key, value }] } }` | **已包装** | `commands/repo.rs` 的 `setting_list`；`app_settings` 的**原始转储**（含 `repo.default` 等宿主内部键），不做注册表过滤——过滤会让"未设置 vs 设成缺省"无法区分 |
| `setting.reset` | 重置某设置项为默认值（删除该键） | `{ key, repoId? }` | `{ ok, data: { ok: true } }` | **已包装** | `commands/repo.rs` 的 `setting_reset`；未知键/`scope` 口径与 `setting.set` 完全一致；并广播 `setting.changed` |
| ~~`setting.registry`~~ | ~~取设置注册表~~ | — | — | **已改判：非命令** | **不实现为 Tauri 命令**（2026-09 裁决，见下方规则） |
| ~~`setting.search`~~ | ~~搜索设置项~~ | — | — | **已改判：非命令** | 同左；搜索必须匹配**当前语言**文案，Rust 侧无 i18n |

规则：

- **`setting.registry` / `setting.search` 改为前端函数，不是命令（2026-09 裁决）**：
  - 原因一：设置注册表 = **TS 静态声明**（`packages/config/src/settings.ts` 的宿主项 + `panels.ts` 的面板项）+ **插件贡献**（已由既有 `plugin.contributions` 命令送到前端）。做成命令必须在 Rust 侧重新推导一遍同样的数据 —— 纯重复，且会立刻漂移。
  - 原因二：**搜索必须匹配 `title_key` 的当前语言文案**（`docs/spec/settings-standard.md` 第 6 节），而 i18n 资源在**前端**；Rust 侧没有该数据，`setting.search` 作为命令在架构上不成立。
  - 落点：`apps/desktop/src/app_ui/settings/settingsRegistry.ts`（`sectionsOf` / `searchSettings`）。**注册表不落库、不经命令**。
- **现状与迁移（重要）**：`setting.get` / `setting.set` **原本就存在**（键与值都是字符串）且已在 2026-09 **就地迁移**为标量值 + `repoId` 分仓键；`setting.list` / `setting.reset` 同批实现。逐条差异见 `docs/architecture/command-event-drift.md` 第 1.11 节。
- **值一律标量**（string / number / bool）；**不接受**嵌套对象或任意表达式（与 D32 同口径）。**存储**是 `app_settings` 的 TEXT（最小形式：`true`/`false`/十进制/原文），**线上**（`setting.get` 的 `value`）是 **JSON 标量或 `null`**（`null` = 未设置；形状见 `commands/repo.rs:28`-`30` 的 `SettingValueResult`）。逻辑类型由注册表的 `kind` 决定，前端 `decodeSettingValue` 解码；Rust 侧 `decode_setting_value`（`:54`）只是**未指定 `kind` 时的保守兜底**，不会篡改字符串设置。
- **`scope = "repo"` 的设置项**按仓库隔离，键为 `{key}.{repoId}`；这类项的命令请求体**必须**带 `repoId`，其余项**不得**带（带了即忽略）。
- **插件设置键强制加前缀**：`plugin.<plugin_id>.`，由宿主拼接，插件不能自定义前缀（`docs/spec/settings-standard.md` 第 7 节）。
- **未知键**：`setting.set` 拒绝（`validation`），避免把 `app_settings` 当任意键值存储用。
- **插件项不满能力**时 `setting.set` 返回 `permission`；界面按注册表的 `requires_capability` 置灰。
- **✅ 四条规则于 2026-09 全部落地（宿主执行，不是前端自证）**。落点：`crates/hp-core/src/setting_registry.rs`（`validate_setting_value` + `scoped_storage_key`，含单测）、`crates/hp-core/src/system_settings_generated.rs` 与 `crates/hp-core/src/panel_settings_generated.rs`（**宿主项 / 面板项**校验镜像，均由 `tools/gen-setting-facts.mjs` 生成）、`crates/hp-plugin-host/src/host.rs` 的 `PluginHost::find_setting_decl`（插件项按 manifest 反查）、`apps/desktop/src-tauri/src/commands/repo.rs` 的 `resolve_setting_target` / `ensure_setting_capability` / `prepare_setting_write`。
  1. **未知键拒绝** → `resolve_setting_target`：宿主/面板项取镜像，插件项取 manifest 声明，都没有即 `validation`（"未知设置键"）；
  2. **按 `kind` 校验** → `validate_setting_value`：`switch`/`checkbox` 要布尔、`numberInput`/`slider` 要数值、`textInput` 要字符串、`select` 必须命中声明里的 `options`（**空 `options` 的 `select` 直接拒绝**——无法校验的枚举等于没有约束）；`null`/数组/对象一律拒绝（同 D32）；
  3. **插件项 `permission`** → `ensure_setting_capability` 用 `PluginHost::check_capability` 校验 `requires_capability`；**失败关闭**——拿不到 `repoId` 就无法判定该仓库的授权，同样返回 `permission`，不放行；
  4. **仅 `scope = "repo"` 项拼 `repoId`** → `scoped_storage_key`：`app` 项**忽略**传入的 `repoId`（原实现对任意键都拼，已删除），`repo` 项缺 `repoId` 即 `validation`（否则会静默写到应用级键上，跨仓库串值）。
- **注册表的权威声明仍在 TS，Rust 只镜像"校验所需事实"**（id / owner / kind / scope / options / requires_capability，**不含文案**）：D80 已裁决注册表不做成命令，但上面四条必须由宿主执行；**两侧都是生成物**——宿主项 ↔ `settings.ts` 的 `SYSTEM_SETTING_DECLS`（D193）、面板项 ↔ `panels.ts`（D180），由 `tools/gen-setting-facts.mjs` 生成、`pnpm check:setting-facts` **逐字节**比对；`pnpm check:settings` 另加"注册表文件里无手抄设置项、两类事实都从生成物再导出"的反向断言，漂移会被门禁当场拦下。
- **两处**尚未落地**（如实记录，不属上面四条）**：
  1. 插件 `select` 设置项的 **`options` 尚未在 manifest 侧解析**（`PanelSettingDecl` 无该字段），因此宿主对插件 `select` 只能校验"是字符串"，**不假装**校验了枚举归属；TS 侧已按 D80 要求把 `select` 缺 `options` 判为硬错误。
  2. `setting.list` 仍返回**全部** `app_settings` 行（含 `repo.default` / `blueprint.currentLayer.*` 等宿主内部键）；界面按注册表挑选自己要用的行。
- 设置变更**不广播**仓库级事件（不触发蓝图/布局对账）；仅在同一窗口内以 `setting.changed` 通知「全部设置」界面自身刷新。

### 3.14 `panel.*`（**2026-09 裁决：不设命令组**）

本节原声明两条只读命令 `panel.registry` / `panel.settings`。**经 2026-09 裁决，二者均不实现为 Tauri 命令**，理由与 `setting.registry` / `setting.search` 同源（见 3.13 规则第一条）：

- **面板注册表是声明式数据**：宿主内置 17 项在 `packages/config/src/panels.ts`（`BUILTIN_PANEL_SPECS`），插件项经既有 `plugin.contributions` 命令到达前端并登记进注册表。做成命令必须在 Rust 侧重新推导同一份数据。
- **面板设置项 = 声明（TS）+ 当前值**：声明在面板 `settings[]`，当前值由 `setting.get` / `setting.list` 取。属前端组合，不需要专用命令。

| 原声明 | 裁决 | 前端落点 |
| --- | --- | --- |
| `panel.registry` | **非命令**（前端 API） | `packages/config/src/panels.ts`（`allPanels` / `panelSpec`）+ `apps/desktop/src/app_ui/core/panelRegistry.tsx`（`allPanelDefs`） |
| `panel.settings` | **非命令**（前端 API） | `apps/desktop/src/app_ui/settings/settingsRegistry.ts`（按面板分组/分节） |

仍然成立的三条口径（与是否设命令无关）：

- **注册表随插件包存在，不落库**；按该仓库的插件启用状态过滤插件项（未启用的项仍可见，但 `origin` 标注未启用，供界面置灰）。
- **控件 schema 不走本节**：面板内部的控件 schema 经控件标准的运行时通道获取（请求名 `ui.panel.schema`，D61；`docs/spec/control-standard.md` 第 2 节），两者不得混用。
- `has_class` 是「面板」与「类目」之间的唯一开关，蓝图属性面板据此过滤类目候选（`docs/spec/panel-standard.md` 第 5.1 节）。

> **`plugin.contributions` 才是跨层通道**：插件声明的面板/节点/设置分节经 `plugin.contributions`（阶段 4 新增）送到前端，由 `apps/desktop/src/app_ui/core/pluginRegistryHost.ts` 登记/注销三张注册表。**启用状态变化时以 `plugin.changed` 事件触发重建**。

### 3.15 `debug.*`（开发期诊断通道）

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `debug.log` | 追加一行诊断日志到应用数据目录 `debug.log` | `{ message }` | `{ ok, data: { ok: true } }` | **已包装** | 线上 `data` 是 `()`；无 `repoId`（不属于任何仓库）；写盘失败 → `io`。**2026-09 最后一批一并迁移**，桥接层至此不再有"把错误压成 String"的转换函数 |

**这是开发期诊断通道，不是业务命令**：打包运行（无 devtools）时前端据它把链路日志写进应用数据目录的 `debug.log`，文件位置固定、可直接查看，见 `docs/architecture/file-structure.md` 第「实现注意」节（`:250`、`:255`）。前端唯一的调用点是 `apps/desktop/src/app_ui/shared/blueprintRuntime.ts:91`（按需动态 `import` 后 `invoke`），**没有** `api/*.ts` 封装，因此不进前端命令封装的统计口径。

### 3.16 `mcp.*`（内置 MCP 服务）

内置 **MCP（Model Context Protocol）服务**是随应用启动的本机 HTTP 服务，让外部 AI 客户端通过标准协议读取/改写仓库里的数据（D119）。它**不是**给前端用的业务命令族，只有"看状态 / 立即重应用"两条。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `mcp.status` | 查询服务运行状态与客户端接入信息 | `{}` | `{ ok, data: { running, port, allow_write, endpoint, token, tool_count, write_tool_count } }` | **已包装** | 线上 `data` 字段为**蛇形**；返回 `token` 是有意的——本机应用，用户需要把它复制进 MCP 客户端配置 |
| `mcp.reload` | 按当前设置项重新应用服务（供"端口被占、改完再试"） | `{}` | 同上 | **已包装** | 正常情况下无需调用：`setting.set` 写入 `mcp.*` 后**自动应用** |

**启停不给命令开第二个开关**：服务是否运行由设置项 `mcp.enabled` 单一决定（`mcp.port` 改端口、`mcp.allowWrite` 改写权限，写入后立即应用）。这样"设置里是关的、命令却能开"的双真相不可能出现。

**安全边界**：默认关闭；只绑 `127.0.0.1`（局域网连不上）；除 `/health` 与 `OPTIONS` 外都要 `Authorization: Bearer <token>`（token 落在 `data/system/mcp.token`）；写操作另受 `mcp.allowWrite` 二次开关约束。

**HTTP 端点**（同一端口）：`POST /mcp` 收发 JSON-RPC 2.0、`GET /mcp` 打开 SSE 通道（只发保活注释）、`DELETE /mcp` 结束会话、`GET /health` 免鉴权探活。

**MCP 工具表**（`tools/list`，共 202 个；写工具 115 个）：按 12 个领域模块组织（`repo_source_tools` / `file_color_tools` / `album_tag_tools` / `book_tools` / `work_tools` / `music_tools` / `program_tools` / `stats_plugin_tools` / `player_tools` / `ui_tools` / `blueprint_tools` / `layout_tools`），覆盖全部 26 个内置面板与系统域（布局域 12 个：4 只读 + 8 写，全部写操作广播 `layout.changed`；蓝图域 13 个：6 只读 + 7 写；实时面板控制含 `panel_focus` / `viewer_open` / `book_reader_open` / `manga_reader_open` / `player_play` / `player_control` / `music_play` / `music_control`）。**安全边界（「实用开放边界」）**：明确不暴露 `repo_delete`、插件安装/回滚、`update_*`、`assistant_*`、`debug_log`、`app_open_url`、纯二进制/拖拽/控件通道与启动种子同步命令；`program_launch`、`repo_open` / `repo_close`、`source_mount` / `source_unmount` / `source_relocate`、`*_reveal`、`*_delete`、`file_trash` / `file_move` / `file_rename` / `file_copy`、`program_unregister`、`plugin_disable`、`python_runtime_disable` 在 `assistant/tools.rs` 中全部归入 `PermissionLevel::Destructive` 强制人工确认。**每个工具都是对既有 `#[tauri::command]` 或同口径仓储函数的直接调用**，因此 MCP 与界面是同一套语义与错误串。

### 3.17 `interfacePages.*`（垂直界面页的页面组）

垂直「界面页」标签条（D124）的**页面组结构**存取。只有两条：读一份、写一份整包 JSON。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `interfacePages.get` | 读某仓库的界面页分组结构 | `{ repoId }` | `{ ok, data: string \| null }` | **已包装** | 线上 `data` 是**序列化字符串**（未存过则 `null`）；解析容错在前端 `apps/desktop/src/app_ui/shared/interfacePages.ts`，后端不解释内容 |
| `interfacePages.set` | 整包覆盖某仓库的界面页分组结构 | `{ repoId, pagesJson }` | `{ ok, data: () }` | **已包装** | 落库键 `interfacePages.{repoId}`（`app_settings`），**不新增库表**；`repoId` 为空 → `invalidArgument` |

**为什么是"整包 JSON 字符串"而不是拆成组/归属两条命令**：分组结构是**用户导航状态**，不是蓝图语义。它不参与 Rust 蓝图校验（`blueprint_validate`）、不进 `blueprints` 表，因此没有"逐条原子修改"的必要；一次交互只改一个字段，整包写回反而让落库值与内存状态天然一致（不会出现"组删了、归属还在"的中间态）。前端的增删改全是纯函数（`shared/interfacePages.ts`），后端只做键值存取。

**与蓝图的关系**：界面 = 蓝图的一层（`BlueprintLayer`）。**归属里的界面 key 不在这里校验**，原因是不想为"删层"再开一条跨存储的写路径：标签条渲染时只按**当前生效蓝图的层列表**过滤，蓝图里没有的层其归属自然不显示；反过来，归属指向已不存在的组则在解析时丢弃（否则界面会挂在一个看不见的组下）。两条规则合起来，删层与删组都不必反写这份 JSON。

### 3.18 `panelMarks.*`（源 / 相册面板的「添加标记」状态，D134）

源面板与相册面板右键「添加标记」（D134）的**面板标记状态**存取：自定义标记清单 + 目标对象 → 标记 token。只有两条：读一份、写一份整包 JSON。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `panelMarks.get` | 读某仓库的面板标记状态 | `{ repoId }` | `{ ok, data: string \| null }` | **已包装** | 线上 `data` 是**序列化字符串**（未存过或存的是空白串则 `null`）；解析容错 + 版本闸门在前端 `apps/desktop/src/app_ui/shared/panelMarks.ts`，后端不解释内容。落库键 `panelMarks.{repoId}`（`app_settings`）；`repoId` 为空 → `invalidArgument` |
| `panelMarks.set` | 整包覆盖某仓库的面板标记状态 | `{ repoId, marksJson }` | `{ ok, data: () }` | **已包装** | `marksJson` **空串 = 清空**（与 §3.17 的 `interfacePages.set` 同口径）；**不新增库表** |

**为什么又是"整包 JSON 字符串"**：这门状态是**面板本地的观感状态**（"我在相册面板里把哪个相册标成了漫画"），不是蓝图语义——它不进 `blueprints` 表、不过 Rust 蓝图校验、**也不写 `file_marks`**。`file_marks` 表达的是"**某个文件**带某个标记"（媒体预览 / 图书预览的对象是文件），而面板标记的对象可以是**相册 id**，也可以是**源目录 key**（`src:<id>` / `dir:<sourceId>/<relativePath>`）；混进 `file_marks` 会让"哪些文件带 manga"这类既有查询读到根本不是文件的 id。一次交互只改一个字段，整包写回让落库值与内存状态天然一致（不会出现"自定义标记删了、打标结果里还挂着它"的中间态）。

**桥接层不解析内容**：系统标记清单的权威定义在 `packages/config`（`BLUEPRINT_BUILTIN_MARKS`），自定义标记是用户在面板里起的名字（落库 token 形如 `custom:<名称>`）——桥接层若校验标记 id，就等于把"面板本地打标"与"蓝图标记清单"两份真相焊死，插件注册新标记时还要改 Rust。

**与蓝图标记的区别（同一只手、两种落点）**：蓝图里的 `mark` 节点是**声明式**的（"命中这个标记时按这套设定打开"）；这里存的是**面板里给对象打了哪些标记**。两者共用同一份**系统标记清单**，但**不共用存储**：蓝图节点由用户手动新增（不会因为打了标记就自动生成节点），自定义标记也不产生蓝图节点（它没有稳定 id 可引用）。

**两套存储只在 `dispatch` 时刻投影（D138，2026-11-02；D139 修订）**：面板标记要能参与蓝图求值，就必须在**上报目标**里投影成 `marks` 集合——相册面板行点击上报 `mediaType:"album"` + `effectiveMarksFor(marks, "albums", 相册 id)`（该相册已落库的标记：用户标记 + 自动同步标记），源面板行点击上报 `mediaType:"source"` + `marksOf(marks, "sources", 节点 key)`。**仍然不合并存储**：`panelMarks.get/set` 不写 `file_marks`、不写 `blueprints`；投影只发生在那一刻的上报目标里（`BlueprintTargetRef.marks`）。**D139（2026-11-05）**改的是**面板标记自身**的模型而不是投影方式：相册属性变化时自动同步的同名标记现在**落库**在 `panelMarks` 里（与手打标记同一张表，另记一位 `auto` 来源用于菜单配色、一位 `dismissed` 记"用户亲手取消过"），因此它可以被取消、取消后不再自动加回——旧口径「派生标记不落库、恒勾不可取消」已作废。两个字段的硬理由与"标记是对象的可选限制条件、不改变对象性质"的口径见 `docs/spec/panel-standard.md` 第 5.1 节的「标记的上报方」表。

### 3.19 `app.*`（应用身份与外部跳转，D140）

「全部设置 → 关于」页（D140）所需的两条**运行时事实 / 外部动作**命令。它不属于任何业务域，也**不参与仓库上下文**（没有 `repoId` 参数）。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `app.info` | 读构建期烙进二进制的应用身份 | `{}` | `{ ok, data: { version, pipeline, build_time, commit, license, repo_url } }` | **已包装** | 线上 `data` 字段为**蛇形**；`version` 取 `crate::version::app_version()`（D230：开发包是四段 `0.1.1.1-Alpha`，发布包是三段 `0.1.1-beta`；只认 `env!("CARGO_PKG_VERSION")` 会把开发版本显示成发布版本的三段）；`pipeline` 是 `dev` / `release`，取自构建期注入的 `HP_APP_PIPELINE`；`build_time` / `commit` 由 `build.rs` 经 `cargo:rustc-env` 注入（`HP_BUILD_TIME` 形如 `2026/11/05 23:10:42` 本地时间、`HP_BUILD_COMMIT` 为 git 短哈希），取不到时为空串——界面显示「未知」而不是报错；`license` 是 SPDX 标识 `GPL-3.0-or-later`；`repo_url` 为项目仓库地址，更新检查与「去 GitHub 点赞」共用 |
| `app.openUrl` | 用系统默认浏览器打开一个**GitHub** 链接 | `{ url }` | `{ ok, data: () }` | **已包装** | 只接受 `https://github.com/` 前缀，其余一律 `validation`；空串同样 `validation`；spawn 失败为 `io`。实现走 `hp_media::hidden_command`（GUI 子系统下裸 spawn 会闪控制台窗口，且 `check:hidden-console` 禁止白名单外的裸 `Command::new`） |

**为什么版本事实在 Rust 而不在前端常量**：`tauri build` 打的包用的是编译期烙进二进制的那份身份，前端 `package.json` 的版本与它没有强制同步关系；而这正是更新比较要用的那一个。发布管线的版本就是 `Cargo.toml` 的 `version`（`env!("CARGO_PKG_VERSION")`）；开发管线的四段版本 cargo 根本装不下（只认三段 semver，四段直接编译失败），所以由 `build.rs` 把 `HP_APP_VERSION` 转成 `cargo:rustc-env`，`crate::version::app_version()` 优先取它、缺省才回落到 `CARGO_PKG_VERSION`。同理，构建时间与提交哈希只有构建期才知道，前端 `define` 注入会随 `vite build` 与 `tauri build` 两次构建漂移（`beforeBuildCommand` 先跑 `vite build`，那时还拿不到最终的二进制身份）。

### 3.20 `update.*`（程序自更新，RFC 0012 / D152）

**决策 5：前端不得提供 URL 与哈希。** `csp: null` 意味着一次 XSS 就能调任意命令；若 `update.download` 接受前端传入的 `url + sha256`，攻击者传一份自洽的地址与哈希即可让应用「下载并安装任意 exe」，校验形同虚设。因此 **manifest 地址、主机白名单、`sha256` 的来源全部写死在 Rust**（`crates::updater::MANIFEST_URL` 等常量），下面四条命令的参数里**没有任何地址**。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `update.check` | 拉 `latest.json`、判定并缓存结果 | `{}` | `{ ok, data: UpdateStatus }` | **已包装** | 失败**不折叠成「已是最新」**：落 `error` 态并带错误码 `update_unavailable` / `update_invalid_manifest`。20 s 全局超时 |
| `update.status` | 读上一次检查的结果，**不发任何请求** | `{}` | `{ ok, data: UpdateStatus \| null }` | **已包装** | 「重新打开关于页不必再打一次网络」；`null` = 本次启动还没检查过 |
| `update.download` | 下载并校验 exe（全程发 `update.progress`） | `{}` | `{ ok, data: () }` | **已包装** | 目标版本由 Rust 从 manifest 自己决定。Range 续传、坏哈希**删 `.part` 且不产生可执行文件**、落地 `staging\\pending.exe + pending.json` |
| `update.apply` | 拉起 helper 完成 exe 原地替换 | `{}` | `{ ok, data: () }` | **已包装** | 命令返回后本进程退出；替换由 **staging 里的新 exe** 执行（`--apply-update` 分流在 `main()` 第一行、早于 Tauri） |
| `update.rollback` | 回滚到 `target.old` | `{}` | `{ ok, data: () }` | **已包装** | `migrations: true` 的版本**拒绝回滚**（数据库已升级，旧 exe 读不了，D139），回 `update_rollback_blocked` |

**`UpdateStatus` 载荷**（驼峰，D77）：`{ state, currentVersion, pipeline, latestVersion, publishedAt, notesUrl, migrations, localAssetsRev, remoteAssetsRev, error, detail }`。
`state` 取值与界面语义一一对应：

| `state` | 含义 |
| --- | --- |
| `latest` | 线上版本 ≤ 本机 ⇒ 已是最新 |
| `outdated` | 可以 **exe 原地更新** |
| `full-package-required` | 版本更高但 `assets_rev` 不等 ⇒ **只能整包**，只给 Release 页链接，**不下载 exe** |
| `error` | 拉取或解析失败（**不得**降级成 `latest`） |

#### 3.20.1 判定规则只有一条（决策 1）

```
manifest.assets_rev !== 本地 assets_rev  ⇒ 必须整包（不下载 exe）
否则                                  ⇒ exe 原地更新
```

不设第二个开关（例如手写的 `requires_full_package`）——两套真相必然漂移。**本地指纹不存在**（开发构建没跑过 `package-build`）⇒ 视为未知、跳过比对、界面标注「开发构建」，**不误报整包**。比对口径是**不等即提示**，不分新旧方向：本地比线上新（用户手工换过资产）同样提示整包。

**下载地址白名单**（决策 3）：只接受 `https` + 主机 `github.com` + 路径前缀 `/ytmmi/Hamster-Pouch/releases/download/`。允许 GitHub 的 302 跳转（真实资产落在 `objects.githubusercontent.com`），**跳转目标不校验**——哈希是钉死的，跳到别处也拿不到能过校验的字节。

#### 3.20.2 落地范围（诚实登记）

**已落地**：manifest 解析与逐项校验、URL 白名单、版本三段比较、`assets_rev` 内容指纹、`decide()` 单一判定、`update.check` / `update.status`、`update.download`（Range 续传 + 整文件 sha256 校验 + 25 MB 空间预检）、`update.apply`、`update.rollback`、`--apply-update` helper（等父进程 → 改名替换 → 看护 60 s → 失败自动回滚）、`update.progress` 事件。单测 `cargo test updater` **20/20**，其中 4 条是**本地假 HTTP 服务上的真实往返**（下载校验、坏哈希删文件、Range 续传、服务器不认 Range 时覆盖重写）。

**已落地（决策 9）**：单实例锁（`tauri-plugin-single-instance`，**第一个注册的 plugin**，第二实例聚焦首实例后退出）与退出钩子（`RunEvent::ExitRequested` / `Exit` → `shutdown::run`，按「MCP → 源监听/兜底调度 → 任务取消 → 仓库库 → 全局库」顺序收尾）。<br>**已落地（决策 4 / 2）**：`tools/assets-rev.mjs`（内容指纹唯一实现）与 `tools/package-build.mjs` 的写入方（**两条管线都写**，发布包另排除 `data/updates/`）；`tools/gen-manifest.mjs` 从构建产物生成 `latest.json`；`tools/check-manifest.mjs` 11 项静态门禁；release.yml 上传裸 exe 并在资产上传**之后**生成、提交清单。<br>**已落地（决策 11 / 12）**：前端 `shared/api/update.ts` 封装四条命令；关于页走状态机 `idle → checking → (latest | outdated | full-package-required | error)`、下载期 `downloading → ready → applying`；主按钮按状态切换（下载更新 / 重启并更新 / 去 GitHub 更新）；`migrations: true` 时回滚被拒；旧 GitHub Releases 路径（`checkForUpdate` 等）已不再被界面调用。<br>**已知缺口（如实登记）**：本机网络不通时 `update.check` 要等满 20 s 全局超时才落 `error`，界面在此期间显示「正在检查…」——这不是缺陷（不该把「还没查完」说成「查不到」），但值得知道。
**为什么「检查更新」曾有理由不经 Rust、现在这条理由已被推翻**：它是一次普通的 `fetch` 打 GitHub 公开 API（`GET /repos/{owner}/{repo}/releases`），**不改任何状态**、也不需要 Access Token；走 Rust 只是多一层无意义的 IPC，还得为此引入 HTTP 客户端依赖。**RFC 0012 推翻了这条理由**：自更新要**写盘、替换正在运行的 exe、校验哈希**，这些在纯前端根本做不到；而「前端不得提供 URL 与哈希」（决策 5）又把判定的权威强制收到 Rust。HTTP 客户端因此已经是必需依赖（`ureq` + `native-tls`，走 Windows Schannel，不引入 tokio）。版本比较与 Release 挑选是纯函数（`apps/desktop/src/app_ui/settings/aboutUpdate.ts`），前端直接跑。结论是**三态**而非布尔：`latest`（确认列表里有版本号且没有更高的）/ `outdated`（有更高的，按钮变「去 GitHub 更新」跳到该 Release 页）/ `unavailable`（列表为空或 tag 都不像 `x.y.z`——此时既不说"已是最新"也不说"有新版"）；请求失败（离线 / 限流 / 非 2xx）是第四种结果 `error`，**不折叠成 `latest`**。

**为什么「打开链接」必须有命令**：WebView2 里 `window.open` 默认被拦（未开 `dangerousUseHttpScheme`，也没有 shell 插件），"点击更新跳转 GitHub"在纯前端做不到。把 URL 边界收成一个前缀常量，既防注入（URL 会进 `cmd /C start`），也保证这条命令不会变成"打开任意本地文件"的通道。

**自动检查更新不给命令开第二个开关**：是否自动检查由设置项 `ui.autoCheckUpdate` 单一决定（缺省**开**）。触发时机是**打开「关于」页时检查一次**（每次挂载一次，不后台轮询、不在启动时发请求——用户没打开关于页就不该有网络行为）。该设置项属于 `about` 大类（`docs/spec/settings-standard.md` 第 3 节），是这一族里**唯一**的用户可写状态。<br>**但「检查状态」现在需要命令了**（本节上行原先写「不需要」）：D140 时状态只活在面板里，重启即丢；自更新落地后，「已下载待安装」必须在**重启后仍是待安装**（决策 13），于是有了 `update.status`——它读缓存，**不发任何请求**，与「自动检查」的触发口径不冲突。

### 3.21 `program.*`（程序实体与启动，D262 / 2026-12-08）

**为什么单开一个域**：`file.*` 是"文件索引"域（**每文件**），`program.*` 是"程序实体与启动"域（**每程序根**），两者生命周期不同——`reader.*` 当初单开也是这条理由（§3.3.2 的"两个域"判据）。**不塞进 `app.*`**：那一组明文写着"不属于任何业务域，也不参与仓库上下文"，而启动程序**必须**带 `repoId`（要定位源、要落统计）。

**建模前提**（`docs/spec/database-schema.md` §4.2.4）：程序根目录在 `files` 里有一条**代表行**（`media_type = 'program'`），程序专属字段在 `programs`（迁移 `0017`），运行明细在 `program_runs`。因此本域的 tag / 标记 / 相册成员**全部复用既有链路**（它们都按 `files.id` 关联）——这是"代表行 + 扩展表"建模的全部价值（规划 §4.2 方案 C）。

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `program.candidates` | 列出**尚未登记**的程序候选（读完即用，**不落库**） | `{ repoId, sourceId?, dirPrefix? }` | `{ ok, data: { candidates } }` | **已包装** | 探测**只读目录项、不读文件内容**。候选 = 有引擎指纹（`UnityPlayer.dll` / `*.xp3` / `nw.dll` …）或有非黑名单 exe（黑名单含 `UnityCrashHandler64.exe` / `notification_helper.exe` / `Config.exe` …，来自 `F:\YX` 实测语料）。已登记的程序根**整支跳过**。`nestedProgramHint` 是"这里还有个更像程序的子目录"的提示，**不自动下移**。**D262 阶段 3 起是异步长任务**：登记 `TaskKind::ProgramCandidates` → 后台线程（**独立仓库连接**，不占主仓库锁）走文件系统，进度 / 收尾走 `program.candidates.progress` / `.completed` / `.error`（**不复用 `scan.*`**：那条事件族的"总量"口径是文件数，而这里是目录数）。**可取消、不可暂停**（一次目录枚举是一口气做完的，没有暂停点）。**范围**：`sourceId` 给了就只探那一个源、`dirPrefix` 给了就只探那棵子树，两者都缺省才是"整个仓库"——前端**默认按当前上下文给范围**（见程序预览面板）。**命令等后台跑完并直接返回候选列表**（不是只返回 `taskId`）：候选是一次性的小数据，让前端多走一趟"收到 completed 事件 → 再发一条命令取结果"没有收益；`await` 挂在异步运行时上，**不阻塞 UI 线程** |
| `program.register` | 把某目录登记为程序（建 `files` 代表行 + `programs` 行，**幂等**） | `{ repoId, args: { sourceId, dirRelativePath, exeRelativePath?, name? } }` | `{ ok, data: { fileId, created } }` | **已包装** | 幂等：重复登记返回原 `fileId` 且 `created = false`；用户已填的版本 / 简介 / 显示名**不覆盖**（`register_program` 只补空缺）。`exeRelativePath` 必须是**相对程序根**、不含 `..`、且真的是文件。路径**已被索引为其它媒体类型**时拒绝（`conflict`）——不把用户的图片目录"偷走"。登记后自动补 `program` 标记 |
| `program.unregister` | 取消登记（**只删索引，不碰磁盘**） | `{ repoId, fileId, ignore? }` | `{ ok, data: { removed } }` | **已包装** | 删的是 `files` 代表行；`delete_files` 沿 `purge_repo::DERIVED_TABLES` 把 `programs` / `program_runs` 一起带走。`ignore = true` 时同步写入 `program_ignores`（迁移 0019），防止全自动扫描再次将其登记为程序 |
| `program.ignore` | 将某目录加入程序忽略清单（已登记则一并取消登记） | `{ repoId, sourceId, dirRelativePath }` | `{ ok, data: { ignored } }` | **已包装** | 写入 `program_ignores` 表，全自动扫描遇到该目录时按普通目录处理 |
| `program.unignore` | 从程序忽略清单移除目录 | `{ repoId, sourceId, dirRelativePath }` | `{ ok, data: { ignored } }` | **已包装** | 移除后下一次全自动扫描可重新识别该目录 |
| `program.ignoredList` | 列出已忽略的程序目录清单 | `{ repoId, sourceId? }` | `{ ok, data: { items } }` | **已包装** | 供程序预览「忽略清单」抽屉展示与恢复 |
| `program.promoteParent` | 将嵌套程序根上移一级（如 `A/B` → `A`） | `{ repoId, fileId }` | `{ ok, data: { fileId, created } }` | **已包装** | 把 `exeRelativePath` 加上子目录前缀并迁入上层目录代表行，同时删除原内层代表行 |
| `program.importExe` | 从资源管理器拖入 `.exe` 推断程序目录并登记 | `{ repoId, exePaths }` | `{ ok, data: { imported, skipped } }` | **已包装** | 推断程序根目录与相对主 exe；命中已挂载源直接登记，未命中时自动挂载程序根父目录为源；前端 `api/program.ts` |
| `program.list` | 程序预览的取数口（键集游标分页，键与 `file.query` 同一套） | `{ repoId, cursor?, limit? }` | `{ ok, data: { items, nextCursor } }` | **已包装** | **不复用 `file.query`**：那个入口的语义是"按媒体类型筛文件"，而"只查程序"还要额外的语义。`items` 带图标状态 / 版本 / 运行统计快照，列表页**零聚合**渲染。缺 `programs` 扩展行的按"未配置"降级。**只返回程序行**（`media_type = 'program'`）——这一档必须由 `query_files` 的**第六个旗标** `want_program`（SQL `?14`）筛出来：**D262 加了 `MediaType::Program` 却没跟着加旗标**，于是只筛 `program` 时那五个旗标全 0、命中 SQL 的"不筛"分支，**返回库里所有文件**（D265 真机实测：只登记 1 个程序却返回 500 条媒体行） |
| `program.get` | 程序档案（含扩展字段 + 统计 + 启动项候选） | `{ repoId, fileId }` | `{ ok, data: ProgramDetail }` | **已包装** | `ProgramDetail` 里 **`marks` 与 `tags` 是两个字段**（裁决 2：标记是固定清单、tag 是自由命名，两块、各自独立读写、互不写入对方的表）。`launches` 的主 exe 恒为第一项 |
| `program.update` | 改版本 / 简介 / 主 exe / 封面 / 显示名（**索引侧**） | `{ repoId, fileId, patch: { exeRelativePath?, version?, description?, displayName?, coverFileName?, clear?: string[] } }` | `{ ok, data: ProgramDetail }` | **已包装** | 三态在线上契约里都写得出来：**字段缺省 = 不动**、**`clear` 列出 = 清空**、**给值 = 写入**。手填版本会把 `versionSource` 钉成 `manual`（用户的判定权不被目录名打回）。改主 exe 时走与登记期同一道校验 |
| `program.icon` | 取（或生成）图标，返回缓存文件**绝对路径** | `{ repoId, fileId, refresh? }` | `{ ok, data: { path, status, source } }` | **已包装** | 三档回落：① 主 exe 的**嵌入图标**（`SHGetFileInfoW` + `GetDIBits` → WebP）② 目录里的 `icon.ico` / `icon.png` / `cover.png` ③ **前端画文字封面**（`path: null`）。`status = -1` 表示"试过、失败了"，**不重复尝试**除非 `refresh: true`。缓存按 `file_id` 寻址（`path_for_program_icon`），**不是**内容哈希 |
| `program.launch` | **启动**（§13.1 的三道安全边界都在这一条上） | `{ repoId, fileId, launchIndex? }` | `{ ok, data: { run, candidates, resolvedPath } }` | **已包装** | **发出即返回**（不阻塞等进程退出）：`run.runId` + `run.startedAt` 立刻可用，退出由 `program.exited` 回报。**三道边界**：① 只启动库里 `programs` 那一列的值（前端只传 `fileId` + `launchIndex`，**路径由后端从库取**）② `canonicalize` 后必须仍在程序根之下且目标是**文件** ③ `hp_media::hidden_command` + `Command::arg`（不拼 shell 串、不裸 `Command::new`）。未设主 exe 时**不是错误**：`run = null` + `candidates` 让面板就地展开候选。`spawn` 失败会**撤掉**那次运行（不是记 0 秒），否则用户看到"启动 1 次 / 0 秒"而进程根本没起来 |
| `program.runStats` | 统计明细（最近 N 次 + 聚合） | `{ repoId, fileId }` | `{ ok, data: ProgramRunStats }` | **已包装** | `estimatedRunSeconds` **单列**（裁决 6 的附带要求）：界面据此说清"≈3.5 小时里有 0.5 小时是估的"，而不是只给一个混在一起的累计值。`recentRuns` 的未结算行 `endedAt = null` / `seconds = null`（**不得**当成 0 秒） |
| `program.scopedScan` | **按需扫描一个程序目录的内部**（D264 / 「扫描媒体」「扫描文档」「扫描全量」） | `{ repoId, sourceId, args: { dirRelativePath, scope } }` | `{ ok, data: { taskId, indexed, changed, skipped, cancelled } }` | **已包装** | **异步长任务**：登记 `TaskKind::ProgramScan` → 后台线程（**独立仓库连接**，不占主仓库锁）扫**一棵子树**，进度 / 收尾走 `program.scan.progress` / `.completed` / `.error`（**不复用 `scan.*`**：那条族是整源扫描的，前端分不清这次扫的是整源还是一棵子树，而两者的**收尾动作**不同）。**可取消、不可暂停**（只扫一棵子树，没有"停在两个文件之间"的边界）。`scope` ∈ `media` / `document` / `all`（**不接受 `none`**——那不需要一次扫描，直接改那一列即可）。**顺带把范围写进 `programs.scan_scope`**：之后的整源扫描也按这个范围索引该程序目录的内部——否则"我明明选了扫描媒体，下次整源扫描却还是空的"会变成一个说不清的怪现象。**命令等后台跑完并返回本轮统计**（与 `program.candidates` 同一取舍）。两条与整源扫描**不同**的语义：**不删任何行**（缺失检测完全不适用——"没遍历到" ≠ "磁盘上没了"）与**不剪任何东西**（用户点名了这个目录） |
| `program.cover` | 取**封面**（原图）+ 目录内可用作封面的图片（D268 / 修 D-3） | `{ repoId, fileId }` | `{ ok, data: { path, candidates } }` | **已包装** | 与 `program.icon` **是两件事**：这条返回 `programs.cover_file_name` 指向的**原图绝对路径**，那条返回缓存里的 **WebP 图标**。档案面板此前把两者混用（三元表达式两个分支返回同一个 `iconPath`），于是"设了封面也看不出区别"——那是缺陷 D-3 的形态。`path = null` = 没设封面（回落到图标 → 文字封面）。**封面文件必须还在**：库里的裸文件名是事实，但用户可能已把图删了，不在就当作没设（不返回一个必然 404 的 URL）。`candidates` 只读程序根**这一层**、只认常见图片后缀 |
| `program.setCover` | 「设为封面」（D268 / 修 D-3） | `{ repoId, fileId, fileName }` | `{ ok, data: ProgramDetail }` | **已包装** | **只改索引**（`programs.cover_file_name`）——**不复制、不改名任何磁盘文件**：封面是"指定哪张图"，不是"生成一张图"。**前端只传裸文件名、不传路径**（与 `program.launch` 同一条纪律），后端校验三道：① 必须是裸文件名（不含分隔符、不是绝对路径、不是 `..`）② 必须真的在程序根**这一层** ③ 后缀必须是图片。传**空串 = 清除封面**（走 `Some(None)` 清空那一列，而不是写一个空名字）。若原封面是自定义封面，将其移入 `thumbnails/cleanable-covers/` 并写入 `.cleanable.json` 标记 |
| `program.setCustomCover` | 设置自定义封面（文件选择 / 拖入图片） | `{ repoId, fileId, sourcePath }` | `{ ok, data: ProgramDetail }` | **已包装** | 拷贝图片到 `data/user/covers/`（按魔数定扩展名），将 `programs.cover_file_name` 置为 `user:<裸文件名>`；被替换的原自定义封面移入 `thumbnails/cleanable-covers/` 并写入 `.cleanable.json` 标记，作为可清理缓存 |
| `program.exeCandidates` | 主 exe 的候选（**读文件系统、不落库**；D268 / 修 D-1） | `{ repoId, fileId }` | `{ ok, data: { candidates } }` | **已包装** | 与 `program.candidates` 的 `exeCandidates` **同一套判据**（`hp_core::program_probe` 的黑名单与"像启动器"），但作用对象是**已登记**的程序根——那正是"补设主 exe"最需要它的时刻（旧版只有未登记的目录拿得到候选，而 `launch.rs` 的 `needs_setup(Vec::new())` 恒空 ⇒ 面板"就地展开候选"是**死代码**，即 D-1）。**只 `read_dir` 程序根这一层**、不递归。**当前主 exe 恒排第一**（哪怕它已不从磁盘上找到：用户才知道"设过但没了"） |

**归在 `source.*` 域的一条（D272 / 规划 §15.12 裁决 1 的连带项）**：

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `source.programRoots` | 全仓库**已登记的程序根**（**纯读、不落库**、跨源聚合） | `{ repoId }` | `{ ok, data: { roots: [{ sourceId, relativePath, fileId }] } }` | **已包装** | **角标三态的唯一判据源**：源树与媒体预览目录视图**共用这一条**，不各自再判（§15.11 第 3 条）。**为什么归 `source.*` 而不是 `program.*`**：消费方是「源」面板与媒体预览的目录视图——两者都在回答关于"目录"的问题，而 `program.*` 是程序实体自己的域（登记 / 启动 / 统计）。**为什么不给 `SourceTreeNode` 加 `is_program_root`**：媒体预览的目录视图拿不到 `source.tree` 的节点（它只有 `dirPath` + 前缀），判据只长在树上就会逼出第二份"这是不是根"，两处真值必然漂移。数据源是 `program_root_entries`（`media_type = 'program'` 且 `missing_status = 0`），一次把所有已登记的源取一遍——量级 = 已登记程序数（`F:\YX` 实测 90+），一次取全没有成本问题。**空数组是合法结果**（一个程序都没登记），不是错误。**离线源也照列**：角标说的是"这个目录**被登记**为程序了"（一条索引事实），与"源此刻挂没挂上"是两件事 |

**六条磁盘类命令对程序行的拒绝**（规划 §13.1 ①）：`file.trash` / `file.rename` / `fsops.copy` / `fsops.move` / `file.reanalyze` / `file.backfill` 全部在**最前面**判 `media_type != 'program'`，命中即返回 `validation`（文案"这是程序目录（不是文件），请用系统资源管理器操作"）。**不能靠"面板不给按钮"保证**——MCP 与插件通道都能直调命令。判据只有一处（`MediaType::is_program` + `commands::program::reject_program_rows`），六条命令各调一次。

**运行统计的口径**（裁决 6，规划 §5.3）：

| 情形 | 口径 |
| --- | --- |
| 正常启动后进程退出 | `ended_at` = 退出时刻，`seconds` = 差值（后台线程 `child.wait()` 返回后落库） |
| 应用退出时子进程仍在跑 | 结算到**应用退出那一刻**（`shutdown::run` 的 ③.5 步，用独立连接） |
| **应用被强杀 / 崩溃** | 下次 `repo.open` 时发现未结算行 → 按该程序"已记录到的最长已结算会话"估一个值，置 `estimated = 1`。一条已结算会话都没有时回落为 0 |
| 程序自身秒退 | 仍记一次启动、时长 ~0（用户需要看到"启动了但立刻退出"这个事实） |

> **为什么不结算到"下次启动时刻"**：那会让"关机后隔三天再打开"变成一条 72 小时的会话，把统计彻底污染。"最长已记录会话"至少落在这个程序自己的量级上，且**恒不超过**实测上界——这个上界是刻意的。

## 4. 事件目录
| 事件 | 载荷 |
| --- | --- |
| `scan.progress` | `{ taskId, sourceId, processed, total, phase, pausable }`（**2026-09 追加 `pausable`**：整源扫描为 `true`；**单文件 `file.reanalyze` 复用同一条事件**但为 `false`（没有暂停点）→ 浮窗据此不渲染暂停按钮。单文件分析的进度帧是 `total = 0` = 总数未知 → 不定进度条） |
| `scan.completed` | `{ taskId, sourceId, indexed, changed, missing, removed, skipped, cancelled, rootMissing }`（**2026-11-17 补全（D233）**：本节此前只列了前四项，实现里 `skipped` / `cancelled` 早就发出去了。`removed` 是**新增**：本轮清理掉的行数——上一轮扫描已把某行标成缺失、这一轮它仍然不在磁盘上 → 真删（详见 D233 与缺陷 0049）。浮窗文案随之显示「索引 n / 变更 n / 缺失 n / 清理 n」）。**`rootMissing` 是 D258 新增**：源根目录**被删除**（父目录还在）时为 `true`——本轮没遍历任何文件，只把该源的索引行全部置为缺失，界面据此提示「重新定位源路径」。源**离线**（父目录也不在）不走这条路：那是 `scan.error`（「源离线」） |
| `scan.error` | `{ taskId, sourceId, error }` |
| `source.unmount.progress` | `{ taskId, sourceId, phase, processed, total }`（**2026-09 补入**：正文 §3.2 与代码早就有它，本节此前**漏列**；`phase` ∈ `counting`/`syncRules`/`children`/`derived`/`files`/`source`，`total == 0` 表示该阶段总数未知（界面按不定进度显示）。发射点 `apps/desktop/src-tauri/src/commands/source.rs:347`，DTO `source.rs:90`；前端监听 `apps/desktop/src/app_ui/core/taskStore.ts`） |
| `source.unmount.completed` | `{ taskId, sourceId, cancelled, members, files, tags, ratings, colors, syncAlbums, childSources }`（**2026-09 补入**，同上：本节此前漏列。`cancelled` 为真时整个事务回滚、什么都没删；发射点 `apps/desktop/src-tauri/src/commands/source.rs:284`，DTO `source.rs:101`） |
| `source.unmount.error` | `{ taskId, sourceId, error }`（**完全卸载的终止失败事件**；发射点 `apps/desktop/src-tauri/src/commands/source.rs:291`（清理失败）与 `:307`（工作线程 panic 终止，`error` 固定为「卸载线程异常终止」），DTO `source.rs:111`；前端监听 `apps/desktop/src/app_ui/core/taskStore.ts:179`） |
| `file.changed` | `{ repoId, fileId, change: modified|renamed|moved }`（**2026-11-10 已接线**（缺陷 0045）：`apps/desktop/src-tauri/src/source_watch.rs` 为每个**已挂载**源起一个 `hp_scanner::SourceWatcher` 线程，静默 900 ms 后把攒下的路径对库核一次再发；`change` 当前**只发 `modified`**（`renamed`/`moved` 没有可靠判定源：`notify` 的 rename 事件既可能是改名也可能是移动，且契约未定义"新旧路径如何配对"）。**语义边界**：只对**索引里已有**的文件发（新增文件走独立的 `file.created`，见下一行）；`file.changed` 本身**不触发重扫**。 |
| `file.created` | `{ repoId, sourceId, relativePath }`（**2026-11-11 新增**（第 37 轮裁决 4）：磁盘上有、索引里没有 → 监听报出这条，并在这一批静默后请求**一次自动增量扫描**把文件真正接进索引。**没有 `fileId`**：此刻索引行还不存在；也不并进 `file.changed.change`（那个枚举描述已索引文件的变化）。auto-scan 三条限流：`CREATE_QUIET` 1.5 s、`SCAN_MIN_INTERVAL` 30 s、`MAX_DEFER` 30 s；走与「扫描」按钮同一道闸门（手动任务在跑时**不插队、不排队**，等下一个窗口）。发射点 `apps/desktop/src-tauri/src/source_watch.rs`，汇总口径见 `docs/issues/0045` 的 2026-11-11 追记 |
| `update.progress` | `{ received, total, phase }`（**RFC 0012 决策 10**：`phase` ∈ `downloading` / `verifying`；**≤ 4 次/秒**节流，收尾帧一律放行否则进度条会停在最后一个节流点。`total` 取 manifest 的 `size`，拿不到时为 0 = 未知） |
| `file.backfill.progress` | `{ taskId, processed, total }`（**2026-11-11 新增**（0043 阶段 2）：`total` 是本轮开始时待回填的行数、**整轮不变**；`processed` 含失败行。250 ms 节流 + 首帧与收尾帧一律放行。`total === 0` 时后端**一帧都不发**——没有待补的行就不该闪浮窗。发射点 `apps/desktop/src-tauri/src/commands/file.rs`，前端监听 `core/taskStore.ts`） |
| `file.backfill.completed` | `{ taskId, filled, failed, cancelled, error }`（**2026-11-11 新增**：`filled` 是**真的写进库**的行数（扫描抢先写入的不计），`failed` 是读头失败的行数——这些行保持 `NULL`，下次开仓再试；`error` 只在整轮中止（库打不开 / 线程 panic）时非空，**「失败若干行」不算错误**；**2026-11-15 追记（D223）**：父目录在、文件不在的行不再计入 `failed`，而是记 `missing_status = 1` 并退出待回填队列——否则每开一次仓库都要重试一批永远读不到的行） |
| `data.check` | `{ repoId, formatVersion, formatNormalized, mtimes, palettes, subtypeMarks, subtypeCleared, thumbStatus, missingMarked, removed, sourcesSkipped, error }`（**2026-12-04 新增（D256）**：`repo.open` 之后的启动期数据检查结果。**只在真的改写过东西（或检查失败）时发**——一行没改就一条都不发，否则每次开仓都弹一句「什么都没做」。`formatNormalized` 为假 = 格式版本戳已是最新、整段跳过；`sourcesSkipped` 是被跳过的**离线源**数（移动硬盘没插 / 网络盘没连），它们一行都没被动过。发射点 `apps/desktop/src-tauri/src/commands/repo.rs` 的 `report_startup_check`；前端监听 `core/taskStore.ts`，只出状态栏一行文案、**不弹浮窗**——它不是用户发起的任务） |
| `program.launched` | `{ fileId, runId }`（**2026-12-08 新增（D262）**：`program.launch` 成功 `spawn` 之后发出。面板据此**立刻**把该程序标成"运行中"，不必等统计回读。载荷里**没有路径**——前端永远不需要它，也不需要知道） |
| `program.exited` | `{ fileId, runId, seconds, estimated, code }`（**2026-12-08 新增（D262）**：后台线程 `child.wait()` 返回、结算落库之后发出，面板据此撤掉"运行中"标记。`seconds` 是本次会话秒数；`estimated` 为真时界面加 `≈` 前缀（结算已被抢先、或库打不开时如实报 `seconds = 0` + `estimated = true`——**宁可少记时长，也不要让"运行中"永远不撤**）。`code` 是进程退出码，拿不到为 `null`。**两条 `program.*` 事件都经 `emit_hp` / `emit_hp_checked`**，`check:event-names` 断言点分 → 冒号分） |
| `program.candidates.progress` | `{ taskId, dirPrefix, processed, total, current }`（**2026-12-09 新增（D262 阶段 3）**：候选探测的进度。`processed` = 已枚举的目录数；`total` = 目录总数**未知**（走之前不知道）⇒ `0`，界面按不定进度显示。`current` = 当前枚举到的目录（相对源根），让用户看得见"扫到哪儿了"。**不复用 `scan.progress`**：那条事件族的"总量"口径是文件数，而这里是目录数，混用会让进度条显示"索引 n 个文件"而用户以为在数程序。80 ms 节流（与整源扫描同款）。发射点 `apps/desktop/src-tauri/src/commands/program/scan.rs`；前端监听 `core/taskStore.ts`（浮窗）与程序预览面板（抽屉里的就地进度）） |
| `program.candidates.completed` | `{ taskId, dirPrefix, found, cancelled }`（**2026-12-09 新增（D262 阶段 3）**：候选探测结束。`found` = 找到的候选数（**不落库**——落库由用户点「登记选中」）；`cancelled` = 被用户取消（取消不是错误；**被取消的一轮结果为空**——候选是"读完即用"的建议，半截的列表会让用户以为"扫过了就没有了"）。**与 `program.candidates.error` 恰好发一条**——漏发则界面永远停在"正在探测"） |
| `program.candidates.error` | `{ taskId, dirPrefix, error }`（**2026-12-09 新增（D262 阶段 3）**：候选探测失败（库打不开 / 线程 panic / 非法目录前缀）。与 `completed` 互斥，**恰好一条**） |
| `program.scan.progress` | `{ taskId, sourceId, dirRelativePath, processed, total, phase, current }`（**2026-12-10 新增（D264）**：程序目录**按需扫描**的进度。`total` = **这一棵子树**的文件总数（遍历阶段为 `0` = 未知，索引阶段才是总数）；`phase` ∈ `walking` / `indexing`；`current` = 正在处理的条目（相对路径）。**不复用 `scan.progress`**：那条事件族的"总量"口径是**整源**的文件数，混用会让浮窗显示"索引 n 个文件"而用户以为在数整个源。80 ms 节流（与整源扫描同款）。发射点 `apps/desktop/src-tauri/src/commands/program/scoped_scan.rs`；前端监听 `core/taskStore.ts`（浮窗与取消按钮同源扫描同款）） |
| `program.scan.completed` | `{ taskId, sourceId, dirRelativePath, scope, indexed, changed, skipped, cancelled }`（**2026-12-10 新增（D264）**：按需扫描结束。`scope` = 本次写入的内容范围（`media` / `document` / `all`）；`indexed` / `changed` / `skipped` 是本轮统计（**没有** `missing` / `removed`——按需扫描**完全不做缺失检测、不删任何行**，见 `hp-scanner/src/scan_subtree.rs`）。`cancelled` = 被用户取消（取消不是错误）。**与 `program.scan.error` 恰好发一条**——漏发则界面永远停在"正在扫描"） |
| `program.scan.error` | `{ taskId, sourceId, dirRelativePath, error }`（**2026-12-10 新增（D264）**：按需扫描失败（库打不开 / 线程 panic / 目录不在磁盘上 / 非法范围）。与 `completed` 互斥，**恰好一条**。`error` 是**诊断串**，前端按 i18n 键渲染（D27）） |
| `program.drop.resolved` | `{ requestId, paths }`（外部文件拖入 WebView2 后经 `AdditionalObjects` 解析出的本地绝对路径列表，用于 `.exe` 拖入导入） |

### 3.22 `assistant.*`（AI 助手对话、供应商与回退）

| 命令 | 用途 | 请求 | 响应 | 迁移状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `assistant.providerList` | 列出已配置的 AI 供应商（仅返回脱敏密钥提示） | `{}` | `{ ok, data: AssistantProviderItem[] }` | **已包装** | 密钥以 DPAPI 加密存于 `ai_provider_secrets` |
| `assistant.providerSave` | 新增或更新 AI 供应商配置（兼容 OpenAI / Anthropic） | `{ id?, name, protocol, baseUrl, model, summaryModel?, apiKey?, isDefault }` | `{ ok, data: string }` | **已包装** | 仅允许 `openai` / `anthropic` |
| `assistant.providerRemove` | 删除 AI 供应商配置 | `{ providerId }` | `{ ok, data: null }` | **已包装** | — |
| `assistant.providerTest` | 测试供应商连接与响应延迟 | `{ providerId?, protocol?, baseUrl?, apiKey?, model? }` | `{ ok, data: AssistantTestResult }` | **已包装** | 支持保存前草稿直测 |
| `assistant.providerModels` | 从供应商 `/v1/models` 拉取可用模型列表 | `{ providerId?, protocol, baseUrl, apiKey? }` | `{ ok, data: string[] }` | **已包装** | 兼容 OpenAI 与 Anthropic |
| `assistant.sessionList` | 列出当前仓库的 AI 助手会话 | `{}` | `{ ok, data: AssistantSessionItem[] }` | **已包装** | 按当前 `repo_id` 隔离 |
| `assistant.sessionCreate` | 新建 AI 助手会话 | `{ title?, providerId? }` | `{ ok, data: AssistantSessionItem }` | **已包装** | — |
| `assistant.sessionDelete` | 删除 AI 助手会话 | `{ sessionId }` | `{ ok, data: null }` | **已包装** | 级联删除消息与检查点 |
| `assistant.messageList` | 读取会话消息 IR、状态锚点与检查点列表 | `{ sessionId }` | `{ ok, data: AssistantSessionDetail }` | **已包装** | 含 Turn 0 与最新 10 回合检查点 |
| `assistant.send` | 发送用户消息并启动流式 AI 回合 | `{ sessionId, message, providerId? }` | `{ ok, data: number }` | **已包装** | 后台流式推送 `assistant.delta` 等事件 |
| `assistant.cancel` | 取消当前正在进行的流式回合 | `{ sessionId }` | `{ ok, data: null }` | **已包装** | — |
| `assistant.approve` | 响应沙箱写操作/高危操作审批请求 | `{ approvalId, decision }` | `{ ok, data: null }` | **已包装** | `approve_once` / `approve_session_safe` / `reject` |
| `assistant.rollback` | 回退到 Turn 0 初始仓库状态或指定回合检查点 | `{ sessionId, checkpointId }` | `{ ok, data: string[] }` | **已包装** | 恢复仓库库、布局与蓝图并广播变更 |
| `file.missing` | `{ repoId, fileId }`（**2026-11-10 已接线**：磁盘上文件消失且索引里 `missing_status = 0` 时发，并发完即把 `missing_status` 置 1；已标记过的不重复发） |
| `file.restored` | `{ repoId, fileId }`（**2026-11-10 已接线**：索引里 `missing_status != 0`、磁盘上文件又出现时发，并把标记清回 0） |
| `album.sync.progress` | `{ taskId, albumId, added, removed, pinned }` |
| `album.sync.conflict` | `{ taskId, albumId, fileId, reason }`（**逐文件冲突**，2026-09 按缺陷 0004 归位：**一个冲突成员一条事件**，`fileId` 是**真实**成员 ID、不再有空串；`reason` 是稳定原因码——当前只有 `pinned_kept`（成员已被用户固定，`mirror` 本应移除却保留）。语义依据 RFC 0002「`mirror` 可能移除用户以为还存在的成员，需要 UI 明确提示」；同步**本身成功**，只是某些成员没被移除。发射点 `apps/desktop/src-tauri/src/commands/album.rs:331`-`341`，逐文件明细由 `crates/hp-album/src/sync.rs:104`-`107` 产出（`SyncConflict`）；前端监听 `panels/TaskPanel.tsx`、`test_ui/panels/AlbumPanel.tsx`） |
| `album.sync.failed` | `{ taskId, albumId, error }`（**整体失败**，2026-09 按缺陷 0004 **新增**：相册不存在 / 无同步规则 / 固定型相册 / 库错误等，与"单文件冲突"分开，避免两种语义挤在同一个事件名里。发射点 `apps/desktop/src-tauri/src/commands/album.rs:346`-`353`（DTO `AlbumSyncFailedEvent`）；前端监听 `panels/TaskPanel.tsx`（i18n 键 `task.albumSyncFailed`）） |
| ~~`task.progress`~~ | ~~`{ taskId, percent, message }`~~ **2026-09 裁决：从契约撤下**。理由：**语义与既有事件重叠**——分阶段进度已由 `scan.progress` / `source.unmount.progress` 承担，再设一条通用 `task.progress` 需要每个长任务同时维护两套进度口径；`task.status` 命令也已提供按 `taskId` 的查询。**不实现空事件**（"为了对齐数字补发射点"是本契约明确拒绝的做法） |
| ~~`task.cancelled`~~ | ~~`{ taskId }`~~ **2026-09 裁决：从契约撤下**。理由：取消已并入既有终止事件的 `cancelled` 字段（`scan.completed.cancelled` / `source.unmount.completed.cancelled`，见 §5），单独一条事件会与"取消不是错误"的口径重复；`docs/architecture/command-event-drift.md:263` 当时就据此把它记为"仅文档" |
| `plugin.loaded` | `{ pluginId, repoId }`（**2026-09 补发射点**：`plugin.load` 成功后广播（`apps/desktop/src-tauri/src/commands/plugin_lifecycle.rs:190`（调用点），发射点 `emit_plugin_loaded` `:75`）；失败是命令级错误，**不**伴随本事件。语义是**生命周期骨架**的"加载完成"（校验通过 + `LoadOutcome` 产出），**不代表**常驻进程已拉起——那属 `external-process` 监督（仍未实现）。前端监听 `apps/desktop/src/app_ui/panels/PluginPanel.tsx`：任何窗口加载完插件后刷新列表与启用状态） |
| `plugin.error` | `{ panelId, pluginId, repoId, code, error }`（**面板通道失败事件**，2026-09 落地、**D197 补齐载荷与接线**：超时 / 输出超限 / 协议错 / 入口缺失 / **归属解析失败**（插件未启用或未获能力 → `permission`、面板无归属插件 → `not_found`）时广播，语义是「**该面板**渲染错误态，其它面板不受影响」（`docs/spec/control-standard.md` 第 2 节）。`panelId` 是**归位键**——一个插件可以声明多个面板，只凭 `pluginId` 定位不到该给谁降级；`code` 是 D76 闭集错误码，界面据此取 i18n 文案（D27）；`error` 仍是**诊断串**，前端不得直显。发射点 `apps/desktop/src-tauri/src/commands/plugin_control_channel.rs:31`（`emit_plugin_error`），**唯一调用点**是同一文件的 `run_panel_call`（`:99`）——`plugin.panelSchema` / `plugin.panelData` / `plugin.controlEvent` 三条命令都经它，因此不存在「某条路径忘了广播」；监听 `apps/desktop/src/app_ui/panels/PluginPanelHost.tsx:145`（按 `panelId` 过滤后置错误态，`useEffect` 清理时 unlisten）） |
| `plugin.changed` | `{ repoId }`（**RFC 0010 阶段 4 新增，2026-09 入册**：**插件启用/禁用**后广播，前端据此**重建三张注册表**的插件部分，蓝图里由该插件注册的面板与节点类型随之「未接通」或自动恢复。注册项**不落库**，故事件只带"哪个仓库的启用状态变了"；发射点 `apps/desktop/src-tauri/src/commands/plugin_lifecycle.rs:57`，调用点 `:108`（enable）与 `:130`（disable），已带 `rename_all = "camelCase"`，符合 D77；监听 `apps/desktop/src/app_ui/core/AppUiApp.tsx:171`）<br>⚠️ **"安装后"不广播**（2026-09 对账更正）：`plugin_install_local`（`commands/plugin.rs:131`）与 `plugin_install_bundled`（`:271`）都**没有** `emit_plugin_changed` 调用点。功能上无缺口——刚安装的插件尚未按仓库启用，其注册项本就缺席；但**契约原文曾写"启用/禁用/安装后"，与实现不符，已改**。若日后要求"安装后立即刷新插件列表"，需在安装路径补发射点 |
| `blueprint.changed` | `{ repoId, blueprintId }` |
| `setting.changed` | `{ key }`（RFC 0010 决策 7：「全部设置」界面自身刷新用；**不参与**蓝图/布局对账） |
| `ai.tagging.completed` | `{ taskId, fileId, tags, confidence, sourceModel, generatedAt }`（**保留在契约，但 2026-09 裁决：暂不补发射点**。理由：`ai.tagging.run`（`apps/desktop/src-tauri/src/commands/ai.rs:168`）当前用的是 `PlaceholderProvider`（`:54`），其 `tag_image` **返回空候选**（`:64`-`65`）——现在发射这条事件等于**报一个什么都没标成的"完成"**，并给 `confidence` / `sourceModel` 填无意义的值。**待接入真实推理提供方（外部进程插件）后再补**。） |
| ~~`media.ready`~~ | ~~`{ sessionId, durationMs, videoInfo }`~~ **2026-09 裁决：从契约撤下（休眠）**。理由：与 `media.ended` / `media.crashed` 同批——`media.*` 命令、`embed_window.rs` 与 `hp-media` 播放器路径随缺陷 0001 改用 DOM `<video>` 而**退役休眠**（`docs/issues/0010`），主界面 0 处调用。**保留在契约里会让人以为视频播放事件可用**；真要复活播放器时按新方案重新入册。休眠代码的整体处置见 `docs/architecture/implementation-status.md` §2.7 #13 |
| ~~`media.ended`~~ | ~~`{ sessionId }`~~ **2026-09 裁决：从契约撤下（休眠）**，同上 |
| ~~`media.crashed`~~ | ~~`{ sessionId? }`~~ **2026-09 裁决：从契约撤下（休眠）**，同上 |
| `color.extracted` | `{ taskId, fileId, palette }` |

> **目录完整性订正（2026-09）**：本表此前**漏列两条已实现事件**——`source.unmount.progress` 与 `source.unmount.completed`（正文 §3.2 有、代码也发射，只有本表没列）。已补入，并另补 `media.surface.click`（Rust 发射、属休眠路径）。因此**本表条目数由 22 变为 24**（+2 已实现）+ 1 条休眠事件（`media.surface.click`，**已于 2026-11-11 随 D163 删除，本表回到 24 条**）；`docs/architecture/implementation-status.md` §2.7 #13 的基数随之订正。
>
> **10 条缺口的逐条裁决（2026-09，用户拍板）**：**撤下 5 条**——`task.progress` / `task.cancelled`（与既有进度/取消口径重叠）、`media.ready` / `media.ended` / `media.crashed`（随 `media.*` 退役休眠）；**补 1 条发射点**——`plugin.loaded`（`plugin.load` 已存在）；**暂不补 1 条**——`ai.tagging.completed`（占位提供方返回空候选，现在发射等于报假事件，待真实推理提供方）；**保留 3 条并标注"待 watcher 接线"**——`file.changed` / `file.missing` / `file.restored`（`SourceWatcher` 无生产调用方）。
> **2026-11-10 追记**：上面这 3 条**已经接线**（缺陷 0045，发射点 `apps/desktop/src-tauri/src/source_watch.rs`），缺口清单只剩 `ai.tagging.completed` 一条；同时新登记三条**本轮刻意不做**的边界（新增文件语义、监听不触发重扫、前端暂不消费），见 `docs/issues/0045`。
> **2026-11-11 追记（0043 阶段 2）**：`file.backfill.progress` / `file.backfill.completed` 两条新增，事件表条目数 25 → **27**。它们**不是**被撤下的 `task.progress` 换皮：`task.progress` 是"任何长任务都发一条通用百分比"，而这两条只服务一个任务、带这个任务特有的 `filled`/`failed` 口径（读头失败的行保持 `NULL` 是常态而非错误）。
>
> **2026-11-11 追记（第 37 轮裁决 4）**：上面那条边界**「新增文件不发」已被推翻**——新增改为**独立事件 `file.created`**（载荷是 `repoId`/`sourceId`/`relativePath`，因为此时没有 `fileId`），并在静默后**自动排队一次增量扫描**（限流见该行）。因此本表条目数 24 → **25**，「前端暂不消费」仍成立。原「不触发重扫」的理由（自激）没有消失，只是被限流收敛为「**只在有新增时、最多每 30 s 一次**」——普通修改/删除**仍然不触发**扫描。
>
> **撤下的条目一律划掉而不删行**，以便追溯"曾经声明过、为何撤下"。

> 按 D77，事件载荷的字段名在本契约中**一律 camelCase**；**2026-09 已全部落地**——所有事件 DTO 均带 `#[serde(rename_all = "camelCase")]`，前端 `shared/types/events.ts` 与全部监听点同为驼峰，由 `pnpm check:commands` 双向守护（缺陷 0009 已修复；逐条差异见对账报告，本文不展开清单）。

## 5. 长任务与取消

- 所有长任务（扫描、同步、AI 打标、备份）必须发出进度事件并支持取消。
- 扫描/索引任务支持暂停与恢复（路线图 M2）。
- 取消语义：已提交事务保持原子性，未执行部分停止；部分完成结果通过事件上报。

## 6. 权限与错误边界

- 参数校验失败返回 `validation`，不进入核心 crate。
- 插件越权调用返回 `permission` 或 `plugin`，并记录事件。
- 核心域权限不足返回 `permission`；资源不存在返回 `not_found`。
- 真实文件系统错误返回 `io`；状态竞争返回 `conflict`。

## 7. 实现期开放点（非架构决策）

- 分页参数与游标具体格式（`cursor` 类型）。
- `filter` 查询的具体 DSL。
- 进度事件推送频率与批量策略。
- `plugin.{pluginId}.{action}` 命令请求体的细化字段。

## 2026-12 新增命令族（已包装）

- `blueprint.ensureSeeded`：确保并规范「默认」seeded 蓝图（只读保护，供系统播种与升级）。
- `file.markFolder`：为源内任意目录打标或取消标记，`enabled = true` 时自动确保 `media_type = 'folder'` 索引行存在，并同步 `file_mark_dismissed`。
- `tag.fileWithParents`：返回文件的全部标签（人工 + 自动）及层级父标签名。
- `work.readingStatsBatch`：批量返回一组作品的阅读统计摘要（供预览面板展示进度条，避免 N+1 IPC）。
- `rating.batch`：批量返回一组文件的评分（仅含已评分项，供媒体预览最低评分筛选）。
- `manga.setCover`：为漫画设置自定义本地图片封面（复用 `file_covers` 表）。
- `manga.clearCover`：清除漫画自定义封面并删除落盘图片文件。
- `manga.setCoverFromPage`：将漫画指定页导出并设置为自定义封面（复用 `file_covers` 表）。
- `work.related`：基于共享标签推荐同作者 / 同系列相关作品（按 `kind` 过滤漫画或图书）。
- `work.reveal`：在系统资源管理器中定位作品文件或目录（Windows 经 `hidden_command("explorer")`）。
- **MCP 实时 UI 控制事件**：`panel.focus`（`{ panelId, floating?, layerKey? }`）、`viewer.open`（`{ repoId?, fileId, panelId? }`）、`bookreader.open`（`{ repoId?, fileId, pageIndex?, cursor? }`）、`mangareader.open`（`{ repoId?, fileId, chapterKey?, pageIndex? }`）、`music.play`（`{ repoId?, fileId }`）、`music.control`（`{ action, timeSec? }`），以及 `layout.changed` 来源补充 `mcp`、`repo.changed` 支持 `repoId: ""` 表示仓库关闭。
- `tag.addParentChild`：为对象添加「父：子1 子2」父子标签并建立层级关系。
- `manga.list` / `manga.meta` / `manga.pages` / `manga.pageImage` / `manga.cover`：漫画列表（含 A2 祖先折叠）、元信息与章节探测、自然排序页列表、单页提取缓存与封面提取。
- `work.profile` / `work.updateProfile` / `work.recordReading` / `work.readingSessions`：作品档案读取与编辑、阅读会话与进度统计。
