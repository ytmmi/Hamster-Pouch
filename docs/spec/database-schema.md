# 数据库 Schema 规格

状态：正式草案。本文是数据库实现的规格草案，字段可按实现细化，但不得反向修改 `docs/architecture/decision-checklist.md` 与 `docs/rfc/*.md` 中已确认的决策。

## 1. 边界回顾

- 应用有一个全局配置库（应用级），每个仓库一个独立 SQLite 文件（仓库级），另有一个应用级共享的 tag 词库独立 SQLite 文件（RFC 0006）。
- 全局库知道"有哪些仓库"；仓库库知道"这个仓库如何解释文件"；词库是"字典"——多语言参考词表（主中文、辅日/英），与仓库 tag 解耦，不参与仓库隔离。
- UI 不得直连任何 SQLite；所有读写经过 `hp-repo` / `hp-global` / `hp-dict`（D188 起无中间门面）通过 Tauri 命令桥接。
- 跨仓库默认禁止 JOIN/搜索；如未来需要，必须通过显式只读聚合服务。

## 2. 通用约定

- 表/列命名使用 `snake_case`；主键统一 `id`，外键命名 `{table}_id`。
- 所有时间戳使用 ISO 8601 文本（UTC），列名以 `_at` 结尾。
- 启用 `PRAGMA foreign_keys = ON` 与 `PRAGMA journal_mode = WAL`。
- 文件行采用软删除/状态标记，不物理删除索引（见 RFC 0001）。
- schema 迁移只向前（forward-only），每个迁移包在事务中执行。

## 3. 全局配置库

### 3.1 仓库注册表 `repos`

```sql
CREATE TABLE repos (
  id            TEXT PRIMARY KEY,          -- 仓库稳定 ID（UUID）
  name          TEXT NOT NULL,
  repo_db_path  TEXT NOT NULL,             -- 仓库库文件路径
  created_at    TEXT NOT NULL,
  last_opened_at TEXT
);
```

### 3.2 应用设置 `app_settings`

```sql
CREATE TABLE app_settings (
  key          TEXT PRIMARY KEY,           -- 主题/语言/默认扫描并发/缩略图缓存位置
  value        TEXT NOT NULL               -- JSON 编码值
);
```

### 3.3 布局预设 `layout_presets` 与仓库绑定 `layout_bindings`

RFC 0011：布局是**应用级预设**（无仓库维度，一份布局 = 一行），仓库通过 `layout_bindings` 可选覆盖。
解析链（命中即停）：仓库绑定 → `app_settings['layout.default']`（应用级默认）→ 前端内建形状（`core/defaultWorkspaceLayout.ts`）。

```sql
CREATE TABLE layout_presets (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL UNIQUE,       -- 预设名（原 panel_layouts.workspace）
  layers_json        TEXT NOT NULL,              -- {layer_key: layout_json}；"" = 层无关快照
  blueprint_ids_json TEXT NOT NULL DEFAULT '[]', -- 绑定的蓝图 id（生效取第一个）
  origin             TEXT NOT NULL DEFAULT 'user', -- user | seeded（出厂播种，未被改动才可被新版替换）
  updated_at         TEXT NOT NULL
);                                                -- 迁移 global/0005

CREATE TABLE layout_bindings (
  repo_id    TEXT PRIMARY KEY,                    -- 无行 = 该仓库走应用级默认
  preset_id  TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_layout_bindings_preset ON layout_bindings(preset_id);
```

> **层语义**（D53 延续）：`layers_json` 的键是蓝图层 key；读取顺序「当前层 → `""` → 沿解析链下移」，**不跨预设借旧行**。`layout.save` 只写预设内当前层那一格；`layout.rename` 改预设名，默认指针与绑定都按 **id** 引用，自然跟随。
> **默认与绑定**：`app_settings['layout.default']` 存**预设 id**；`layout.default.{repo_id}` 旧键由 `global/0005` 删除并折算成绑定行；删除仓库只清 `layout_bindings`（预设与默认不随仓库删）。
> **旧表** `panel_layouts`（迁移 `0001`–`0004`）保留为历史数据、**不再读写**；折算规则见 RFC 0011 决策 10（含用户 2026-11-10 裁决：组内存在 `l_main` 时把 `""` 对齐到 `l_main`）。

**`app_settings` 键空间**（见 3.2）：`ui.theme`、`ui.language`、`ui.autoCheckUpdate`（D140）、`layout.default`（预设 id）、`layout.syncBlueprint`、`layout.dev_override`（开发版手动覆写默认布局标记）、`blueprint.currentLayer.{repo_id}`（D54）、`interfacePages.{repo_id}`（D124）、`panelMarks.{repo_id}`（D134）等；旧布局键 `layout.names` / `layout.<名>` / `layout.default.{repo_id}` 已由 `global/0005` 删除。新增键必须登记，避免与列方案混淆。

### 3.4 插件注册表 `plugin_registry`

```sql
-- 全局安装；启用与能力授权是仓库级（见 plugin_repo_state）
CREATE TABLE plugin_registry (
  id            TEXT PRIMARY KEY,          -- 全局唯一插件 ID
  name          TEXT NOT NULL,
  version       TEXT NOT NULL,
  trust_level   TEXT NOT NULL,             -- system|trusted|community|local-dev
  source_kind   TEXT NOT NULL,             -- system|git|local-path
  source_ref    TEXT,                      -- git URL + 锁定 commit/tag 或本地路径
  runtime_kind  TEXT NOT NULL,             -- external-process|python|dynamic-library|wasm|static-data
  installed_at  TEXT NOT NULL,
  manifest_json TEXT NOT NULL
);
```

### 3.5 插件仓库级状态 `plugin_repo_state`

```sql
-- 按仓库启用 + 按仓库能力授权（RFC 0004）
CREATE TABLE plugin_repo_state (
  plugin_id    TEXT NOT NULL,
  repo_id      TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 0,
  grants_json  TEXT NOT NULL DEFAULT '[]', -- 已授权能力列表（含高危标记）
  PRIMARY KEY (plugin_id, repo_id)
);
```

### 3.6 AI 提供方配置 `ai_provider_config`

```sql
-- 只保存配置引用，不保存密钥明文（RFC 0003）；密钥存储方式属于实现期开放点
CREATE TABLE ai_provider_config (
  id          TEXT PRIMARY KEY,
  provider    TEXT NOT NULL,
  model       TEXT,
  config_json TEXT NOT NULL,               -- 引用凭据句柄/端点等非敏感配置
  created_at  TEXT NOT NULL
);
```

### 3.7 蓝图模板 `blueprint_templates`（应用级共享）

```sql
-- 全局配置库迁移 global/0002_blueprint_templates.sql
-- 模板整文档存储，install = 一次复制（复制后与模板脱离）；无 repo_id（应用级共享）
CREATE TABLE blueprint_templates (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  description    TEXT,
  schema_version INTEGER NOT NULL DEFAULT 1,
  blueprint_json TEXT NOT NULL,             -- 含 layers[] 与各节点 layer（D51/D52）
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
```

> 编号说明：本节原为 `### 3.6.1` 且错置在 `### 3.3` 与 `### 3.4` 之间（与 `3.6` = AI 提供方配置无隶属关系），2026-09 经 DB schema 对账（`docs/architecture/schema-drift.md` §5 Q1）移到此位并重编为 `3.7`。

## 4. 仓库库

### 4.1 仓库元信息 `repo_meta`

```sql
CREATE TABLE repo_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- 键至少包含：name、schema_version、created_at、data_format_version
-- data_format_version（D256）：索引行的**数据格式版本**，由启动期检查在归一完成后写入；
--   与 derivation_version:<source_id>（按源）不同，它是**整库**属性——一次归一改写全库的行，
--   不存在"这个源是新格式、那个源是旧格式"。缺席 = 从没归一过，下次开仓会跑一遍。
-- 注：**不含 `id`** —— 仓库 ID 的权威在全局库 `repos` 表，本表不再存一份（见 docs/issues 与 schema 对账 D-6）
```

### 4.2 媒体源挂载 `sources`

```sql
CREATE TABLE sources (
  id                TEXT PRIMARY KEY,
  repo_id           TEXT NOT NULL,
  local_path        TEXT NOT NULL,
  alias             TEXT,                  -- 自定义别名，可空
  parent_source_id  TEXT,                  -- 嵌套源；顶层可空
  mounted           INTEGER NOT NULL DEFAULT 1,
  mounted_at        TEXT NOT NULL,
  FOREIGN KEY (parent_source_id) REFERENCES sources(id)
);
CREATE INDEX idx_sources_repo ON sources(repo_id);
```

### 4.2.1 子目录排除 `source_exclusion`（迁移 repo/0014，D149）

```sql
-- 仓库库迁移 repo/0014（D149，库版本 13 → 14）：媒体源子目录排除。
-- 语义 = **路径前缀**：记录 `a/b` 即排除 `a/b` 自身与它的全部后代。
-- 只写这张表，**一行索引/标签/评分都不动**——这正是排除与卸载的分界：
-- 卸载走 `purge_source_data` 不可恢复，排除随时可以取消并原样还原。
CREATE TABLE source_exclusion (
  source_id     TEXT NOT NULL,
  relative_path TEXT NOT NULL,   -- 源内相对目录，归一化为 `/` 分隔、无首尾斜杠
  excluded_at   TEXT NOT NULL,
  PRIMARY KEY (source_id, relative_path),
  FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE CASCADE
);
-- 主键 (source_id, relative_path) 天然去重（重复排除不刷新 excluded_at），
-- 前缀列也已覆盖"按源取排除集"的读法，不再额外建索引。
-- 级联只在**彻底卸载**（purge 删 `sources` 行）时生效；普通卸载只翻 `mounted = 0`，本表不动。
```

**读取侧口径**（不是"扫描器不索引"，而是"视图不返回"）：

- `files` 的多行查询（`RepoDb::query_files`、`RepoDb::query_album_members_page`）统一拼一段
  `EXCLUDED_PATH_PREDICATE`（`crates/hp-repo/src/source_exclusion_repo.rs`）：用
  `substr(f.relative_path, 1, length(e.relative_path) + 1) = e.relative_path || '/'` 判前缀，
  **不用 `LIKE`**——相对路径里 `%` / `_` 是合法字符，走 `LIKE` 要额外处理通配符与 `ESCAPE`。
- 逐行过滤的那条路（`hp-album` 的 `visible_members`：先按源查前缀集合，再用纯函数
  `is_excluded_path` 判）必须自己再筛一次，否则会出现"源面板里没有了、相册里却还在"。
- **扫描器不跳过**，但只建索引（D164，见 4.2.3）：被排除的目录照常遍历、照常落 `files` 行
  （路径 / 类型 / 大小 / 时间 / 标记），只是不读内容、不算哈希、不出缩略图，这些行 `index_only = 1`。
  若扫描**跳过**它们，增量扫描会把既有行判成 `missing` 并清掉——那等于删除数据，与"软排除"直接矛盾。
- 目录树在**建树之前**就按前缀过滤相对路径（`retain_visible_paths`，与谓词同一个模块；
  之后才交给 `crates/hp-repo/src/source_tree.rs` 的 `build_source_tree`），
  所以祖先节点的 `file_count` 与"整棵树看不到它们"自然一致。

### 4.2.2 图片宽高 `files.width` / `files.height`（迁移 repo/0015，缺陷 0043）

```sql
-- 仓库库迁移 repo/0015（0043，库版本 14 → 15）：图片宽高进索引。
ALTER TABLE files ADD COLUMN width  INTEGER;
ALTER TABLE files ADD COLUMN height INTEGER;
```

口径（2026-11-11 / 第 37 轮裁决）：

- **只存显示尺寸**：按 EXIF `Orientation`（5–8 交换长短边）换算成肉眼所见的宽高，
  不另存存储尺寸。查看器、缩略图、`-lowres` 分流都按显示尺寸处理，再存一份存储
  尺寸只会制造第二个口径（0042 已付过这笔学费）。
- **可空**：`NULL` = "未索引或回填未覆盖"，消费方必须降级到旧路径（估计值 / 读头），
  **不得**当成 0 或 1:1——那会把"未知"渲染成错得确定的布局。
- **回填不覆盖扫描**，但扫描也**不覆盖回填**：`upsert_file` 对这两列写
  `COALESCE(excluded.width, files.width)`，读不到尺寸的重扫不会把回填成果清零。
- 只对 `media_type = 'image'` 有值；视频宽高在 `media_info_json` 里，是另一件事。

### 4.2.3 被排除子树的「仅索引」标记 `files.index_only`（迁移 repo/0016，D164）

```sql
-- 仓库库迁移 repo/0016（D164，库版本 15 → 16）：被排除子树的「仅索引」标记。
ALTER TABLE files ADD COLUMN index_only INTEGER NOT NULL DEFAULT 0;
```

口径（2026-11-12 / 第 47 轮裁决）：

- **含义**：`1` = 这一行的衍生产物被**有意**省略或已清除（所属子树被排除）；`0` = 正常行。
- **为什么单开一列**：不能用 `content_hash IS NULL` 反推——`unreadable` 行、音频历史占位行也是
  `NULL`，把它们当成"被排除"会去删别人的缓存，也让"回到可见范围"无从判定。
- **扫描仍遍历被排除目录**（不遍历就会被增量扫描判 `missing` 清掉，见
  `docs/spec/commands-events.md` 子目录排除小节），但 `Prepared.excluded = true` 时跳过读内容、
  算哈希、感知哈希、调色板、媒体探测与缩略图，只写索引列。
- **排除时清衍生产物**：`source.exclude` 当场跑 `purge_excluded_derivatives`——按内容哈希分组，
  **只要还有任何一个可见行引用同一哈希就整组跳过**（内容相同的文件共享缓存分片，删了会连累
  没被排除的那份）；其余组删缓存（`ThumbnailCache::purge_hash`），并把对应行改成 `index_only = 1`、
  清空 `content_hash` / `perceptual_hash` / `media_info_json`、`thumb_status` 归 0。
- **取消排除不自建扫描**：这些行下次扫描时与"当前是否在排除前缀内"不一致，于是强制重算，
  缩略图按需重建；界面只承诺"下次扫描重建"。
- **保留 `width` / `height`**：宽高是索引字段而非衍生产物；清成 NULL 会被 0043 的回填任务当成
  "待回填"重新挑去解码，正是要避免的开销。

### 4.2.4 程序实体 `programs` / `program_runs`（迁移 repo/0017，D262）

```sql
-- 仓库库迁移 repo/0017（D262，库版本 16 → 17）：程序实体扩展表 + 运行明细。
CREATE TABLE programs (
  file_id           TEXT PRIMARY KEY,   -- = files.id（程序根目录的代表行）
  exe_relative_path TEXT,               -- 主 exe，**相对程序根**；可空 = 未设置（不猜）
  alt_launches_json TEXT,               -- 备用启动项 JSON 数组；主 exe 恒为第一项
  version           TEXT,
  version_source    TEXT,               -- 'manual' | 'dirname' | NULL
  display_name      TEXT,               -- 可空 = 用目录名
  description       TEXT,
  cover_file_name   TEXT,               -- 裸文件名（同 file_covers 口径）
  icon_status       INTEGER NOT NULL DEFAULT 0,  -- 0 未生成 / 1 已生成 / -1 失败
  launch_count      INTEGER NOT NULL DEFAULT 0,
  total_run_seconds INTEGER NOT NULL DEFAULT 0,
  last_launched_at  TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
);

CREATE TABLE program_runs (
  id         TEXT PRIMARY KEY,
  file_id    TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at   TEXT,                      -- 空 = 会话**未结算**（应用被强杀 / 进程还在跑）
  seconds    INTEGER,                    -- 空 = 未结算，**不得**算成 0 秒
  estimated  INTEGER NOT NULL DEFAULT 0, -- 1 = 估算值（按该程序最长实测会话估）
  FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
);
CREATE INDEX idx_program_runs_file ON program_runs(file_id, started_at);
```

口径（2026-12-08 / 第 143 轮裁决 D262，规划见 `docs/roadmap/program-panels-plan.md` §5）：

- **建模是「`files` 代表行 + `programs` 扩展表」**：程序根目录在 `files` 里有一条
  `media_type = 'program'` 的行；程序专属字段在上面这张表。这样 `file.query` /
  `album_member` / `file_tags` / `file_marks` / 蓝图类目 / 相册属性**全部照旧可用**
  （它们都按 `files.id` 关联），而 `files` 不被程序字段污染。
- **`files.media_type = 'program'` 不需要改 `files` 表**：该列是裸 `TEXT`、无 CHECK 约束
  （`0001_init.sql` 如此，`pdf` 那次就没要迁移）。
- **程序行的 `files` 列口径**：`content_hash` 恒 `NULL`（**绝不**对目录算内容哈希——
  单个游戏目录可达 GB 级，规划 §3.2 ⑦）；`thumb_status` 恒 `0`（图标走
  `program.icon` 与 `path_for_program_icon`，按 `file_id` 而非内容哈希寻址）；
  `width` / `height` / `perceptual_hash` / `media_info_json` 恒 `NULL`；
  `size` / `mtime` 是**目录自身**的（非递归），只当"变没变"的弱信号。
- **`programs` 行是可选的是特性不是缺陷**：`files` 行在、`programs` 行不在 =
  "已登记为程序但还没配置主 exe / 版本 / 简介"，降级显示而非报错。
- **`exe_relative_path` 存相对路径而不是绝对路径**：源被重新定位 / 整个源整夹搬走后
  仍然有效（与 `file_covers` 只存裸文件名同一条理由）。**安全边界**：`program.launch`
  只启动这一列里的值，前端不能传入任意路径（规划 §13.1 ②）。
- **`version_source` 的唯一用途是"用户没改过时跟随目录名"**：`'manual'` 之后目录名
  不再覆盖 `version`——与扫描补默认标记同口径，**用户的判定权不被自动逻辑打回**。
- **未结算会话的估值（裁决 6）**：应用被强杀后，下次启动时发现 `ended_at IS NULL` 的行
  → 按该程序"已记录到的最长已结算会话"估一个值写 `seconds` 并置 `estimated = 1`；
  一条已结算会话都没有时回落为 0。估值**恒不超过**最长实测会话，界面上以 `≈` 前缀区分。
  为什么不结算到下次启动时刻：那会把"关机后隔三天再打开"变成一条 72 小时的会话。
- **两张表都登记在 `purge_repo::DERIVED_TABLES` 与 `SourceDataCounts`**（成对）：漏了不会
  报错，只会让卸载进度条总数偏小、并留下指向已删文件的孤儿行。
- **程序目录不递归索引**：`hp-scanner` 的 `WalkDir` 在进入目录之前用
  `is_excluded_path(dir_rel, program_root_prefixes(source_id))` 判，命中即
  `skip_current_dir()`。判据**只能是"已登记的程序根"**——"扫到 exe 就剪枝"会在实测样本上
  把用户登记的那层与它的父目录一起剪掉（规划 §10.3）。
- **扫描器的三档策略（D263）**：`hp-scanner` 对每个目录按档位处理——
  `full`（普通目录：递归 + 哈希 + 解码 + 缩略图）、
  `program_shallow`（**已登记**且范围为 `none` 的程序根：只登记根、不递归）、
  `program_candidate`（**像程序但未登记**的目录：不递归、内部一行都不建）。
  第三档判的是"引擎指纹 / 非黑名单 exe"（与 `program.candidates` **同一套纯判据**，
  见 `hp-core::program_probe`），且只探**有限深度**（3 层，与 `program.candidates` 同值）——
  候选目录**一行都不建**（连代表行也不建，身份仍归 `program.register`），
  但候选**依然对用户可见**（候选面板读的是文件系统，不是索引）。
  ⇒ 未登记的游戏目录**从头就没有内部行**，用户后来登记它时**不需要重扫**。
- **按需扫描程序内部**（D263）：`Scanner::scan_program_subtree` 扫**一棵子树**，
  按 `programs.scan_scope` 过滤媒体类型。它**完全不做缺失检测、不删任何行**
  （这一轮**没有遍历整个源**，"没遍历到"≠"磁盘上没了"，照搬整源扫描的缺失检测
  会删掉源里其它目录的成千上万行）。

### 4.2.5 程序目录的内容范围 `programs.scan_scope`（迁移 repo/0018，D263）

```sql
-- 仓库库迁移 repo/0018（D263，库版本 17 → 18）：程序目录的**内容范围**。
ALTER TABLE programs ADD COLUMN scan_scope TEXT NOT NULL DEFAULT 'none';
```

口径（2026-12-10 / 第 144 轮，D263；规划见 `docs/roadmap/program-panels-plan.md` §10.3）：

- **它回答的问题是**："这个已登记的程序，它的**内部**要不要进索引？进哪些？"
  扫描器据此决定该目录走哪一档（`full` / `program_shallow` / `program_candidate`）。
- **取值只有四档**（单值，不是多值集合——`media` 与 `document` 互斥，`all` 是二者之和，
  用户界面上没有「媒体 + 文档」这个独立入口）：

  | 值 | 含义 | 覆盖的媒体类型 |
  | --- | --- | --- |
  | `none`（**默认**） | 不索引内部 | — |
  | `media` | 「扫描媒体」 | 图像 / 视频 / 音频 |
  | `document` | 「扫描文档」 | 文本类 / PDF |
  | `all` | 「扫描全量」 | 全部已知媒体类型 |

- **默认是 `none`**：新登记的程序**默认不索引内部**——这正是扫描器分三档之后
  性能收益的来源（未登记的游戏目录**从头就没有内部行**，登记它时只是换档，
  **不需要重扫**）。
- **未知取值回落成 `none`**：这一列是**用户偏好**，不是数据完整性约束——
  旧版本读新库、或用户手改过库时，多索引的代价远大于少索引。

### 4.2.6 程序忽略清单 `program_ignores`（迁移 repo/0019）

```sql
CREATE TABLE IF NOT EXISTS program_ignores (
  source_id         TEXT NOT NULL,
  dir_relative_path TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  PRIMARY KEY (source_id, dir_relative_path),
  FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE CASCADE
);
```

全自动扫描遇到命中程序特征但在此表中的目录时，不再自动登记为程序，按普通目录处理。手动登记（`program.register`）或上移（`program.promoteParent`）会自动从该表移除对应记录。
- **为什么落在 `programs` 而不是 `files`**：`files` 表**不能加列**
  （`file_repo::FILE_COLUMNS` 的 20 列被相册分页的追加列下标依赖，规划 §10.1 的
  JOIN 偏移契约），而"程序要索引哪些内容"是**程序自己的属性**；
  `programs` 不进任何 JOIN，加列零风险。
- **行删除口径（这一条最容易踩）**：被内容范围**过滤掉**的文件**既不建新行，也不删旧行**。
  删旧行是"整棵子树不再索引"（`program_shallow` 档）才做的事。
  ⇒ 用户先「扫描全量」再「扫描媒体」，文档的行**必须留着**。
- **谁写这一列**（2026-12-10 / 第 145 轮，D264）：`program.scopedScan`（源面板程序目录
  右键的「扫描媒体」/「扫描文档」/「扫描全量」）在**开扫之前**就把选定的范围写进来，
  写失败**不阻断**扫描（只留诊断日志）。因此"我明明选了扫描媒体，下次整源扫描却还是空的"
  不会发生——之后的整源扫描也按这一列的范围索引该程序目录的内部。
  读侧是 `RepoDb::program_scan_scopes`（扫描器按源取 `(相对路径, 范围)` 列表）。

### 4.3 文件索引 `files`

```sql
-- 字段覆盖 RFC 0001 数据约束：身份=内容哈希；size/mtime/路径只用于变更发现
-- media_type 判定：扩展名优先 + 内容兜底（D11）；**文本类只认扩展名**（txt/md/markdown/epub），
--   **PDF 认扩展名 + `%PDF-` 内容兜底**（2026-10-11 / D110：PDF 有可靠的 magic bytes，
--   改名的 PDF 也能入库；文本类没有，只能认扩展名，否则未知二进制会被吸进索引）
-- 音频（2026-10-17 / D115）：**不再是占位行**——与图片/视频同档，照算内容哈希
--   （移动识别/去重靠它），并用 ffprobe 缓存媒体信息（时长 / 编码 / 码率 / 采样率）。
--   感知哈希仍为 NULL（音频没有视觉本体，dHash 对它没有意义，与文本 / PDF 同款）；
--   波形图由 ffmpeg showwavespic 按需生成、落缩略图缓存（`<hash>.png`），**不进索引**
-- 音频占位行的**存量升级**（D11 → D115）：不需要迁移脚本——`content_hash` 本来就是
--   可空列，填上即可。扫描的 prepare 阶段只要发现音频行**哈希缺失**就重算一次
--   （`needs_audio_upgrade`），与 size/mtime 是否变化无关；此后回到正常的"未变即跳过"
-- 文本（2026-10）：media_type=text，**算内容哈希**（移动识别/去重与图片同口径），
--   但不产出 perceptual_hash / 缩略图 / media_info_json（文本没有视觉本体）
-- PDF（2026-10-11 / D110）：media_type=pdf，**与文本同一档入库口径**（照算内容哈希、
--   不产出索引期派生数据）。封面（第一页栅格化）与逐页正文走 `book.meta` / `book.content`
--   的按内容哈希磁盘缓存，**不进索引**
-- 视频（D14-D16）：全量媒体信息由 ffprobe 探测后缓存（存储形式见实现期开放点），
--   首帧缩略图扫描时由 ffmpeg 生成，thumb_status 标记是否已生成
-- 图片（2026-10-27 / D126）：**缩略图同样扫描期同步生成**（与视频首帧 D16 同一条路、与音频
--   波形 D115 相反；分界线是「这张图是不是每张卡片都要显示」），`thumb_status` 对图片同样有效
--   （0=未生成 1=已生成 -1=失败）；**复用按需路径 `thumb.get` 的同一个 `generate_image_thumbnail`
--   与同一个缓存路径**（`<hash>.webp`，D90-D91），缓存命中不再重编码，坏图判 -1 但行照建
-- 音频（D115）：波形图**仍按需**生成（`thumb.get` 缓存未命中时才画），扫描期不出图，thumb_status 恒 0
CREATE TABLE files (
  id                        TEXT PRIMARY KEY,  -- 稳定文件 ID
  source_id                 TEXT NOT NULL,
  relative_path             TEXT NOT NULL,
  media_type                TEXT NOT NULL,     -- image|video|audio|text|pdf
  subtype                   TEXT,              -- **已废弃（D102）**：标记改存 file_marks 一对多表；本列新代码不读不写，仅为 forward-only 保留
  content_hash              TEXT,              -- D115 起音频也写（旧占位行为 NULL，扫描补齐）
  content_hash_algo         TEXT,              -- 如 BLAKE3/SHA-256
  content_hash_algo_version INTEGER,
  perceptual_hash           TEXT,              -- 视频=首帧图像感知哈希（D12）
  perceptual_hash_algo      TEXT,
  perceptual_hash_algo_version INTEGER,
  size                      INTEGER NOT NULL,
  mtime                     TEXT NOT NULL,
  scan_time                 TEXT NOT NULL,
  verify_status             TEXT NOT NULL,     -- ok|changed|missing|unreadable|placeholder
  thumb_status              INTEGER NOT NULL DEFAULT 0, -- 0=未生成 1=已生成 -1=失败
  missing_status            INTEGER NOT NULL DEFAULT 0, -- 软删除/缺失标记（回填遇「父目录在、文件不在」时由 D223 置 1；监听器 file.missing / file.restored 置位与复位；扫描 upsert 写回 0）。**读侧一律过滤本列非 0 的行**（D233：file.query / 源面板目录树 / 相册分页与计数 / visible_members），写侧分两步清理：首次发现置 1，下一轮仍不在才删行
  media_info_json           TEXT,              -- 视频全量媒体信息（ffprobe 探测后缓存；迁移 repo/0002 以 ALTER TABLE 追加，故位于列尾）
  width                     INTEGER,           -- 图片**显示宽度**（EXIF 方向已应用；迁移 repo/0015 追加，可空 = 未索引/未回填，缺陷 0043）
  height                    INTEGER,           -- 图片**显示高度**（与 width 同口径）
  index_only                INTEGER NOT NULL DEFAULT 0, -- 被排除子树的「仅索引」标记（迁移 repo/0016）：1 = 衍生产物被有意省略/已清除
  FOREIGN KEY (source_id) REFERENCES sources(id)
);
CREATE INDEX idx_files_source ON files(source_id);
CREATE UNIQUE INDEX idx_files_source_path ON files(source_id, relative_path);
CREATE INDEX idx_files_content_hash ON files(content_hash);
CREATE INDEX idx_files_media_type ON files(media_type);
```

> **`subtype` 已废弃、标记改存 `file_marks`（2026-10-10 / D102）**：用户口径是
> "text 为类目，md、txt、epub 为子类，**book 为标记，标记可以交叉**，例子：漫画.zip 文件的
> 类目为压缩包，可以标记为 manga（漫画）"。标记因此是**可多值**、**与类目正交**的一维，
> 单列表达不了集合——迁移 **0010** 新建一对多表 `file_marks`：
>
> ```sql
> CREATE TABLE file_marks (
>   file_id  TEXT NOT NULL,
>   mark     TEXT NOT NULL,               -- 标记 id（可注册清单，2026-11-01 / D134 起 10 项：
>                                         --   media / image / video / audio / music / document /
>                                         --   text / book / manga / program；本表只存**文件级**标记，
>                                         --   面板级标记在 app_settings 的 panelMarks.<repoId>）
>   added_at TEXT NOT NULL,
>   PRIMARY KEY (file_id, mark),          -- 同一文件同一标记只存一行（天然幂等）
>   FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
> );
> ```
>
> - **按 `file_id` 存**（不是内容哈希）：这是**用户在某个条目上的选择**，不是内容的属性
>   （与 `file_covers` / `ratings` 同一口径）。`file_id` 在重扫时保持不变
>   （`hp-scanner` 的 `write_one` 复用既有 id），因此重扫 / 重新分析都不会把标记打回默认。
> - **存量搬迁**：旧 `subtype = 'book'` → 一行 `book` 标记；旧 `subtype = 'document'`
>   **不搬**（它从来不是"标记状态"，只是"没打标记"的旧默认值）。`NULL` 不搬。
> - **`files.subtype` 列保留不删**：forward-only（`0001` 不得被改），且
>   `ALTER TABLE ... DROP COLUMN` 在旧 SQLite 上不可用、删了会让"降级回旧版本"直接崩。
>   它现在恒为 `NULL`（`upsert_file` 写 `NULL`），新代码**不读不写**。
> - 扫描**只在该文件一个标记都没有时**补默认值（现在只有 `epub` → `book`），
>   **绝不覆盖**用户已有标记。
> - 用户入口：图书预览右键菜单的「标记」多选区 → `file.setMarks`
>   （见 `docs/spec/commands-events.md`）。


视频全量元数据（音轨/字幕/章节等）**已定为列** `media_info_json`（迁移 `repo/0002_media_info.sql:4` 以 `ALTER TABLE` 追加，故位于 `files` 列尾，见上表）；**不得另建表**。

> **已知缺口（2026-10，缺陷 0018 P1-A 实测确认）**：`files` 表**没有图片的宽/高列**，
> 因此图片宽高比只能等 `<img>` 解码后量（缓存在 `apps/desktop/src/app_ui/shared/ratioCache.ts`，D206 起媒体预览
> 与图像查看器的胶片栏共用同一份，同一张图不再在两个面板各解码一次）。
> 后果（**已量化的固有代价，不是缺陷**）：媒体预览的**自适应/瀑布流**两个变高视图在
> 未渲染的条目上只能用 `DEFAULT_CELL_RATIO`（1:1）占位，于是**滚动条长度是估计值**、
> 随浏览逐步收敛（实测漂移 ≤ 10px / 102 万 px 内容高）。
> 若要精确，需要在扫描时把尺寸落库——`crates/hp-scanner/src/scan_compute.rs` 的
> `image_pixel_cost` **已经读了图片头部尺寸**（只用于并行配额），**只差落库**。
> 这属独立改造（含迁移与版本口径），**未做**。

### 4.4 tag 实体与关联 `tags` / `file_tags` / `file_auto_tags`

```sql
-- tag 实体（人工与自动共用，D21）；按仓库独立（D23）
CREATE TABLE tags (
  id      TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  name    TEXT NOT NULL,
  color   TEXT,                             -- 可空
  UNIQUE (repo_id, name)
);

-- 人工 tag 关联（D21）
CREATE TABLE file_tags (
  file_id    TEXT NOT NULL,
  tag_id     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (file_id, tag_id),
  FOREIGN KEY (file_id) REFERENCES files(id),
  FOREIGN KEY (tag_id)  REFERENCES tags(id)
);

-- 自动 tag 关联（D21：与人工关联表独立，不混在一起）
CREATE TABLE file_auto_tags (
  file_id      TEXT NOT NULL,
  tag_id       TEXT NOT NULL,
  confidence   REAL,                         -- AI 结果置信度
  source_model TEXT,                         -- 来源模型（AI）
  created_at   TEXT NOT NULL,
  PRIMARY KEY (file_id, tag_id),
  FOREIGN KEY (file_id) REFERENCES files(id),
  FOREIGN KEY (tag_id)  REFERENCES tags(id)
);
CREATE INDEX idx_file_auto_tags_file ON file_auto_tags(file_id);  -- 迁移 repo/0004
```

### 4.4.1 tag 关系 `tag_relations`

```sql
-- D22：tag 层级与关联，多父级 DAG，作为关系图谱组件的数据源；按仓库独立（D23）
CREATE TABLE tag_relations (
  id            TEXT PRIMARY KEY,
  repo_id       TEXT NOT NULL,
  from_tag_id   TEXT NOT NULL,               -- 层级语义下为上级
  to_tag_id     TEXT NOT NULL,               -- 层级语义下为下级
  relation_kind TEXT NOT NULL,               -- hierarchy | related
  created_at    TEXT NOT NULL,
  UNIQUE (repo_id, from_tag_id, to_tag_id, relation_kind),
  FOREIGN KEY (from_tag_id) REFERENCES tags(id),
  FOREIGN KEY (to_tag_id)   REFERENCES tags(id)
);
CREATE INDEX idx_tag_relations_repo ON tag_relations(repo_id);
CREATE INDEX idx_tag_relations_from ON tag_relations(from_tag_id);   -- 迁移 repo/0005
CREATE INDEX idx_tag_relations_to   ON tag_relations(to_tag_id);     -- 迁移 repo/0005
```

### 4.4.2 AI tag 撤销记录 `ai_tag_undo`

```sql
-- 仓库库迁移 repo/0003_plugin_ai.sql（表 :6-15，索引 :17 / :18）
-- D6：AI 结果写入 file_auto_tags；高置信**覆盖**用户已有 tag 前，在此表保留**覆盖前状态**供撤销。
-- 注：该迁移头注释里的"AI 结果直接写入 file_tags"是 repo/0004 拆分**之前**的历史表述；
--     当前终态是 人工关联在 file_tags、自动关联在 file_auto_tags（D21），见 §4.4。
CREATE TABLE ai_tag_undo (
  id                TEXT PRIMARY KEY,
  repo_id           TEXT NOT NULL,
  file_id           TEXT NOT NULL,
  tag_id            TEXT NOT NULL,
  prev_source       TEXT NOT NULL,
  prev_confidence   REAL,
  prev_source_model TEXT,
  created_at        TEXT NOT NULL
);
CREATE INDEX idx_ai_tag_undo_repo ON ai_tag_undo(repo_id);
CREATE INDEX idx_ai_tag_undo_file ON ai_tag_undo(file_id);
```

三条必须写明的口径（否则规范读者会误判这张表）：

1. **`file_id` / `tag_id` 刻意没有外键**（**不要**为它补）。这不是遗漏：删除顺序由 `crates/hp-repo/src/purge_repo.rs:96`-`103` 的**显式删除**保证，理由记在 `purge_repo.rs:18`。且 SQLite 不支持 `ALTER TABLE ... ADD CONSTRAINT`，补外键必须重建表 —— 属刻意取舍，已登记为 `docs/issues/0007`。
2. **与 §4.4 的分工**：`file_tags` / `file_auto_tags` 存**当前**关联；本表存**撤销流水**（覆盖前状态），不是关联表，不参与 tag 展示与检索。读写落点：`crates/hp-repo/src/ai_undo_repo.rs:21`、`:45`、`:62`、`:82`、`:96`、`:108`。
3. **库分界**：插件**注册与授权**状态在**全局库**（§3.4 / §3.5）；**单文件级 AI 撤销记录**在**仓库库**（本表）。二者不要混淆 —— 本表虽然是由 `repo/0003_plugin_ai.sql` 建立的，但它与插件注册无关，纯粹是仓库内的 AI 撤销数据。

### 4.5 评分与色彩参考 `ratings` / `color_refs`

```sql
CREATE TABLE ratings (
  file_id     TEXT PRIMARY KEY,
  rating      INTEGER NOT NULL,
  updated_at  TEXT NOT NULL,
  FOREIGN KEY (file_id) REFERENCES files(id)
);

CREATE TABLE color_refs (
  file_id     TEXT PRIMARY KEY,
  color_json  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  FOREIGN KEY (file_id) REFERENCES files(id)
);
```

> `color_json` 是**派生缓存**的内容（列本身是不透明 JSON 文本，不进 schema 校验）：自动提取写
> `{"version":2,"colors":[…],"locked":false}`，其中 `version` = `hp_media::PALETTE_FORMAT_VERSION`
> ——前端 `apps/desktop/src/app_ui/shared/paletteJson.ts` 据此把**旧版本缓存当作「未提取」并自动重算**
> （色板规模从 6 改到 8 就是靠它自愈，D81）；手动锁定写 `locked:true`，**不受版本影响**。

### 4.5.1 文件封面覆盖 `file_covers`（迁移 repo/0009）

```sql
-- 用户口径（2026-10-09）："txt 右键可以更换封面颜色或自定义图片"。
-- 一本书的默认封面是**算出来的**（epub 取内嵌封面、其余文本按作品名派生文字封面），
-- 本表存用户**显式指定**的封面，优先级高于那两套默认。
CREATE TABLE file_covers (
  file_id    TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,             -- color|image
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
);
```

> **为什么按 `file_id` 存而不是内容哈希**：这是**用户在某个条目上的选择**，不是内容的属性
> （与 `subtype` / `ratings` 同一口径）。`file_id` 在重扫时保持不变（`hp-scanner` 的 `write_one`
> 复用既有 id），因此重扫 / 重新分析都不会把用户设的封面打回默认。
>
> **为什么颜色与图片用同一张表**：两者是**同一个决策的两种取值**（"这本书的封面长什么样"），
> 互斥且必选其一；分成两张表就会出现"同时有颜色和图片、优先级靠代码约定"的状态。
> `kind` 区分，一行只表达一种，`ON CONFLICT(file_id)` 天然实现"换一种就顶掉另一种"。
>
> **`value` 的含义随 `kind` 变**：`color` → `#rrggbb` 小写（`hp_core::normalize_cover_color`
> 规范化后写入，**只接受这一种形态**——三位简写 / 颜色名 / `rgb()` 一律拒绝，否则同一个颜色
> 会有多种写法，"去重"与"比较"都失去意义）；`image` → `data\user\covers\` 下的**裸文件名**
> （`hp_core::is_safe_cover_file_name` 校验）。
>
> **`image` 为什么存裸文件名而不是绝对路径**：`data\user\covers\` 的位置随安装目录变
> （开发包与发布包不同、整夹搬走也不同），存绝对路径会在换位置后全部失效——这正是全局库
> `repos.repo_db_path` 需要在打包时被改写的那种麻烦。命令返回时再把文件名拼成**当前**的
> 绝对路径给前端 `convertFileSrc`。
>
> **安全边界**：`value` 会被拼进磁盘路径去读文件，因此放行 `..` / 路径分隔符就等于让库里的
> 一行决定"读哪个文件"（目录穿越）。校验做在**两处**：`hp-core` 的 `is_safe_cover_file_name`
> （仓储写入前）与桥接层的 `copy_cover_image`（用 `file_id` 拼文件名前）。
>
> **孤儿清理**：文件行被删除（回收站 / 卸载源）时覆盖随 `ON DELETE CASCADE` 消失；
> `data\user\covers\` 下的图片文件由 `book.clearCover` / 换图时的 `prune_other_cover_images` 删除。
> 卸载源的逐表清理清单（`purge_repo.rs` 的 `DERIVED_TABLES`）也显式登记了本表——
> 不依赖 `foreign_keys` 开关是否恰好打开，也便于清点。

### 4.5.2 阅读批注 `reader_annotations`（迁移 repo/0011）

```sql
-- 用户口径（2026-10-16，D113）：图书阅读器的左侧栏有「书签 / 笔记 / 高亮」三个标签页，
-- 且裁决为**落库**（"重启后仍在"）。
CREATE TABLE reader_annotations (
  id         TEXT PRIMARY KEY,          -- UUID
  file_id    TEXT NOT NULL,
  kind       TEXT NOT NULL,             -- bookmark|note|highlight
  cursor     TEXT NOT NULL,             -- 与 book.content 的游标同语义
  progress   INTEGER NOT NULL DEFAULT 0,-- 保存时的进度（0–10000，两位小数百分比）
  title      TEXT NOT NULL DEFAULT '',  -- 位置标题（章节名 / 目录项）
  excerpt    TEXT NOT NULL DEFAULT '',  -- 高亮的选中原文（只读快照）
  note       TEXT NOT NULL DEFAULT '',  -- 读者写的备注 / 笔记正文
  created_at TEXT NOT NULL,
  FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
);
CREATE INDEX idx_reader_annotations_file ON reader_annotations(file_id, kind);
CREATE INDEX idx_reader_annotations_kind ON reader_annotations(kind);
```

> **为什么三者是同一张表**：它们是**同一件事的三种形态**——"读者在书里的某个位置留下的
> 东西"。三张表会让"这一章我留了什么"变成三次查询 + 三份几乎相同的读写代码，而三者的差别
> 只有 `kind`（有没有备注、有没有选中文字），字段本身高度重合。用 `kind` 区分，一条记录
> 只表达一种（与 `file_covers` 的 `kind` 同一处置）。
>
> **`kind` 与内容的对应**（写库前由 `hp_core::validate_annotation_content` 校验）：
> `bookmark` 只记位置（`excerpt` / `note` 都为空）；`note` = 位置 + 读者写的话；
> `highlight` = 位置 + **选中的原文**（`note` 可选）。**书签不需要正文，笔记 / 高亮至少要
> 有一项非空**——一条没有文字的高亮在列表里就是一行空白，用户会以为没存上。
> **未知 `kind` 的行在读取时被跳过**（`row_to_annotation` 返回 `QueryReturnedNoRows`），
> **不退化成某一种**：猜错会把书签显示成一条空白笔记。
>
> **位置口径（`cursor`）**：与 `book.content` 的游标**同语义**（epub = 章节序号、
> 纯文本 = **字符偏移**、md = 顶层块序号），也就是 `book.toc` 的 `TocEntry::cursor` 那一套。
> 因此"点书签跳回去"就是把这里的值**原样**交给 `book.content`，不需要任何换算（D113 ④：
> 两套坐标一旦漂移，界面表现是"点第三章跳到第五章"而两边各自的测试全绿）。
> 存 TEXT 而不是 INTEGER 是刻意的：把"游标是字符串"这个契约写进列类型，可以避免将来某种
> 格式换成非数字游标时被迫改表。**越界游标由 `book.content` 兜底**（回落第一页 / 最后一页），
> 桥接层不做数值校验——"翻页游标不该成为新的错误来源"是既有口径。
>
> **`progress` 为什么冗余存一份**：书签列表要显示"这本书读到哪儿了"，而按 `cursor` 反推
> 进度需要**知道全书总量**（要再读一次 `book.toc`）。冗余一个整数列换"列表直接可读"，
> 且它只是显示用、**不影响跳转**（跳转恒用 `cursor`）。用整数（0–10000 = 两位小数百分比）
> 而不是 REAL：百分比只到两位小数，整数比较不受浮点误差影响；读取时越界值**夹紧**
> 而不是让整行读不出来（它只用于展示）。
>
> **`excerpt` 与 `note` 为什么分两列**：`excerpt` 是**选中的原文**（只读快照），`note` 是
> **读者写的话**。合成一列就无法区分"这段是原文"与"这段是我写的"——而两者在界面上的排版
> 完全不同（原文引用块 vs 我的批注）。**`excerpt` 冗余存原文快照是刻意的**：正文可能因为
> 换编码 / 换版本而变，但"我当时划的是这句话"是读者的记录，不该跟着正文漂移。
>
> **为什么按 `file_id` 存而不是内容哈希**：这是**读者在某个条目上的批注**，不是内容的属性
> （与 `file_covers` / `ratings` / `file_marks` 同一口径）。`file_id` 在重扫时**保持不变**
> （`hp-scanner` 的 `write_one` 复用既有 id），因此重扫 / 重新分析都不会让批注丢失。
>
> **外键 `ON DELETE CASCADE`**：文件行被删除（回收站 / 卸载源）时批注随之消失，不留孤儿
> （由 `m7_reader_annotations.rs` 的 `delete_is_idempotent_and_cascades_with_the_file` 钉住）。
>
> **没有"更新"命令**是刻意的：批注是**留痕**，改一条旧笔记会让"我当时怎么想的"变得不可信
> ——要改就删了重写（与"标签是活的、批注是历史"同一思路）。

### 4.6 相册（与 RFC 0002 数据模型草案一致）

```sql
CREATE TABLE albums (
  id              TEXT PRIMARY KEY,
  repo_id         TEXT NOT NULL,
  parent_album_id TEXT,                      -- 嵌套；可空
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL,             -- fixed|follow_source
  media_type      TEXT,                      -- image|video|audio|multimedia；可空=继承父相册（D10）
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  FOREIGN KEY (parent_album_id) REFERENCES albums(id)
);
CREATE INDEX idx_albums_repo ON albums(repo_id);

-- 仓库库迁移 repo/0012（D129，库版本 11 → 12）：同步相册的"身份坐标"。
ALTER TABLE albums ADD COLUMN sync_root_album_id TEXT;  -- 所属同步根；同步根指向自己，非镜像相册为 NULL
ALTER TABLE albums ADD COLUMN sync_dir_path TEXT;       -- 镜像的源内相对目录；"" = 源根，非镜像相册为 NULL
-- 同一次同步里同一个源目录只能对应一个相册，否则"位置与源一致"会退化成两个同名目录抢一个位置。
-- 局部唯一索引：两列均非空才生效（普通相册不受约束）。
CREATE UNIQUE INDEX idx_albums_sync_dir
  ON albums(sync_root_album_id, sync_dir_path)
  WHERE sync_root_album_id IS NOT NULL AND sync_dir_path IS NOT NULL;

-- 用户手动移除过的同步成员：同步匹配到也跳过（"只增不删、尊重手动编辑"，D129）。
-- 用户重新手工加入时清掉该行（重新加入 = 撤销排除）。
CREATE TABLE album_sync_exclusion (
  album_id    TEXT NOT NULL,
  file_id     TEXT NOT NULL,
  excluded_at TEXT NOT NULL,
  PRIMARY KEY (album_id, file_id),
  FOREIGN KEY (album_id) REFERENCES albums(id),
  FOREIGN KEY (file_id)  REFERENCES files(id)
);

-- 仓库库迁移 repo/0013（D132，库版本 12 → 13）：相册同级排序位。
-- 只需重排目标父级的序号：不同父级之间互不比较，移动相册换父时不必全局重编号。
ALTER TABLE albums ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;  -- 同一父级内 0 起递增
-- 默认值 0 让既有行在迁移后全都并列；读侧按 (sort_order, created_at) 排序，
-- 于是老相册仍然保持"先建的在前"的观感，不会因为加列而乱序。
-- 该列不参与唯一约束：拖拽过程中允许重复序号，写入端每次都整体重排。
CREATE INDEX idx_albums_repo_order ON albums(repo_id, parent_album_id, sort_order);

CREATE TABLE album_member (
  album_id  TEXT NOT NULL,
  file_id   TEXT NOT NULL,
  added_at  TEXT NOT NULL,
  added_by  TEXT NOT NULL,                   -- user|sync_rule
  pinned    INTEGER NOT NULL DEFAULT 0,      -- 跟随型中用户手动固定
  PRIMARY KEY (album_id, file_id),
  FOREIGN KEY (album_id) REFERENCES albums(id),
  FOREIGN KEY (file_id) REFERENCES files(id)
);
-- 仓库库迁移 repo/0007：主键 (album_id, file_id) 只能按 album_id 前缀检索，"按文件反查相册"会退化为全表扫描。
-- 受影响的两条查询（`repo/0007:6-7`）：`list_album_source_members`（卸载源的影响评估）、
--   `list_album_ids_for_file`（源间复制继承成员关系）。
-- 实测 12 万行成员：卸载源的成员清点 639 ms → 8 ms（**约 80×**）。
CREATE INDEX idx_album_member_file ON album_member(file_id);

CREATE TABLE album_sync_rule (
  album_id           TEXT PRIMARY KEY,
  source_id          TEXT NOT NULL,
  include_subsources INTEGER NOT NULL DEFAULT 0,
  media_type         TEXT NOT NULL,          -- 与相册属性联动（D13），默认 multimedia
  filter_json        TEXT,                   -- DSL 属于实现期开放点
  sync_mode          TEXT NOT NULL,          -- add_only|mirror
  enabled            INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (album_id)  REFERENCES albums(id),
  FOREIGN KEY (source_id) REFERENCES sources(id)
);

CREATE TABLE album_sync_state (
  album_id        TEXT PRIMARY KEY,
  source_id       TEXT NOT NULL,
  last_synced_at  TEXT,
  last_scan_cursor TEXT,
  status          TEXT,
  FOREIGN KEY (album_id)  REFERENCES albums(id),
  FOREIGN KEY (source_id) REFERENCES sources(id)
);
```

#### 4.6.1 相册「计数」与「列表」必须同口径（D270 / D-7）

`album_member` 上的两条读路径必须**逐项同口径**，否则界面会出现"行尾的数字与点进去
的条数不一致"：

| 路径 | 落点 | 过滤条件 |
| --- | --- | --- |
| 列表（分页） | `RepoDb::query_album_members_page_with_owner` | 子树 CTE + 在线源 + `missing_status = 0` + 排除前缀 + **五个媒体属性布尔** |
| 计数 | `RepoDb::count_visible_album_members` | **同上五项，一字不差**（只把 `SELECT` 列换成 `COUNT(*)`） |

**修正了什么（D270）**：计数原本只吃 `album_id`，即"子树里所有可见成员行"，**不按属性过滤**；
而分页有五个布尔。这在真实库里可达——相册属性会被子相册**继承**（`resolve_media_type` 沿
`parent_album_id` 向上找），而 `set_media_type` 只在**被设置的那个相册**上移除不匹配成员；
改父相册属性时子相册的成员**没有人清理**，于是有效属性变窄、成员行没变，计数就大过列表。

**为什么形参是五个 `bool` 而不是一个集合**：与 `query_album_members_page` **顺序逐一对应**，
调用方从 `AlbumMediaType::member_flags()` 一次展开；两处各写一遍 `match` 正是
"列表与计数不一致"的来源（D113 记过的同形态缺陷）。`count_album_members`（原始成员行数、
不做任何视图过滤）**不参与**这条口径——它服务存储层自检。

**下游依赖**：`album.list` 的 `AlbumItem::member_count` 与阶段 4 的相册程序角标
（`AlbumItem::program_count`）都从这条计数取数；两者共用 `program` 位，因此"角标说有 3 个程序"
与"点进去的条数"由同一条 SQL 决定。

### 4.7 操作历史 `ops_history`

```sql
-- 所有真实文件操作必须可记录（RFC 0001 / 模块边界）
-- op_type 含 album_media_change：相册属性变更移除成员时写入，供追溯
CREATE TABLE ops_history (
  id          TEXT PRIMARY KEY,
  repo_id     TEXT NOT NULL,
  op_type     TEXT NOT NULL,                 -- copy|move|rename|rebuild|sync|album_media_change
  payload_json TEXT NOT NULL,                -- 源/目标文件 ID、路径等
  undo_json   TEXT,                          -- 撤销所需数据；范围属于实现期开放点
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_ops_history_repo ON ops_history(repo_id);
```

### 4.8 tag 词库库（独立 SQLite 文件，RFC 0006）

> ⚠️ **本节已被 RFC 0008 / D33 / D36 / D37 取代，仅作历史对照**。**新实现以 `docs/rfc/0008-tag-libraries.md` 与 `crates/hp-dict/migrations/dict_lib/0001_init.sql` 为准**，本节结构不得据以实现。
>
> **已实施的替代结构**（RFC 0008，构建完成）：实体锚点改为「概念」（D33）；交付改为「内置轻量基底 + 按需安装的细分扩展包 + 用户数据层」（D36/D36.2）；schema 落在 `migrations/dict_lib/0001_init.sql`，表为 `tag` / `tag_source` / `tag_name` / `tag_work` / `tag_character` / `tag_artist` / `tag_relation` / `lib_meta`；Rust 侧为 `hp-core/src/tag_lib.rs` + `hp-dict/src/` 四文件（`tag_lib_db.rs` `TagLibDb` 单库句柄与只读查询 / `tag_lib_write.rs` 用户库写入 / `tag_lib_set.rs` `TagLibSet` 三层聚合查询层 / `tag_lib_merge.rs` 多包重复概念归并）。旧 `dict/0001_init.sql` 与 `TagDictDb` **保留作对照与回退**。

```sql
-- 词库是应用级共享的多语言词表（主中文、辅日/英），独立于全局配置库与仓库库。
-- 词条以原始生态 tag（pixiv/danbooru name）为锚，中文主词为展示主字段（可重复），
-- 任意语言命中后按中文聚合返回。词库访问经 hp-dict 的 TagDictDb（只读为主）。

-- 词库元信息：版本、来源、生成时间等
CREATE TABLE dict_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 词条：一条生态 tag（pixiv name 或 danbooru name）一个词条
CREATE TABLE tag_dict_entries (
  id         TEXT PRIMARY KEY,
  source     TEXT NOT NULL,              -- pixiv|danbooru|manual
  source_key TEXT NOT NULL,              -- 原始 tag 名
  zh         TEXT NOT NULL,              -- 中文主词（展示主字段）
  category   TEXT NOT NULL,              -- general|character|copyright|artist|meta
  popularity INTEGER,                    -- 生态热度（pixiv posts / danbooru post_count）
  nsfw       INTEGER NOT NULL DEFAULT 0, -- 0=安全 1=敏感
  extra_json TEXT,                       -- 原始分类文本、双语热度、wiki 摘要等
  created_at TEXT NOT NULL,
  UNIQUE (source, source_key)
);
CREATE INDEX idx_dict_entries_zh ON tag_dict_entries(zh);
CREATE INDEX idx_dict_entries_popularity ON tag_dict_entries(popularity DESC);

-- 翻译：一词条多语言、多值（同语言内 primary/alt）
CREATE TABLE tag_dict_translations (
  entry_id TEXT NOT NULL,
  lang     TEXT NOT NULL,                -- zh|ja|en
  value    TEXT NOT NULL,
  kind     TEXT NOT NULL DEFAULT 'alt',  -- primary|alt
  FOREIGN KEY (entry_id) REFERENCES tag_dict_entries(id)
);
CREATE INDEX idx_dict_translations_entry ON tag_dict_translations(entry_id);
CREATE INDEX idx_dict_translations_value ON tag_dict_translations(lang, value);

-- 别名：俗称/简称/罗马音/旧称/常见错拼，仅用于检索命中
CREATE TABLE tag_dict_aliases (
  entry_id TEXT NOT NULL,
  lang     TEXT NOT NULL,                -- zh|ja|en
  value    TEXT NOT NULL,
  FOREIGN KEY (entry_id) REFERENCES tag_dict_entries(id)
);
CREATE INDEX idx_dict_aliases_value ON tag_dict_aliases(lang, value);
```

### 4.9 蓝图 `blueprints`（每仓库一份定义）

```sql
-- 仓库库迁移 repo/0006_blueprint.sql（**权威文本以该迁移文件为准**）
-- 整文档 JSON 存储，save = 整文档替换；is_default 每仓库唯一（D30）
-- 文档内 schema_version 为版本权威，本列必须同步写入（D52/版本迁移见 RFC 0007）
-- 层（D51）与浮层（D50）都在 blueprint_json 内部，不新增列/表
CREATE TABLE IF NOT EXISTS blueprints (
  id             TEXT PRIMARY KEY,
  repo_id        TEXT NOT NULL,
  name           TEXT NOT NULL,
  is_default     INTEGER NOT NULL DEFAULT 0,
  schema_version INTEGER NOT NULL DEFAULT 1, -- 默认值 1 属历史遗留（迁移 forward-only 不改）；
                                             -- 所有写库路径必须显式写当前版本，不得依赖默认值（D58）
  blueprint_json TEXT NOT NULL,             -- { schema_version, layers[], nodes[], edges[] }
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blueprints_repo ON blueprints(repo_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_blueprints_default
  ON blueprints(repo_id, is_default) WHERE is_default = 1;
```

## 5. 迁移策略

- 三库**共用同一个版本追踪机制**：`PRAGMA user_version`。执行器在 `crates/hp-db/src/migrate.rs`（读版本 → 每版一事务执行 → 同事务写回 `user_version`），对外只经 `hp_db::Db::apply_migrations` 调用：`crates/hp-repo/src/repo_db.rs`、`crates/hp-global/src/global_db.rs`、`crates/hp-dict/src/dict_db.rs`、`crates/hp-dict/src/tag_lib_db.rs` 各调一次（D185 起开库流程下沉到 `hp-db`，迁移清单仍留在各句柄里）。
  - **当前仓库库版本 = 20**（`0020` 为重置历史程序图标状态；`0019` 为 `program_ignores` 程序忽略清单；`0018` 为 `programs.scan_scope` 程序目录的内容范围（D263，2026-12-10）；`0017` 为 `programs` / `program_runs` 程序实体扩展表与运行明细（D262，2026-12-08）；`0016` 为 `files.index_only` 被排除子树的「仅索引」标记（D164）；`0015` 为 `files.width` / `files.height` 图片显示宽高（可空、可回填，缺陷 0043）；`0014` 为 `source_exclusion` 媒体源子目录排除表（软排除，与卸载同形但可还原，D149）；`0013` 为 `albums.sort_order` 同级排序位 + `idx_albums_repo_order`（拖拽排序，D132）；`0012` 为相册同步镜像身份列 + `album_sync_exclusion`（同步相册镜像树、只增不删、位置与源一致，D129）；`0011` 为 `reader_annotations` 阅读批注表（书签 / 笔记 / 高亮，D113）；`0010` 为 `file_marks` 一对多标记表 + 存量搬迁；`0009` 为 `file_covers` 表；`0008` 为 `files.subtype` 列（**已废弃**）；`0007` 为 `album_member(file_id)` 索引；读 `repo_db.rs`）。
  - **当前全局配置库版本 = 5**（`global/0001_init` … `global/0005_layout_presets`，见 `crates/hp-global/src/global_db.rs:16`-`21` 的五个 `include_str!`；0005 建 `layout_presets` / `layout_bindings` 并折算 `panel_layouts`）；全局库内**没有**镜像表（没有 `global_meta`）。
  - **当前词库版本 = 1**（`dict_db.rs:19`）；`dict_meta`（`dict/0001:6-9`）是数据元信息 K/V，**不是** schema 版本。
- **`repo_meta.schema_version` 是**镜像键**，每次打开仓库库都按权威值回写**（2026-09 修复缺陷 0006）：`repo_db.rs` 的 `sync_schema_version_meta` 在 `open_inner` 的汇总点（`apply_migrations` 与蓝图文档迁移之后）执行，**新建与打开两条路径共用这一处**，因此升级过的库不再与 `user_version` 分叉。回写**不能**下沉到迁移执行器（`crates/hp-db/src/migrate.rs`）：那个执行器由四个库共用，且只有仓库库**有** `repo_meta`。**版本判断一律以 `PRAGMA user_version` 为准**，不要读镜像键（该键仍无读取方）。
- 每个仓库库打开时都会 `busy_timeout = 5s`：**扫描与完全卸载各用一条独立连接**（不占用主连接锁，避免长任务把界面命令堵住），双连接在 WAL 下并存需要这个等待窗口。
- **开库 pragma 的单一真值在 `crates/hp-db/src/lib.rs` 的 `PragmaSet`**（D185）：`REPO` = WAL + `busy_timeout = 5s` + 外键；`GLOBAL` / `DICT` = WAL + 外键（**无** `busy_timeout`）；`TAGLIB_READONLY` = 只开外键（数据包只读，不切 WAL）。关库检查点 `PRAGMA wal_checkpoint(TRUNCATE)` 也只在 `Db::checkpoint_close` 里出现。四个库的这处差异是**现状契约**，`tools/check-db-boundary.mjs`（9 条断言）断言 `pragma_update` / `busy_timeout` / `wal_checkpoint` / `journal_mode` 不得出现在 `crates/hp-db/src/` 之外，并顺带钉住 `hp-store` 已被删除且无人再依赖、`hp-pathrule` 不沾 SQLite。
- 每次启动比对并顺序应用未执行的迁移；迁移脚本**随所属 crate 走**、按库分目录存放、按 `0001_xxx.sql` 编号：仓库库在 `crates/hp-repo/migrations/repo/`（D186，16 份）、全局库在 `crates/hp-global/migrations/global/`（D187，5 份）、词库与四库单库在 `crates/hp-dict/migrations/` 的 `dict/`、**`dict_lib/`**（D188，2 份）。`tools/check-db-boundary.mjs` 断言这四个目录都存在、且各自版本号从 0001 起连续——迁移清单被搬走或复制一份都会红。
  - `dict/` 是 RFC 0006 旧词库（保留作对照与回退，forward-only）。
  - **`dict_lib/0001_init.sql` 是 RFC 0008 四库的权威 DDL**（已实施），同时被数据管线（`tools/tagdict/*.py` 读取该文件作为唯一 schema 源）与 Rust 侧（`TagLibDb::open` 的迁移）使用。**改动四库 schema 必须追加新迁移文件，不要改 0001**。
- 每个迁移在事务中执行；失败则回滚并阻止打开仓库，提示备份/导出策略。
- 不允许修改已发布的迁移文件；新增需求一律追加新迁移。
- **JSON 内结构的演进不走 SQL 迁移**：如蓝图文档 schema v1→v2（D52）必须先改 `validate` 的版本闸门、再做 Rust 侧一次性回填（遍历 `blueprints` / `blueprint_templates`，迁移后回写 `blueprint_json` 并同步 `schema_version` 列）。

## 6. 实现期开放点（非架构决策）

- 内容哈希算法最终取值（BLAKE3 / SHA-256）；`content_hash_algo` 已预留字段。
- 感知哈希算法（pHash / dHash / aHash / 多算法并存）；视频首帧哈希复用图像算法（D12）。
- 密钥/AI token 的存储方式（Windows Credential Manager 或其他）。
- 仓库库文件命名与默认存放位置。
- `filter_json` 的具体 DSL 范围。
- `undo_json` 的撤销范围与交互方式。
- 缩略图缓存位置与清理策略（缓存不属于核心 schema，另行处理）。
- 后续新增媒体类型枚举值时的迁移方式（`media_type` 已存文本、**没有 CHECK 约束**，扩展无需改列结构，仅需数据回填规则）。**已落地两例**：`text`（2026-10，迁移 `repo/0008` 只加 `subtype` 列，`media_type` 取值本身不需要迁移）；**`pdf`（2026-10-11 / D110）——这一例连迁移都不需要**：`media_type` 是裸 TEXT 列、没有 CHECK 约束，新增取值只是扫描器扩展名表加一行 + 默认标记表加一条，**不动任何列结构、不加迁移文件**。这正是第 6 节"后续新增媒体类型枚举值无需改列结构"这条开放点的第二次落地，也说明该口径是可复用的。

## 2026-12 新增迁移（global/0007、repo/0022、repo/0023）

- **全局库 `0007_default_layout_protection.sql`**：将 `媒体-测试` 及旧seeded默认布局规范命名为 `默认`，置 `origin = 'seeded'`，只读保护禁止用户直接修改/删除/重命名。
- **仓库库 `0022_default_blueprint_origin.sql`**：为 `blueprints` 表新增 `origin TEXT NOT NULL DEFAULT 'user'`，并将旧seeded默认蓝图规范为 `默认` / `origin = 'seeded'`。
- **仓库库 `0023_work_profiles.sql`**：新增 `work_profiles`（作品显示名/简介覆盖）、`reading_sessions`（阅读进度与时长历史，含 `(file_id, ended_at DESC)` 索引）、`file_mark_dismissed`（自动标记取消记忆，防重扫复活）。三张表均已登记至 `crates/hp-repo/src/purge_repo.rs`。
- **仓库库 `0024_file_favorites.sql`**：新增 `file_favorites`（`file_id PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE`, `created_at NOT NULL`，含 `idx_file_favorites_created_at` 索引），作为与评分/标记/标签正交的独立收藏集合，供「音乐预览」与「音乐播放器」共享。已登记至 `crates/hp-repo/src/purge_repo.rs`。
- **仓库库 `0025_perf_indexes.sql`**：只增不改表结构的 8 条高频查询复合/覆盖索引（`idx_files_query_order`、`idx_file_tags_tag`、`idx_file_auto_tags_tag`、`idx_albums_parent`、`idx_album_member_page`、`idx_album_sync_exclusion_file`、`idx_program_runs_started`、`idx_reader_annotations_created`）。
