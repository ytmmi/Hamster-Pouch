-- 仓库库迁移 0017：程序实体扩展表（`programs`）与运行明细表（`program_runs`）。
-- forward-only：本文件发布后禁止修改。
--
-- 背景（2026-12-08 用户裁决，D262；见 docs/roadmap/program-panels-plan.md §5）：
-- 「程序」是**文件夹级实体**（一个绿色版程序 = 一个目录），而既有索引是**文件级**的。
-- 采用的建模是「`files` 代表行 + `programs` 扩展表」：
--   * 程序根目录在 `files` 里有**一条**行（`media_type = 'program'`）；
--   * 程序专属字段落在本迁移新建的 `programs` 表，外键 `file_id` → `files(id)`。
-- 这样 `file.query` / `album_member` / `file_tags` / `file_marks` / 蓝图类目 / 相册属性
-- **全部照旧可用**（它们都按 `files.id` 关联），而 `files` 不被程序字段污染。
--
-- `files.media_type` 是**裸 TEXT、无 CHECK 约束**（`0001_init.sql` 如此，`pdf` 那次
-- 就没要迁移），因此 `'program'` 这个新取值**不需要**改 `files` 表。
--
-- 程序行的 `files` 列口径（与文本 / PDF 同一档"不产出视觉派生"，另加两条）：
--   content_hash = NULL  —— **绝不**对目录算内容哈希：单个游戏目录可达 GB 级（规划 §3.2 ⑦），
--                           那会把整个目录读一遍；图标缓存与运行统计一律按**程序标识**
--                           （`file_id`）而不是内容哈希寻址。
--   thumb_status = 0     —— 程序图标**不走**缩略图状态机（见下面 `icon_status` 的说明）。
--   width / height / perceptual_hash / media_info_json = NULL。
--   size / mtime         —— 目录自身的（非递归），只当"变没变"的弱信号。

-- ───────────────────────── 程序扩展表 ─────────────────────────
--
-- 与 `files` 的关系是 1:1（`files.media_type = 'program'` 的行至多一条 `programs` 行），
-- 但**不是**所有程序行都必须有扩展行——缺扩展行时按"只登记、未配置"降级显示。
-- 这样"确认了程序但还没设主 exe"是**合法状态**，而不是坏数据。
CREATE TABLE programs (
  file_id           TEXT PRIMARY KEY,           -- = files.id（程序根目录的代表行）

  -- 主 exe：**相对程序根**的路径（如 "Game.exe" 或 "Bin/Win64/Game-Win64-Shipping.exe"）。
  -- 可空 = 尚未确定，面板显示"未设置启动文件"并给候选，**不猜**。
  -- 存相对路径而不是绝对路径：源被重新定位 / 整个源整夹搬走后仍然有效
  -- （与 `file_covers` 只存裸文件名是同一条理由）。
  -- 安全边界（D262 / 规划 §13.1 ②）：`program.launch` **只**启动这一列里的值，
  -- 前端永远不能传入任意路径。
  exe_relative_path TEXT,

  -- 备用启动项（同名不同用途的 exe，如 Game_CN.exe / Game_JP.exe，规划 §3.2 ②）。
  -- JSON 数组，元素形如 {"path": "...", "label": "..."}；主 exe 恒为第一项。
  alt_launches_json TEXT,

  -- 版本 / 简介：用户可编辑的展示字段。版本另有一个"从目录名抽出"的派生值存在
  -- `version_source` 里，用于"用户没改过时跟随目录名"（口径见规划 §8.3）。
  version           TEXT,
  -- 'manual' | 'dirname' | NULL：版本是从哪来的。
  -- 存在的**唯一**目的是"用户手填过一次之后就不再被目录名覆盖"——
  -- 与扫描补默认标记的口径一致：用户的判定权不被自动逻辑打回。
  version_source    TEXT,

  -- 显示名：可空 = 用目录名（`files.relative_path` 的末段）。
  -- 之所以必须有这一列：规划 §8.3 写着"程序名可被显示名覆盖"，而 `program.register`
  -- 也带着 `name?` 参数——没有落点就成了空话。用例：用户把
  -- `The Shimmering Horizon and Cursed Blacksmith` 显示成 `苍魔锻造`。
  display_name      TEXT,

  description       TEXT,                       -- 简介（长文本，可空）

  -- 封面：用户指定 / 从目录里找到的图片，以**裸文件名**存（同 `file_covers` 口径）。
  cover_file_name   TEXT,

  -- 图标的缓存状态：0 = 未生成，1 = 已生成，-1 = 生成失败。
  -- **不是** `files.thumb_status`：那一列管的是"媒体缩略图"，两者失效原因不同
  -- （媒体缩略图按内容哈希失效，程序图标按登记状态失效）。
  -- -1 表示"试过了、失败了"，不重复尝试（除非用户点"刷新图标"，规划 §13.2）。
  icon_status       INTEGER NOT NULL DEFAULT 0,

  -- 运行统计。冗余列是为了列表页**零聚合查询**；
  -- 明细在 `program_runs`，这里只是它的一张快照，任何时候都可以由明细重算。
  launch_count      INTEGER NOT NULL DEFAULT 0,
  total_run_seconds INTEGER NOT NULL DEFAULT 0,
  last_launched_at  TEXT,

  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
);

-- ───────────────────────── 运行明细表 ─────────────────────────
--
-- 每次启动一行。"ended_at 为空" = 会话**未结算**（应用被强杀 / 进程还在跑）。
-- 读侧按下面两条口径处理，**不得**把它算成 0 秒：
--   * 进程退出后由后台线程 `child.wait()` 返回时写 `ended_at` + `seconds`；
--   * 应用退出时子进程仍在跑的，结算到**应用退出那一刻**；
--   * 应用被强杀（根本没有机会结算）的，**下次启动时**发现上一行未结算 →
--     按该程序"已记录到的最长会话"估一个值写入 `seconds`，并置 `estimated = 1`
--     （2026-12-08 用户裁决 6：按最长已记录会话估值，而不是结算到下次启动时刻——
--     后者会把"关机后隔三天再打开"变成一条 72 小时的会话，把统计彻底污染）。
CREATE TABLE program_runs (
  id         TEXT PRIMARY KEY,
  file_id    TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at   TEXT,
  seconds    INTEGER,
  -- 1 = 这个秒数是**估算**的（会话没结算，按该程序最长实测会话估）。
  -- 不加这一位，估值与实测就混在同一列里，用户看到的"累计 3.5 小时"分不清
  -- 哪部分是量出来的。界面以 `≈` 前缀区分（规划 §5.3）。
  -- 边界（如实登记）：估值**恒不超过**该程序的最长实测会话，这个上界是刻意的；
  -- 一条已结算会话都没有时（首次启动就被强杀）回落为 0 并同样标 1。
  estimated  INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
);

-- 某个程序的运行历史按时间倒序取（`program.runStats` 的"最近 N 次"）；
-- 也是"求最长已结算会话"与"累计时长重算"这两条聚合的索引。
CREATE INDEX idx_program_runs_file ON program_runs(file_id, started_at);
