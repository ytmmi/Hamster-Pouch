# 仓鼠颊文件架构草案

状态：正式草案。本文记录已经由用户确认的方向；实现期开放点不得反向修改这些决策。

## 已确认约束

- 产品：Windows 本地资源管理软件，第一阶段围绕图像 + 视频管理（音频自 2026-10-17 / D115 起**与图片/视频同档入库**：内容哈希 + ffprobe 元数据 + 后端波形图；此前是 D11 占位行。未知类型不索引，见 D11）。
- 技术栈：Tauri + React + TypeScript。
- Rust 侧：Cargo workspace 多 crate。
- 顶层结构：前后端 workspace 分离。
- 数据库：全局配置库 + 每仓库一个 SQLite 文件。
- 前端包管理器：pnpm workspace。
- `packages/shared-types` 由 Rust 类型生成。
- UI 面板布局是**应用级预设**（`layout_presets`），仓库通过 `layout_bindings` 可选覆盖；解析链 = 仓库绑定 → 应用级默认 → 代码内建形状（RFC 0011 / D151）。
- 插件形态：混合插件系统；AI 打标默认外部进程，3D 模型预览等性能敏感能力可使用动态库；插件可通过 git 安装，且存在系统插件。
- 文件规则：
  - 代码单文件禁止超过 1200 行。
  - 文件职责单一。
  - 禁止在内部嵌套实现无关职责。
  - 按功能分类，不允许大量代码文件堆在同一个文件夹。
  - 文档不受 1200 行限制，但应保持可检索、可分段维护。
- 依赖与构建链本地化（D20）：所有依赖、包、构建链凡是能部署在项目内的一律项目内化；确实无法项目内化的必须告知用户。

## 文件组织原则（强制）

本节是"职责单一 / 按功能分类"的**可执行判据**；AI 编码协作者与 code review 都必须遵守，不得以"文件没超 1200 行"为由跳过。

### 1. 单文件单一职责

- 一个文件只服务**一个功能域**（一个实体、一个仓储、一类命令、一个面板，或一个横切关注点）。
- 判据：能用一句不含"和 / 以及 / 与"的话描述该文件职责。若必须并列多个域（如"tag 和评分和色彩和文件操作"），**必须拆分**。
- 禁止把无关职责塞进同一文件的内部模块、内部 `mod` 或深层闭包来规避拆分。

### 2. 按功能分文件夹（判据：同级是否杂乱，而非数量）

- 是否需要分子目录，取决于**同级文件的职责是否杂乱、能否一眼归类**，**与文件数量无关**。
  - 若同目录文件已按清晰维度命名且内聚（如 `panels/` 下都是 `XxxPanel`、`shared/api/` 下都是按域拆分的 API 封装），**即使数量较多也不拆**——按数量强行分层只会制造无谓层级。
  - 只有当同目录**混放了不同职责、命名无规律、难以归类**时，才建子目录归类。
- 分层优先按**领域**（`repo` / `global`、`album` / `file` / `media`），其次按**角色**（`commands` / `core` / `shared` / `panels`）。
- **禁止**把无关职责的文件平铺在同一目录（例如把命令、类型、组件、工具混在一个 `src/` 根）。
- 新文件必须落入职责相符的目录；没有合适目录时先建目录，再落文件。

### 3. 落地下限（当前结构示例）

```text
crates/hp-db/src/     # SQLite 连接骨架（D185）：四个库共用，不含 schema / SQL / 迁移清单
  lib.rs              # PragmaSet（REPO / GLOBAL / DICT / TAGLIB_READONLY）+ Db（open / open_readonly / apply_migrations / user_version / checkpoint_close）
  migrate.rs          # 共享前向迁移执行器（PRAGMA user_version，每版一事务）
  util.rs             # store_err / now_iso（转调 hp_core::time::now_iso，D214）/ uuid / require_nonempty
crates/hp-repo/src/   # 仓库库（每仓库一个 SQLite 文件）：表结构、迁移清单与领域仓储（D186 从 hp-store 拆出）
  lib.rs              # 模块声明 + 公开项（`hp_repo::RepoDb` 等直接可见；D188 起没有中间门面）
  repo_db.rs          # 连接 / 迁移 / schema 版本
  source_repo.rs      file_repo.rs   album_repo.rs
  tag_repo.rs         tag_relation_repo.rs  tag_tree.rs
  rating_repo.rs      color_repo.rs
  cover_repo.rs       # 文件**封面覆盖**（用户自设的颜色 / 图片，迁移 0009；批量取 + 取值校验）
  ops_repo.rs         ai_undo_repo.rs
  blueprint_repo.rs   # 蓝图（整文档 JSON，RFC 0007；写库前归一化 schema 版本 + 打开时一次性迁移回写）
  source_tree.rs      source_exclusion_repo.rs   annotation_repo.rs
  purge_repo.rs       # 卸载源的逐表清理清单（`DERIVED_TABLES`：**新增引用 files(id) 的表必须登记**）
  format_repo.rs      # 索引行的**数据格式归一**（D256）：mtime 形状 / 旧调色板缓存 / 废弃 subtype / 缩略图状态；
                      #   另有 `repo_meta.data_format_version` 的读写（策略在 hp-scanner 的 data_check，依赖方向不倒挂）
crates/hp-scanner/src/source_path.rs  # 媒体源**根目录的三态判定**（D258）：在线 / 路径被删除 / 源离线。
                       #   判据只有一条：**父目录还在不在**（`classify_source_root`）——启动检查、
                       #   扫描、界面点击三处共用这一份，缺一处就会让「路径被删」与「盘没插」重新混淆
crates/hp-repo/migrations/repo/  # 仓库库迁移 SQL（forward-only，0001_init … 0020_reset_program_icons.sql，当前版本 = 20）
crates/hp-global/src/ # 全局配置库（D187 从 hp-store 拆出）：仓库注册表、应用设置、面板布局、插件注册表
  lib.rs              # 模块声明 + 公开项（`hp_global::GlobalDb` 等直接可见；D188 起没有中间门面）
  global_db.rs        # 连接 / 迁移 / 仓库注册表 / 设置 / 面板布局（GlobalDb）
  plugin_repo.rs      # 插件注册表行
  blueprint_template_repo.rs  # 应用级共享的蓝图模板
crates/hp-global/migrations/global/  # 全局配置库迁移 SQL（0001_init … 0005_layout_presets.sql，当前版本 = 5）
crates/hp-pathrule/src/  # 纯路径规则（D187）：无 IO、无 SQLite、无序列化
  lib.rs              # is_excluded_path（前缀命中自己与全部后代）+ retain_visible_paths
crates/hp-dict/src/   # tag 词库（D188 从 hp-store 拆出）：独立 SQLite 文件，应用级共享（RFC 0006）
  lib.rs              # 模块声明 + 公开项（TagDictDb / TagLibDb / TagLibSet / MergeIndex）
  dict_db.rs          # 连接 / 迁移 / 多语言查询（TagDictDb，RFC 0006 旧形态，保留作对照与回退）
  tag_lib_db.rs       # 四库**单库句柄**：打开 / 元信息 / 只读查询 / 行映射（TagLibDb）
  tag_lib_write.rs    # 四库**用户库写入**：概念（名称·来源·库 3 字段）与库 2 关系
  tag_lib_set.rs      # 四库**聚合查询层**：用户库 > 扩展包 > 内置基底的统一视图（TagLibSet）
  tag_lib_merge.rs    # 多扩展包之间的**重复概念归并**（MergeIndex，D36.3）
crates/hp-dict/migrations/   # 迁移 SQL（forward-only，发布后禁止修改；权威文本在这些文件里）
  dict/               # tag 词库：0001_init.sql
  dict_lib/           # 四库单库句柄（TagLibDb）：0001_init.sql
                      # 迁移清单随 crate 走：仓库库在 hp-repo（D186）、全局库在 hp-global（D187）、
                      # 词库在 hp-dict（D188）——没有任何目录里装着别的库的 SQL，
                      # `check:db-boundary` 断言版本号各自从 0001 起连续。

# 集成测试不再集中在一个门面 crate（D188）：仓库库侧在 crates/hp-repo/tests/（含夹具
# default_blueprint.json 与 blueprint_factory/）、全局库侧在 crates/hp-global/tests/、词库侧在
# crates/hp-dict/tests/。

  main.rs             # 入口装配 + AppState（六个宿主级互斥量只经 commands/shared/ 的助手加锁，D194）。
                      #   **fn main() 第一行是 `--apply-update` 分流**（RFC 0012 决策 7）：早于 Tauri、
                      #   早于任何 data\ 读写——apply 模式碰到的目录可能正是别的版本铺的；
                      #   单实例 plugin 必须**第一个注册**（决策 9）；`.build().run(...)` 在
                      #   ExitRequested / Exit 上调用 shutdown::run
  shutdown.rs         # 退出前的有序收尾（D251 / 决策 9）：MCP → 源监听 → 兜底调度 → 任务取消 → 库。
                      #   先停对外可见的再停内部的：反过来会留一个窗口——库已关、MCP 还在收请求，
                      #   那些请求拿到的是 io 错误而不是干净的「服务已停止」。用 try_state 而非
                      #   state（退出路径不能 panic）；库的关闭走 commands::shared::close_all_databases，
                      #   不在退出路径上另开加锁点（check:db-boundary 守着）
  updater/            # 程序自更新（RFC 0012 / D152）——**判定→下载→落地**三段，逐段可单测：
    mod.rs            #   manifest 解析与逐项校验、下载地址白名单（https + github.com + 本仓
                      #   releases/download 前缀，**按字符串前缀判、不解析 URL**）、版本三段比较、
                      #   assets_rev 内容指纹、以及把它们收敛成**一条**决策的 decide()
    download.rs       #   Range 续传（.part 非空才带）、读停滞超时、退避重试、**对整个文件重算
                      #   sha256**（不复用流式中间值，否则续传必然算错）、进度节流、空间预检
    apply.rs          #   `--apply-update` 最小模式：等父进程 → 改名替换 → 看护 60 s → 失败自动
                      #   回滚。**只用 std**，不碰 crate::commands、不初始化 Tauri
  build.rs            # 构建脚本：经 `cargo:rustc-env` 注入 `HP_BUILD_TIME`（本地时间 `YYYY/MM/DD HH:MM:SS`，
                      #   先读同名环境变量以便 CI 固定时间戳，否则调 `powershell.exe Get-Date -Format`；
                      #   不用 `cmd` 的 `%DATE%`——随 locale 变形）与 `HP_BUILD_COMMIT`（`git rev-parse --short HEAD`），
                      #   两者取不到都写空串（`app_info.rs` 用 `option_env!` 读，界面显示「未知」）；
                      #   末行才是 `tauri_build::build()`。D140
  commands/           # Tauri 命令桥接（按领域拆分）
    shared/           # 共享类型与宿主级入口（D201 从单文件拆开，名字照旧从 commands::shared 再导出）
      events.rs       #   事件唯一发送口 EmitHp + 逻辑名→线上名 wire_event + 诊断日志 diag_log
      response.rs     #   D76 统一响应包装 ApiResponse / ApiError / api_from_hp / api_async
      paths.rs        #   数据目录、内置资源与外部二进制的定位（find_upwards 一族、app_data_root / debug_log）
      taglib.rs       #   tag 词库装配与插件扩展挂载（build_tag_lib_set / attach_tag_lib_extensions）
      locks.rs        #   宿主级状态的唯一加锁入口（全局库 / schema 缓存 / 监督表 / AI 队列 / tag 库；全局库另走 `global_guard`，读写经 `with_global` / `with_global_mut` 在一次持锁内跑完，D195/D198）
      repo.rs         #   仓库句柄按 id 装卸 `take_open_repo_if` / `with_open_repo_mut`，取用经 `with_repo` / `with_repo_mut` 并在同一次持锁内校验 repoId（命令层 15 个文件全走这条路，D199/D200/D202）
      repo_blob.rs    #   仓库级 UI 文本项的唯一存放口（D213）：get_repo_blob / set_repo_blob 把 `{prefix}.{repoId}` 落进 `app_settings`，空白读回算未设置、写入 trim；interface_pages / panel_marks 只声明前缀，不再各自 ensure + 加锁
      files.rs        #   FileIndexRow → 前端列表项
      prelude.rs  mod.rs
    task_shell.rs     # 长任务外壳（D196）：登记 / 起线程 / panic 收敛 / 收尾只此一处，四个入口（scan /
                      #   unmount / reanalyze / backfill）只给出 body 与三态事件
    repo.rs  source.rs  album.rs
    tag.rs   rating.rs  color.rs
    file/               # 文件命令族（D217 起是目录，原单文件 1032 行按取图策略 / 长任务 / 库内读写三分）
      mod.rs            #   库内读写类命令（metadata / query / path / rename / trash / setMarks / reverify）+ FileMetadataResult；
                        #   子模块以 pub(crate) 导出，start_backfill 由 repo.rs 调用
      preview.rs        #   取图策略只有一份：generate_thumbnail / is_natively_renderable / should_serve_original +
                        #   thumb.get / preview.get（白名单与原图回退三条判据只在这里）
      task.rs           #   两条长任务：file.reanalyze 与 file.backfill 只给 task_shell 的 body 与三态事件；
                        #   `#[tauri::command]` 生成的 __cmd__* 只在本模块，main.rs 必须写 commands::file::task::*
    layout.rs           # 布局预设与仓库绑定（RFC 0011）：12 个命令全走 `with_global` / `with_global_mut`，导出落盘在锁外（D198）
    plugin.rs           # 插件包：列出 / 发现 / 安装（本地与随包）/ 版本与回滚
    plugin_lifecycle.rs # 插件按仓库启用 / 禁用 / 状态 / 加载（含 plugin.changed|loaded 发射点）
    plugin_contributions.rs # 三张注册表的插件注册视图（plugin.contributions）
    plugin_control_channel.rs # 控件通道地基（归属校验 / 受监督调用 / plugin.error）+ panelSchema / validateControl
    plugin_control_event.rs   # 控件事件回传链（plugin.controlEvent，控件标准第 6 节 / D63）
    plugin_catalog.rs   # 「扩展」菜单的已安装插件目录（plugin.catalog：每插件一行、面板内嵌，按 stateless 归组）
    plugin_panel_data.rs # 面板 bind 的受控取数通道（plugin.panelData）
    blueprint.rs        # 蓝图命令桥接（含 blueprint.changed 广播）
    interface_pages.rs  # 界面页分组结构桥接（2026-10-26，D124）：只有 interfacePages.get / .set
                        #   两条，整包 JSON 字符串存 `app_settings` 的 `interfacePages.<repoId>`；
                        #   **不新增库表**——分组是用户导航状态，不参与蓝图校验；取库只经
                        #   `shared/repo_blob.rs`（D213，空串/trim/空白三条口径只在那里定）
    panel_marks.rs      # 源 / 相册面板「添加标记」的状态桥接（2026-11-01，D134）：只有
                        #   panelMarks.get / .set 两条，整包 JSON 字符串存 `app_settings` 的
                        #   `panelMarks.<repoId>`；**不新增库表、也不写 `file_marks`**——面板标记
                        #   的对象可以是相册 id 或源目录 key，不是文件。语义（自定义标记
                        #   `custom:<名称>`、目标键、版本闸门）全在前端 `shared/panelMarks.ts`，
                        #   桥接层不解析内容；取库只经 `shared/repo_blob.rs`（D213）
    book/               # 图书桥接（2026-11-14 拆分 D181，2026-11-15 收轮 D203）：mod.rs（book.meta /
                        #   book.content 两个命令 + 共享导入）、cache.rs（元数据磁盘缓存 + 原子写）、
                        #   paging.rs（txt/md/epub/pdf 正文分页与块转换）、cover.rs（book.cover* 封面覆盖 +
                        #   图片落盘清理）、source.rs（三个图书命令共用的取数前置：resolve_book_source 的
                        #   "文件不存在 / 非书 / 无内容哈希"三条口径 + run_book_io 的线程异常形状）、
                        #   toc.rs（图书阅读器一侧的 book.toc 目录，2026-10-16 D113：EPUB nav/NCX、txt
                        #   小说章节规则、md 标题；PDF 无目录。**目录结果按内容哈希落盘缓存**
                        #   （2026-10-19 / D116-R4）：`<hash>.booktoc.json`，记录自带 `TOC_CACHE_RULE`
                        #   版本号，标题识别规则一变旧缓存自动作废；只缓存"有内容"的结果（空目录 +
                        #   无总字数更像读取失败，落盘会把偶发失败固化）。**不再有"整本正文解码 +
                        #   单本缓存"**——D116-R3 已删除该路径（用户实测内存 5 GB+ 卡死），正文改走
                        #   hp-book 的流式窗口读。D203 从 commands/ 顶层收进 book/：它在外面却反过来被
                        #   book/mod.rs 依赖（ReaderCtx），且三个命令各抄一份取数口径）
    reader.rs           # 阅读批注桥接（reader.annotations / addAnnotation / deleteAnnotation，
                        #   2026-10-16，D113）。**与 book.* 分开命名**：book.* 是"从**文件**里读出
                        #   内容属性"（只认 file_id、不写任何东西），批注是"**读者**留下的东西"
                        #   （写库、按仓库隔离、同一本书换个副本不跟过去）。位置游标与 book.content
                        #   同语义，桥接层不做数值校验（越界由 book.content 兜底）
    ai.rs fsops.rs      # AI 打标桥接 / 文件操作桥接
    update.rs           # 程序自更新的四条命令（2026-11-26，RFC 0012 / D152）：update.check /
                        #   update.status / update.download / update.apply / update.rollback。
                        #   **参数里没有任何地址**——manifest 地址、主机白名单、sha256 来源全在
                        #   Rust（决策 5：csp 为 null，前端一旦能传 url+sha256，校验就形同虚设）；
                        #   本地资产指纹的实时扫描（复算而非信随包文件）与下载前的 25 MB 空间预检也在这里
    mcp.rs              # 内置 MCP 服务桥接（2026-10-24，D119）：只有 mcp.status / mcp.reload
                        #   两条命令——**启停由设置项 `mcp.enabled` 单一决定**，不另开开关
    app_info.rs         # 「关于」页的运行时事实（2026-11-05，D140）：app.info（版本 = `env!("CARGO_PKG_VERSION")`、
                        #   构建时间 / 提交哈希由 `build.rs` 经 `cargo:rustc-env` 注入、许可证、仓库地址）
                        #   + app.openUrl（**只放行 `https://github.com/` 前缀**——URL 会进 `cmd /C start`，
                        #   收成一个常量前缀既防注入，也保证它不会变成"打开任意本地文件"的通道；
                        #   走 `hp_media::hidden_command` 以免 GUI 子系统闪控制台窗口）。
                        #   **构建期事实不进设置注册表**：用户既不能写也不该写，`setting.reset`
                        #   把版本号"恢复默认"语义荒谬

  mcp/                  # 内置 MCP 服务（2026-10-24，D119）：本机 HTTP + JSON-RPC 2.0
    mod.rs              # 生命周期 McpRuntime：读设置 → 幂等 apply（配置没变不重启）→ 起停；
                        #   token 落 `data/system/mcp.token`；**默认关闭、只绑 127.0.0.1**
    jsonrpc.rs          # JSON-RPC 2.0 类型与错误码（-32700 / -32600 / -32601 / -32602 / -32603）
    protocol.rs         # MCP 方法分发：initialize / ping / tools.list / tools.call；
                        #   通知（无 id）不回包；**业务失败走 isError 而不是协议错误**
    tools.rs            # 工具聚合注册表（12 个域模块，先只读后写）、统一参数提取与分发入口
    tools_tests.rs      # MCP 工具表唯一性、schema 自洽、写标记与参数助手单测
    repo_source_tools.rs # 仓库、媒体源、任务、设置、界面页、面板标记与应用信息工具
    file_color_tools.rs # 文件查询/变更（含 8 种 MediaType）、标记、评分与主色板工具
    album_tag_tools.rs  # 相册、标签树、标签关系与标签词典工具
    book_tools.rs       # 图书元信息/目录/正文/检索/封面与阅读批注工具
    work_tools.rs       # 漫画列表/元信息/页/封面与作品档案/阅读记录/相关推荐工具
    music_tools.rs      # 音乐收藏/元数据/封面、音视频旁挂取料与实时播放控制工具
    program_tools.rs    # 程序列表/档案/候选/按需扫描/导入/封面/启动/定位工具
    stats_plugin_tools.rs # 数据统计、插件管理、Python 运行时与 AI 打标任务工具
    player_tools.rs     # 视频播放器轨道探测/流会话/字幕/抽帧与实时播放控制工具
    ui_tools.rs         # 实时 UI 控制工具（panel_focus / viewer_open / book_reader_open / manga_reader_open）
    blueprint_tools.rs  # 蓝图增删改查、校验、模板安装、导出与当前层工具
    layout_tools.rs     # 布局预设增删改查、导入导出、仓库绑定与 layout.changed 广播
    http.rs             # 手写 HTTP/1.1 + SSE 传输（单端点 /mcp + 免鉴权 /health）。
                        #   **不引入 axum/hyper**（D119 ③）：std TcpListener + 每连接一线程，
                        #   非阻塞 accept + 20ms 轮询 + 15s 读写超时，请求体上限 8 MiB。
                        #   `Handler` trait 把传输层与 Tauri 解耦，端到端用例才测得到
                        #   "头部与请求体同包"这类只在真 socket 上现形的问题
  media_server/         # 本地 HTTP CORS 媒体流服务（127.0.0.1:0 + 随机 token，纯 std TcpListener）
    mod.rs              # MediaServer / MediaRegistry 生命周期、文件/字体/字幕/PGS PNG 注册与按 client_id 清理 FFmpeg 子进程
    http.rs             # HTTP 请求解析、token 鉴权与 CORS 响应头（供 `<video crossOrigin="anonymous">` 与 Web Audio API 使用）
    stream.rs           # 206 Range 直通、FFmpeg 零拷贝 fMP4 转封装（含 `-tag:v hvc1`、音轨映射与负向 `-itsoffset`）及硬解转码兜底
  commands/player_video.rs # 播放器视频增强命令桥接（player.probeTracks / openSession / closeSession / loadSubtitle / saveFrame / captureFrame）

apps/desktop/src/app_ui/
  core/               # 应用装配 / 上下文 / 面板注册表 / 单面板宿主 / 蓝图求值引擎
    blueprintEngine.ts  # 蓝图求值（解析层校验 + 事件→fires/guards→动作序列；**子类优先**：类目链路排除已被子类认领的细分；
                        #   D102/D137 起标记是「对象的可选限制条件」——`mark` 分支两段式：
                        #   target.marks 含该标记 **且** 递归回父对象的类目/scope 判定，标记不改变对象性质）
    panelRegistry.tsx   # **面板注册表 → dockview 组件表**（`PANEL_DEFS` / `DOCK_COMPONENTS`；
                        #   RFC 0010 决策 4 要接入插件面板的动态注册路径）
    settingChangeStore.ts # 设置变更的**同窗口**广播（「全部设置」写完即通知面板；
                        #   跨窗口仍走后端 `setting.changed` 事件）
    mediaSortStore.ts   # 媒体预览**排序会话覆盖**的跨面板 store（D144 / 缺陷 0039）：
                        #   只存覆盖不存缺省（缺省由各面板经 usePanelSettingValue 读同一批键），
                        #   媒体预览与图像查看器胶片栏消费同一份；模块加载即订阅
                        #   settingChangeStore——「全部设置」显式改排序即放弃覆盖，
                        #   不依赖哪个面板恰好挂载着
    panelMarksStore.ts  # 仓库级集合标记状态的**模块级 store**（D207；v3 起 `custom` 仓库级共享）
    albumStore.ts       # 相册列表模块级共享 store（D277：供媒体/程序/档案计算相册父链继承标记，基于 `createStore`）
                        #   两个面板共用同一份整包状态（落库值是一整个仓库的 JSON，各持一份
                        #   整包写回会抹掉对方 scope 的标记），订阅表交给 `core/createStore`；
                        #   读写失败口径（读失败当没设置过、写失败报状态栏不弹框）随 store 一起搬来，
                        #   视图文件只剩渲染与接线
    pluginRegistryHost.ts # 插件注册表**宿主侧登记**（RFC 0010 决策 3/4/5/7）：把 `plugin.contributions`
                        #   的三项重建/注销进三张注册表（幂等；失败不抛，注册项缺席 = 蓝图按
                        #   "未接通"处理）；形状翻译在 `pluginContributionsMap.ts`
    pluginContributionsMap.ts # 贡献点 → 注册表项的**纯映射**（D221 从 `pluginRegistryHost.ts` 拆出）：
                        #   不碰注册表、不调 IPC，因此门禁能用真实线上样本直接驱动；两层命名
                        #   （桥接层驼峰 / 内嵌插件声明蛇形）的出处写在文件头，别再"统一"掉
    playerPlayStore.ts  # 媒体播放器的**播放请求通道**（`requestPlayerPlay` / `subscribePlayerPlay`）：
                        #   蓝图双击视频只投递"播放哪个文件"，由面板解析路径并播放——
                        #   宿主不持有播放状态，也就没有"面板还没挂载"的时序竞争
    musicPlayStore.ts   # 音乐播放器的**播放请求通道**（`requestMusicPlay` / `subscribeMusicPlay`，
    favoriteStore.ts    # 仓库级文件收藏状态通道（`file_favorites`，迁移 0024；`createStore`）
    musicQueueStore.ts  # 音乐预览 → 音乐播放器可见队列同步通道（`createStore`）
    musicPlaybackStateStore.ts # 音乐播放器当前播放态广播通道（供 `musicpreview` 播放角标）
                        #   2026-11-13 / D166）：与 `playerPlayStore` 刻意分开——音频与视频
                        #   是两个面板、两条通道，同时开着也不会互相抢 `src`
    InterfacePageBar.tsx  # 垂直「界面页」标签条（D124 / D124-R2 / D124-R3 / D124-R4 / D124-R5）：界面（= 蓝图层）
                        #   导航 + 页面组。收起是工作区里 12px 的**真实占位列**（与面板同层、不覆盖内容），
                        #   指针移入才把 200px 面板**绝对定位**滑出到面板之上（展开态才脱离布局）。
                        #   交互对齐 Edge：界面上下**拖拽排序**、拖到组上即入组；点击组头展开/折叠；
                        #   「+」是标签/组队列的**末尾一项**（D124-R4 ③，不是面板底部固定条）。
                        #   右键弹窗（D124-R4 ①）：界面标签与页面组**共用同一形态** = 组名输入框 +
                        #   8 色圆点色带（未分组时输入框即"要新建的组"名），操作项分别为
                        #   「在组中新建标签页 / 取消组合」与「新建页面组 / 移出页面组 / 加入已有组」；
                        #   两个弹窗的**末项都是危险色删除**（D124-R5）：组菜单「删除页面组」（只删组、
                        #   界面回到「未分组」）、界面菜单「删除界面」（删蓝图的一层，只剩一层时置灰）；
                        #   「移动到新窗口」按用户口径**不出现**（无对应语义）。
                        #   色条跟着标签走（D124-R4 ④）：组内界面标签左侧带该组色条、组名文字染色。
                        #   **不是** dockview 面板标签——标签数量由蓝图决定、不可在此关闭
    useInterfacePages.ts  # 界面页标签条的控制器（D124）：层列表/当前层现取蓝图运行时并订阅其
                        #   广播，分组结构按仓库读写 `interfacePages.<repoId>`，切界面复用 `switchLayer`；
                        #   `createGroupWithPage(layerKey, name, colorIndex?)` 把"建组 + 上色 + 入组"合成
                        #   一次落库（Edge 的 Add tab to new group）；拖拽排序/入组各由**一次**状态变更
                        #   表达（dropOnPage / dropOnGroup / dropToUngrouped），顺序与组色仍落前端设置，
                        #   不写蓝图。两个删除动作都要 askConfirm 一次（D124-R5）：删除页面组只动
                        #   前端分组结构（无损），删除界面则写蓝图 + removePage 清残留（不可撤销）
    interfacePageCreate.ts # 新建界面 = 给**生效蓝图加一层**（D124-R3）：标签恒等于层，只在前端凭空
                        #   加标签会在运行时对账时被删掉
    interfacePageDelete.ts # 删除界面 = **删生效蓝图的一层**（D124-R5，D55 直接删、不是软删除）：
                        #   标签恒等于层，只在前端藏掉标签会在下一次对账后"复活"。至少保留一层
                        #   （removeLayer 的 last-layer），删的若是当前层则切到剩下的第一个界面
    interfacePageBlueprint.ts # 新建/删除界面共用的写蓝图管道：resolveInterfacePageTarget
                        #   （生效蓝图 id 或仓库默认蓝图）+ saveInterfacePageBlueprint
                        #   （normalizeLayersForSave → blueprintValidate → blueprintSave →
                        #   notifyBlueprintChangedLocally）。两条路径只差"改哪一步"，落库必须同一份
  settings/           # **「全部设置」系统界面**（RFC 0010 决策 7；应用级系统界面，不受蓝图引擎管辖）
    SettingsApp.tsx     # 左侧大类/二级 + 右侧分节设置 + 顶部搜索；浮层根 `role="dialog"` +
                        #   `aria-modal="true"`，层级 1150 与工作区 `inert` 见 D141——`styles.css` 的
                        #   `.settings-overlay` 那段注释是层级依据的**唯一出处**（其它地方只引用，不复述数字）
                        #   设置行的内部次序（标签 → 取值；取值区里「恢复默认」在控制件左边，D243）见
                        #   `docs/spec/settings-standard.md` 第 2 节规则 8，判据是 `pnpm check:settings-ui`
    settingsRegistry.ts # 设置注册表（宿主项 + 面板项 + 插件项；`kind` 只取控件输入类）
    McpServiceStatus.tsx # 「MCP」大类底部的服务状态块（D119）：运行状态 / 端点 / 令牌 /
                        #   工具数，端点与令牌可一键复制；`mcp_status` 命令的唯一界面消费点
    AboutPanel.tsx      # 「关于」大类的整块详情（D140；自更新部分 2026-11-26 按 RFC 0012 / D152 重写）：
                        #   两类内容——①**构建时事实**（版本 / 构建时间 / 提交哈希 / 许可证 / 链接，
                        #   走 `app.info`，**不进设置注册表**，因为用户既不能写也不该写）；
                        #   ②**自更新状态机**（决策 11）：idle → checking → (latest | outdated |
                        #   full-package-required | error)，下载期 downloading → ready → applying；
                        #   主按钮按状态切换（下载更新 / 重启并更新 / 去 GitHub 更新），migrations:true
                        #   时回滚被拒；恢复「已下载待安装」走 `update.status`（读缓存、不发请求）；
                        #   另有「上次更新未完成」一行（自动回滚后用户要知道原因）。排版与其它大类
                        #   一致（标题 + 横线 + 一行行值），**不套卡片**；图标直接 `import`
                        #   `src-tauri/icons/icon.ico`，不复制第二份二进制
    aboutUpdate.ts      # 更新状态的**纯逻辑**（可无 Tauri 断言）。RFC 0012 / D152 起分两半：
                        #   ① **保留**（决策 12）：`parseVersion` / `compareVersions` / `isNewerVersion`——
                        #      只比 x.y.z 三段、容忍 v 前缀与任意后缀、也容忍开发包的四段
                        #      `x.y.z.a-Alpha`（第四段是本地迭代号，线上没有对应产物，D230）；
                        #   ② **新增**（决策 11）：`phaseFromStatus` / `downloadPercent` / `canRollback` /
                        #      `primaryAction` 四个纯函数，把状态机判据从 JSX 里拿出来，门禁可直接断言
                        #      （`pnpm check:update-ui`，含「未知 state 必须落 error」这条真机覆盖不到的规则）；
                        #   ③ **已退役**（决策 12）：`parseReleasesJson` / `pickLatestRelease` /
                        #      `evaluateUpdate` / `checkForUpdate` / `RELEASES_API_URL`——自更新的判定权威
                        #      已收到 Rust（`updater::decide`），前端不得持有地址与哈希（决策 5）
  menu/               # 顶部功能条、右键菜单，以及**二级窗口的统一收起**
                      #   dismissLayer.ts（纯判据：哪些节点算"窗口内"、什么算"点了别处"——
                      #     8 组真值表被 check:panels 逐项断言，D257）
                      #   useDismissableLayer.ts（唯一监听实现：mousedown 收起、Esc 收起（`dismissOnEscape`）、
                      #     pointerup 清拖拽起点；
                      #     所有右键菜单 / 菜单栏下拉 / 工具条弹层 / 帮助浮层 / 音量浮层都接它）
  shared/             # **AudioWaveform**（音频波形图：三处面板共用的一套显示 + 取图；
                      #   手势（2026-11-13 / D168）：`onSeek` 之外还收 `onTap`——`pointerup` 时位移
                      #   < `WAVE_DRAG_THRESHOLD_PX`（4px）算**点击**（媒体播放器用它暂停/继续），
                      #   否则算**拖拽定位**；并 `stopPropagation()`，否则冒泡到画面区会再取反一次

                      #     纯几何在 waveformView：waveDrawnBox/waveCursorPercent/waveSeekSeconds）、
                      #   TagInput、SwitchToggle（胶囊开关：**所有**勾选框的唯一实现）、
                      #   panelLayout（布局 JSON 规范化）、settingValue（设置值读取 + 四条触发源热加载：宿主项与面板项共用）、
                      #     四条本身的**唯一实现**是 useSettingReload（D212：查看器只传取数函数）
                      #   stableCallback（恒定引用回调：让条目单元的 memo 真正生效；
                      #     媒体预览与图书预览共用一份）、
                      #   format（显示格式纯函数：体积自适应 KiB/KB、日期三格式、时长/码率/帧率）、
                      #   styles、api/（按域）、types/（按域）、thumbUrl（取图结果缓存 + in-flight 去重）、
                     #   thumbSize（**缩略图档梯**：`THUMB_DIM_LADDER` = 320/480/640/960/1280、
                     #     `thumbBucket` 向上吸附、`thumbCacheKey` = `fileId@bucket`；D159，
                     #     与 `crates/hp-media/src/thumbnail/image_pipeline.rs` 的 `IMAGE_THUMB_DIM_LADDER` 同源，门禁对账）
                      #   ratioCache（`fileId → 宽/高` 的唯一缓存与通知口，D206：媒体预览的平铺/自适应/
                      #   瀑布流与图像查看器的胶片栏**共用同一份**——同一张图不再在两个面板各解码一次；
                      #   写入只有 setCachedRatio，批量播种静默，通知不合并（消费方各自合帧））
      panelActivity.ts       # 面板激活/可见性的**唯一**订阅口（D212）：usePanelActivity(panelApi, onChange)
                            #   接 dockview 的 onDidActiveChange / onDidVisibilityChange（全仓只此一处），
                            #   回调给 { isVisible, isActive } 两个维度、判据留给调用方；一次切换可能触发两次，回调需幂等
      panelFocus.ts          # 「面板激活即取键盘焦点」的**唯一**实现（D220）：usePanelFocusOnActivate(panelApi, rootRef)
                            #   三道收敛（只在进入转换取一次 / 判据当帧读 / 延后一帧且帧内重读激活态）；
                            #   鼠标点标签与键盘按标签靠 pointerdown 时间戳区分——点标签时焦点还在上一个
                            #   标签（tablist 内），只靠判据表会永远拦下（用户报的「键盘不响应」正是这条）
      focusTarget.ts         # 焦点判据的纯逻辑（D220）：shouldTakePanelFocus —— input/textarea/select/
                            #   contenteditable、[role=dialog]、[role=tablist] 内不抢；无焦点与普通元素要抢
     assetUrl.ts            # `convertFileSrc` 的**唯一**调用点（D208）：assetUrl / assetUrlOrNull /
                           #   assetUrlOrEmpty 三种空值口径；面板不再直接 import convertFileSrc
     urlCache.ts           # 结果缓存 + in-flight 去重的骨架（D208）：createUrlResolver(keyOf, load)
                           #   给出 resolve / clear；load 抛错**不写缓存**（下次重试），在途返回同一个 Promise
     mediaUrl.ts           # 媒体显示 URL 的**唯一**解析口（D208）：resolveSourceUrl（原图 / 音视频）与
                           #   resolveMediaUrlOutcome（图片需要内嵌预览时走 preview.get，其余走原图；
                           #   返回 `{ url, error }`）——取代原 shared/imageUrl.ts；thumbUrl / previewUrl /
                           #   bookMetaCache 共用 urlCache 骨架，转换一律 assetUrl*
      useBookPages.ts       # 正文分页状态机的**唯一**实现（D209）：世代号 + 在途旗 + fetchPage / loadMore
                           #   jumpTo（跳转 = 新世代，在飞的旧响应作废）；两个游标字段 segmentStart（段起点）与
                           #   jumpTarget（跳转目标）都在这里——阅读器与查看器只是薄壳，不再各写一份
    interfacePages.ts     # 垂直「界面页」的**纯逻辑**（D124 / D124-R3 / D124-R4 / D124-R5）：页面组模型 + 容错解析（任何
                          #   脏数据都落回可用状态，不抛异常）+ 序列化 + 增删改（删组无损，界面回到
                          #   未分组）；另有**导航顺序** `order`（orderedPages 收敛：order 认识的排前面、
                          #   蓝图里剩下的按蓝图顺序追加）与**组色** `colors`（存色板索引不存色值），
                          #   以及拖拽落点的纯函数 dropPageOnPage / dropPageOnGroup / clearGroupAssignment；
                          #   removeGroup（删组、界面回到未分组）与 removePage（删界面后清归属/顺序残留）
                          #   在 D124-R5 起都有 UI 入口（右键菜单末项）
    blueprintRuntime.ts   # 生效蓝图加载/升级/回退（含解析层校验与回退提示）+ 当前层与每层布局 + 热更新订阅
                          #   + `currentLayers`/`subscribeBlueprintRuntime`（D124 界面页标签条订阅）
    blueprintLayout.ts    # 蓝图 → dockview 对账（**只对账当前层**；默认可见标签、组收起/展开与尺寸记忆）
    blueprintSync.ts      # 保存布局时把 dockview 结构增量同步进蓝图（D59）
    blueprintSyncHelper.ts # 布局 → 蓝图增量同步纯函数（兼容 Dockview panels 数组形态并按层去重）
    blueprintSync.test.ts # blueprintSyncHelper 单元测试（array panel id / 同层复用 / 多层隔离）
    blueprintRevision.ts  # 跨窗口"已保存"令牌
    blueprintLint.ts      # 由图结构派生「未接通」节点（画布灰显）；含 D108 结构父缺失
                          #   （布局块/标签组/面板 无 contains 入边）、D138 scope↔trigger 错配
                          #   （`scope-trigger-mismatch`：click↔clicked / double_click↔double_clicked
                          #   / selection_change↔selected；图合法但该链运行时永不命中）——与 hp-core
                          #   `blueprint_warnings.rs` **两侧同口径**，由 check:blueprint-nodes 比对
    panelMarks.ts         # 源 / 相册「添加标记」的**纯逻辑**（D134 / D139 / D277 v3）：`custom: string[]`
                          #   升级为仓库级共享自定义标记（解析自动无损合并 v1/v2），`removeCustomMark` 级联清理
                          #   `albums` 与 `sources` 两域（对象侧由 `file.purgeMark` 清理）；零 React / Tauri 依赖
    markInheritance.ts    # 标记链路继承纯逻辑（D277）：按当前链路（相册链 vs 源/普通目录链，遇程序根截断）
                          #   动态计算继承与有效标记、锁定判定与多选交集；零 React / Tauri 依赖
                          #   `auto` 自动同步来源表 + `dismissed` 用户亲手取消表）+ 容错解析（任何脏
                          #   数据 / 更高版本都落回空状态，绝不抛异常，v1 旧值按"全为手工标记"兼容）
                          #   + 序列化 + 打标/取消 + 自定义标记增删（D229 补 `removeCustomMark`：
                          #   摘名字的同时对 marks / auto / dismissed 三张表级联摘 `custom:<名>` token，
                          #   名字不在清单里返回原状态原引用）；另含 `derivedMarkOfMediaType`
                          #   （相册属性 → 同名标记）、`autoMarksForMediaType`（`unlimited` / 空 →
                          #   不打标记）、`toggleMarkFromMenu`（菜单唯一入口：取消自动标记记 `dismissed`、
                          #   重新勾上即转为用户标记）与 `syncObjectMarks` / `syncAlbumAutoMark`
                          #   （属性变更时幂等同步自动标记）；`effectiveMarksFor` 仍是 `dispatch` 的
                          #   上报口径，但 D139 起自动标记已落库在 `marks` 里，只并集合、不改匹配语义。
                          #   无 React / Tauri 依赖——落库形状与版本闸门是纯函数，才能被门禁断言
    api/panelMarks.ts     # `panel_marks_get` / `panel_marks_set` 的 IPC 封装（D134；整包 JSON
                          #   字符串，本层只搬运，解析在 shared/panelMarks.ts）
    control/              # 控件标准的宿主侧（受控渲染；`docs/spec/control-standard.md`）
      ControlPanelView.tsx  # 面板级入口：解析 + 两级校验通过才渲染，失败降级为错误态
      ControlNodeView.tsx   # 单节点渲染（可见性求值 + 节点级错误边界 + 递归子节点）
      ControlRenderer.tsx   # `kind` → 受信组件映射（26 种，`Record<ControlKind,…>` 保证不漏）
      controlRenderCoverage.ts # 渲染覆盖清单（纯数据，供 `pnpm check:controls` 断言，避免静默缺口）
      controlTokens.ts      # 档位字段 → 设计 token（不写死像素、不引入自定义配色）
      controlData.ts        # 数据快照、谓词求值、行/标量取值 helpers
      controlTypes.ts       # 宿主渲染上下文（主题/i18n/数据/事件/状态注入）
  render/             # 图像渲染后端抽象层（RFC 0013）与色晕画布渲染层（D255 / D276）：`surface.ts` 契约（ImageSource / ViewTransform /
                      #   ImageSurface）+ 两个后端 `surfaceDom.ts`（`<img>`）/ `surfaceCanvas2d.ts`（Canvas 2D）
                      #   + `useImageSurface.ts`（React 侧接线：源与变换）+ `registry.ts`（后端选择）+
                      #   `tiles.ts` / `capabilities.ts`（分块与能力）/ `frameScheduler.ts`（合帧调度）；
                      #   色晕部分收在 `HazeSurface.tsx`（画布宿主，按 `mode` 隔离 `<canvas>` 上下文）、
                      #   `useHazeGpu.ts`（生命周期与 `prefers-reduced-motion` 停表）、`hazeGpu.ts` / `hazeShader.ts`
                      #   `webgpu.ts` / `webgpu.test.ts`（统一适配器请求：独显优先 → 核显回退 → 软件兜底，及当前 GPU 型号清洗/检测）
                      #   （WebGPU 一次烘焙周期噪声 + 低分辨率 30fps）、`hazeCanvas2d.ts`（默认档低分辨率 30fps Canvas2D）
                      #   `playerCanvas.ts`（媒体播放器冻结帧/截图/PGS 位图的唯一 `<canvas>` 与 2D 绘图入口，`check:render` 规则 ⑧）
                      #   `video/`（WebGPU 16-bit 浮点视频渲染引擎：types.ts / math.ts / math.test.ts / framePacer.ts / framePacer.test.ts / pipelineUniforms.ts / enhancePlan.ts / enhanceStage.test.ts / anime4kStage.ts / generalEnhanceStage.ts / videoPipeline.ts / shaders/{debandColor,temporal,scale,post,fsr,adaptiveSharpen}.wgsl.ts）
                      #   与 `hazeParams.ts`（纯几何与曲线参数）。
                      #   **每份内容自带几何**（D247）：`natural`（原图尺寸）与 `view`（视图变换）挂在**内容**上，
                      #   换图期间旧内容冻结在自己的几何上——不会被新图的尺寸/变换"拉"变形（"切图瞬间拉伸"）
  panels/             # 各功能面板（同类组件，平铺即可；含 PluginPanel、TagTablePanel、BlueprintPanel）
    markMenu.tsx      # 集合与对象共用的**统一「添加标记」树菜单组件**（D134 / D139 / D229 / D277）：
                      #   同时导出 `MarkMenuTree`（集合模式）与 `ObjectMarkMenuTree`（对象模式），
                      #   共享系统标记树（默认折叠 + 限高）、仓库级自定义标记（删除级联 `file.purgeMark`）
                      #   与继承标记锁定态（`.is-inherited`，不可取消）
                      #   「＋ 新建自定义标记」一件入口，已建的自定义标记列在它**下面**——旧的
                      #   「自定义标记」标题与「暂无自定义标记」空态已删；树区给 max-height +
                      #   overflow，避免 `ContextMenu` 按 scrollHeight 整体翻转后展开即跳位）
                      #   + `autoMarksForAlbum`（`usePanelMarks` 已于 D207 搬到
                      #   `core/panelMarksStore.ts`：本文件不再持有模块级 store）。D139 起**自动标记与
                      #   用户标记行为完全一致**（可取消、落库），`autoMarks` 只用于把系统同步
                      #   来的那几项画成灰黑色；「不可取消」那套口径已整体作废。D229 起自定义标记行
                      #   多一个 `.menu-item.small` 的 ✕（`renderRow` 第 5 参 `onRemove`，只有自定义标记
                      #   行传；系统标记行不传），点 ✕ 先 `window.confirm` 再落库，菜单保持打开
    album/            # 相册树的纯逻辑（D210）：tree.ts —— 拖放协议（`ALBUM_DRAG_MIME`）、树组装
                      #   （`buildAlbumTree`，同级 sort_order + 创建时间兜底，与后端读侧同口径）、
                      #   有效媒体属性（`effectiveMediaType` 沿父链继承，顶层 multimedia）、包含与
                      #   层级判定（`containsMedia` / `isDescendantOf`）、落点分派（`edgeFromEvent`：
                      #   上/下 1/3 = 插入边、中间 = 成为子相册，D132）。零 JSX——AlbumPanel 只负责
                      #   渲染与事件绑定（1096 → 948 行）
    sourceMenu.ts     # 源面板右键菜单**分档**的纯逻辑（D264）：`sourceMenuKind`（源根 / 普通目录 /
                      #   程序目录三档，判据只有后端给的 `is_program` 一条）+ `programMenuItems`
                      #   （各档给哪些菜单项）+ `SCAN_SCOPE_BY_MENU_KEY`（三条按需扫描 → 内容范围）。
                      #   **零依赖**（不 import React / Tauri）——门禁 `tools/panels/source-menu.mjs`
                      #   按**行为**直接驱动它（Node 的 TS 剥离加载器处理不了 JSX，因此判据必须
                      #   住在 `.ts` 里）
    sourceMenuItems.tsx # 源面板右键菜单**程序那一组**的渲染（D264）：`ProgramMenuItems`。形状由
                      #   `sourceMenu.ts` 给出，动作由调用方（`SourcePanel.tsx`）经
                      #   `ProgramMenuActions` 交进来——那里已经有 `api` / `status` / `askConfirm`
                      #   的接线，重复一份只会让两条路径漂移
    shared/           # 面板间共用的展示件（D210/D211）：icons.tsx —— `ChevronIcon` / `FolderIcon` /
                      #   `VolumeIcon`（三态喇叭，`size` 与 `muteMark` 由调用方定），原先相册树、
                      #   媒体源树（SourcePanel）与打标菜单各复制一份同样的 SVG，两个播放面板也各有一套喇叭；
                      #   time.ts —— 播放器时间格式（`formatMs` / `formatClock` / `formatRemaining`，
                      #   D211 从 `music/` 搬来，视频面板删掉自己那份逐字相同的副本）；
                      #   volume.ts —— `clampVolume(value, fallback)`（两个面板各自传兜底默认值）
    imageviewer/      # 图像查看器（多文件功能域：主面板 / 舞台 / 导航器 / 胶片栏 / 信息栏
                      #   + 纯逻辑模块 viewerZoom·viewerPlacement·viewerFormat·viewerKeymap·viewerPreload
                      #   + viewerFilmstripLayout（胶片栏窗口/定位纯几何 + 宽高比缓存按历史名字转出
                      #   共享模块（D206，`shared/ratioCache.ts`）+ 
                      #   Fenwick 前缀索引 FilmstripDeltaIndex；5 万项窗口重算 0.012 ms/帧，D146；
                      #   D147 / 缺陷 0041 起几何对齐 76e073a 原视图：外框比例横栏 ×r / 竖栏 ÷r，
                      #   交叉轴 = 容器实测客户区 − padding×2（滚动条/贴边边框天然算进去），
                      #   filmstripCrossSizeFallback 只作未测量占位；ViewerFilmstrip 两轴经
                      #   ResizeObserver + onScroll 双通道重读，CSS overflow 按主轴收窄）
                      #   + DOM 工具 viewerDecode（换图前离屏解码：解码完成才原子替换 url+尺寸，缺陷 0028）
                      #   + 面板设置 useViewerSettings 与浏览序列 useViewerSequence
                      #   （序列按媒体预览的**有效排序**排列：同一批设置键 + core/mediaSortStore
                      #   会话覆盖 + 同一个 sortFiles 纯函数；改排序只重排不重取，D144 / 缺陷 0039；
                      #   **无条目上限**：复用媒体预览 drainPages 后台翻完整个来源，首屏即出图、
                      #   进度只落地一次、世代号取消；truncated 只标防御性停手，D146 / 缺陷 0018 P1-B）
                      #   + 相邻图像预加载 useViewerPreload）
                      #   设置热加载走四条独立触发源：本地广播 / setting.changed / 窗口焦点 / 面板激活
                      #   键盘：按键映射与「取焦点判据」都在 viewerKeymap（左=上一张、右=下一张，
                      #   顺序即胶片栏序列；从其他面板进入时面板被程序激活，需自行取焦点）
                      #   换图：`ShownImage{url,natural,fileId}` 单一状态 + 每 URL 一个新 `<img>` 元素
                      #   （key+decoding=sync）；解码期间保留上一张画面——首帧不可能"半新半旧"（0026/0027/0028）；
                      #   D247：表面层每份内容自带几何，换图期间旧画面不被新图的尺寸/变换拉变形
                      #   预加载：取哪些邻居在 viewerPreload（前台才取 / 大图不解码 / 同张只预热一次），
                      #   取图策略与缓存收敛在 shared/mediaUrl.ts（HEIC 预览与当前图共用一份；D208）
    ViewerPanel.tsx   # 查看器（大图/视频/音频预览 + **"书"正文阅读**；**顶部基础信息栏**
                      #   由面板设置 infoBarEnabled 控制）
                      #   **音频（2026-10-17 / D115）**：`<audio controls>` + **后端波形图**
                      #   （`shared/AudioWaveform`）叠在进度条上方，**点 / 拖波形即定位**；
                      #   时长与位置取自 `<audio>` 元素本身（不是索引元数据）——
                      #   判据是"永远与正在播的这份文件一致"（旧库未升级 / 换源都不会错位）
                      #   "书"（media_type = text 或 pdf）交 panels/viewer/ 阅读区渲染，
                      #   判据用媒体类型而不是扩展名（免得与扫描器两份口径）；
                      #   PDF 与文本类**合在一条判据里**（两者都要 book.content、都不取 file.path，
                      #   差别只在阅读区内部按 format 渲染）
    viewer/           # 查看器的正文阅读区（2026-10-09 txt/epub；2026-10-10 追加 md 渲染；
                      #   2026-10-11 追加 **pdf 逐页栅格化**）
                      #   ViewerReader.tsx 阅读区装配（按宽度下发分栏/字号 CSS 变量；自己滚；
                      #     按 format 分流：text 走 <p>、markdown/epub/**pdf** 走块渲染器；
                      #     **PDF 恒单栏**——整页位图不该被 column-count 断成两栏）
                      #   BookBlocks.tsx **块渲染（EPUB / Markdown / PDF 共用）**（**不注入 HTML**：
                      #     用 React 元素渲染后端给的纯数据块；PDF 的一页就是一个 image 块，
                      #     因此渲染器一行都不用改；容器块递归 + 深度护栏；
                      #     行内样式按 STYLE_ORDER 固定顺序套元素；行内 code 的类名是
                      #     vr-code-inline 而不是 vr-code——后者是代码**块**的类名）
                      #   useViewerBookContent.ts 分页取数的薄壳（D209 起状态机在 shared/useBookPages.ts；
                      #     切书即丢页——用户口径"字符缓存不需要大、滚动时按需缓存"）
                      #   viewerReaderView.ts 纯逻辑（分栏阈值/字号/是否该取下一页；零依赖，
                      #     门禁直接 import。**注意**：不能叫 viewerReader.ts——与
                      #     ViewerReader.tsx 在 Windows 上大小写不敏感地撞名，tsc 报 TS1261）
    bookreader/       # 图书阅读器（panel.bookreader，2026-10-16，D113；**has_class = false**——
                      #   只"读一本书"，挑书在图书预览里做）
                      #   BookReaderPanel.tsx 主面板（顶栏 = 退出阅读 / 章节标题 / 会话时长 /
                      #     全屏 / **「更多」矢量图标**；主体 = 左栏 + 阅读区 + 右栏；底栏 = 进度）
                      #     **章节数 = 目录 + 当前页游标直接算**（用户口径）：三处（章节数 /
                      #     章节标题 / 目录高亮）统一读 currentPageCursor（**整数**页起点）→
                      #     currentTocIndex；绝对位置另由 readerPageCursors（精确页区间，
                      #     来自每页的 next_cursor）+ readerPositionFromPage（**只在该页内部**
                      #     插值）给出。**禁止跨页比例乘法**（像素 ∝ 结构不成比例 → 乱跳）；
                      #     **ReaderStage 的 key 仍用 book.cursor**（用位置当 key 会每帧重挂载）
                      #   ReaderMoreMenu.tsx **四方块矢量图标 + 内置面板菜单**
                      #     （目录 / 书签 / 笔记 / 高亮 / 阅读选项；再点 / 点外面 / Esc 三种关闭）
                      #   ReaderStage.tsx 阅读区（scroll / page / spread 三种翻页方式；
                      #     **阅读位置一律问几何**（分页 D222、滚动 D227）：量每项矩形后交给
                      #     readerView 的纯函数取舍，阅读区里不取点；
                      #     **点标签切进面板即取焦点**（D228）：api 透传到 ReaderStage，钩子取在
                      #     .br-stage（方向键处理器所在处），面板根 .br-root 不加 tabIndex；
                      #     分页用 CSS **column-count** 多栏 + translateX；跳章由面板的 key 重挂载重置；
                      #     **分页纸张（D116）**：.br-paper（居中）→ .br-face-layer（N 张纸页，
                      #     在正文之下、pointer-events none）→ .br-flow（正文栏四周内缩一个
                      #     纸边）+ .br-flow 整屏平移；仿真背景类 br-simulated / br-spread
                      #     （只对分页生效；书脊缝仅双页）；纸张宽高/纸边/纸宽全部来自
                      #     readerView.readerPagedLayout 的 CSS 变量；
                      #     点击正文收起左右两栏——判据在 readerView.bodyClickHidesRails
                      #     （点链接 / 分页按钮 / 划词时不收起），面板只在两栏展开时才传回调；
                      #     位置探测：每页带 data-page-index，用 elementFromPoint +
                      #     closest("[data-page-index]") 认出**当前真正显示的是第几页**
                      #     （滚动取纵向比例、分页取横向比例），上报 { visibleIndex, offsetInPage }
                      #     （经 fractionWorthReporting 节流）；三个触发点 = scroll 事件 +
                      #     requestAnimationFrame([pages, paged, page, pageCount, size]) 的
                      #     effect（加载 / 翻页 / 变宽都不产生事件）+ key 重挂载后一次
                      #     探测点取**内容框 .br-flow**（不是舞台 .br-stage——它带 page-margin
                      #     内边距，上限 80px，取舞台会落进 padding 导致 closest 得到 null、章号退回第 1 章）
                      #     分页滚轮用**原生 addEventListener("wheel", …, {passive:false})**
                      #     ——React 的 onWheel 是 passive，preventDefault 无效 ⇒ 会退化成普通滚动
                      #     （同 bookpreview/BookCard.tsx 记录的坑）；滚轮按**增量累积**折算
                      #     "一次滚动 = 一页"，几何一律出自 readerView.readerPagination）
                      #   ReaderTocRail.tsx 左侧栏（**栏头 + 四个标签页**，D114）：
                      #     栏头（封面 / 书名 / 作者 / 已读）在标签条**之上**且不随标签切换
                      #     ——它是"正在读哪本书"，不是某一页的内容；目录跳转直接用
                      #     book.toc 的游标；书签 / 笔记 / 高亮三个标签页共用一份批注列表
                      #     ——顶部"在当前位置留一条"，高亮的原文取浏览器选区、划不到用
                      #     当前页开头兜底
                      #     两栏宽度是**面板宽度的比例**（D224）：.br-body 是 inline-size
                      #     容器，左 58% / 右 42%（都封顶 260/240px）⇒ 永不横向交叠；
                      #     @container (max-width: 300px) 里改成上下分栏（各占整宽）
                      #   ReaderBookHeader.tsx 左栏栏头（D114）：**复用 bookpreview 的
                      #     BookCoverArt**（同一本书两个面板一张封面）+ bookDisplayName
                      #     书名 + book.authorLabel 作者（缺值 —）+ 「已读 N min」
                      #     （与顶栏会话计时**同一个** sessionMinutes，不是累计时长）
                      #   useReaderBookIdentity.ts 栏头的取数（D114）：usesEmbeddedCover
                      #     判据（txt / md 一次 IPC 都不发）+ loadBookMeta + 封面覆盖
                      #     共用 bookpreview 那份模块级缓存
                      #   ReaderOptionsRail.tsx 右侧「阅读选项」（13 项面板设置的可视化控件；
                      #     布尔项用共享的胶囊开关 SwitchToggle，不出现原生复选框；
                      #     顶部**动作行** = 全屏切换——用户 2026-10-18："删除退出阅读按钮，
                      #     全屏模式放入更多选项内"，顶栏因此只剩章节标题与「更多」，D116-R2 ⑦）
                      #   ReaderFooter.tsx 底部进度（当前进度 00.00% / **本章进度 00.0%** /
                      #     章节数 1 / 14；算不出来显示 —，本章进度在无目录时整项不显示；
                      #     **页数一格已删除**——纯文本的页数只是按 2 万字符折算的估算值）
                      #   useReaderBook.ts 目录取数 + 正文薄壳（正文状态机在 shared/useBookPages.ts，D209；
                      #     跳转 = 新世代，丢弃在飞的旧响应）
                      #     **两个游标字段不可合并**：cursor = 跳转目标（只喂阅读区 key，
                      #     首屏与 loadMore 都不改）；segmentStart = 段起点（首屏 "0" /
                      #     跳转目标 / **loadMore 不变**）。用 cursor 当段起点会让读完整本书
                      #     位置仍在开头（章节数恒为 1）；让 fetchPage 回写 cursor 会让
                      #     key 每页变、阅读区反复重挂载。
                      #   useReaderSettings.ts 13 项面板设置（panel.bookreader.*；
                      #     写入后本地广播，同窗口即时生效）
                      #   useReaderAnnotations.ts 批注（书签 / 笔记 / 高亮）取数与增删；
                      #     新增后**回读列表**（id / created_at 由后端生成）
                      #   readerView.ts 取值域与纯逻辑（零依赖，门禁直接 import；
                      #     含**分页纸张几何 readerPagedLayout**（单页 = 一张居中纸、双页 =
                      #     一对相贴的纸；纸页按 paperWidth/N **等分**；书脊缝 = 2×页边距 ⇒
                      #     每栏在自己纸上居中；桌面留白与「页边距」解耦，D116-R2）
                      #     / 翻页算术 readerPagination（步进 = 一张纸的宽 contentWidth + gap，
                      #     不是一栏——旧实现按一栏推进，双页下两屏会**重叠一栏**）
                      #     / **EPUB 排印 readerBodyProfile**（按字符构成判 cjk/latin ⇒
                      #     首行缩进 2em/1em；样本不足沿用上一档）与 READER_PARA_INDENT_EM
                      #     / 滚轮累积 accumulateWheelStep /
                      #     **章节判定 currentTocIndex** + **精确页区间 readerPageCursors**
                      #     + **单页内插值 readerPositionFromPage** + 本章进度
                      #     readerChapterProgress + 上报节流 fractionWorthReporting。
                      #     已删除 readerProgress / readerScrollFraction / readerPageFraction /
                      #     readerLoadedUnits / readerPageUnits / pageAtPixels —— 它们都在做
                      #     **跨页比例乘法**，而那正是"章节数乱跳"的根因）
                      #   bookText.ts 正文块文本遍历（零依赖纯函数，两个消费方共用：
                      #     面板的高亮兜底原文 + 阅读区判语言档。抽到中立文件是为避免
                      #     **循环依赖**——BookReaderPanel 已 import ReaderStage，
                      #     反向 import 会成环；复制一份又会漂移，D116-R2 ⑩b）
                      #   tools/reader-layout-verify.mjs（D116）无头 Edge + 真实 styles.css
                      #     量纸张布局（纸居中 / 双页缝隙 0px / 等分铺满 / 正文离纸边 =
                      #     页边距设置 / 改页边距纸张宽不变 / 三档面板重排 / 翻页无过渡）
                      #   tools/reader-typography-verify.mjs（D116-R2）判语言档实证
                      #     （旧口径只收集 text ⇒ 中文 EPUB 判 latin；新口径算块文本 ⇒ cjk）
    bookpreview/      # 图书预览（panel.bookpreview；**"书" = 文本类 txt/md/epub + pdf**；
                      #   **has_class = true**，
                      #   三轴模型见 blueprintValues.ts 的 BLUEPRINT_SUBCLASS_FORMATS /
                      #   BLUEPRINT_BUILTIN_MARKS，D102；PDF 是**独立类目**且**无子类**，D110；
                      #   类目**类型分域 = text / pdf**（D135 按面板收窄候选，权威是 blueprintNodes.ts
                      #   的 classMediaTypesForPanel，与 Rust class_media_types_for_panel 逐项镜像）
                      #   BookPreviewPanel.tsx 主面板（工具条 + 三种视图容器 + 封面宽度滑条
                      #     + 右键菜单装配：复用 ../mediaPreviewMenu 与 ../mediaPreviewActions，
                      #     删除动作 `albumScoped: false`——"书"进不了相册成员列表；
                      #     另上报 click/double_click 蓝图事件，带三轴 mediaType + format + marks）
                      #   BookCard.tsx 卡片模式单元（封面在上 + 文件名在下；文件名悬停滚轮横滚；
                      #     选中/右键/双击回传面板：selected + onSelect + onDoubleClick + onContextMenu）
                      #   BookListRow.tsx 列表模式单元（封面在左 + 文件名/作者/简介，右栏填充剩余）
                      #   BookCoverCell.tsx 封面模式单元（一行多本；右栏固定为封面宽度 × 2）
                      #   BookRowInfo.tsx 列表/封面共用信息三行（作者：/简介：，简介溢出齐平封面底）
                      #   BookCoverArt.tsx 封面画面（文字封面打底 + 封面盖上，失败自然回落；
                      #     EPUB 的内嵌封面与 **PDF 第一页的栅格化结果**走同一条渲染路径）
                      #   BookTextCover.tsx 文字封面（底色由作品名派生，同名恒同色）
                      #   bookPreviewView.ts 取值域与纯函数（零依赖，门禁直接 import；
                      #     fileFormat / fileBookMark / fileMarks / bookDispatchTarget —— 三轴正交；
                      #     DEFAULT_BOOK_MARK_EXTS = ["epub","pdf"] 与 hp-core 的默认标记表逐项一致）
                      #   bookPreviewData.ts 取数（file.query 过滤 mediaTypes:['text','pdf']；
                      #     BOOK_MEDIA_TYPES 与 hp-core 的 MediaType::is_book() 逐项一致；不按相册）
                      #   bookMetaCache.ts 元数据缓存（结果缓存 + in-flight 去重）
                      #   useBookMeta.ts 单本读取（只对需要封面的书发 book.meta——
                      #     epub 取内嵌封面、pdf 取第一页栅格化）
                      #   --- 封面覆盖（用户口径 2026-10-09："txt 右键可以更换封面颜色或自定义图片"）---
                      #   bookCoverCache.ts 覆盖的批量缓存（按 **id 粒度**记账：翻页时 id 变多，
                      #     按仓库整体去重会让新一页的封面永远取不到）+ 版本号订阅（订阅表与通知
                      #     遍历交给 `core/createStore`，D207）
                      #   useBookCoverOverride.ts 单元侧同步读（不发命令；发命令是面板的事）
                      #   BookCoverMenu.tsx 右键菜单里的「标记」多选区（按可注册清单渲染）
                      #     + 「更换封面」（预设色板 + 取色器 + 选图 + 恢复默认），两者经共享菜单的
                      #     **同一个** `extraItems` 插槽挂进来（不是第二份菜单、也不是第三个插槽）
    MetadataPanel.tsx # 元数据面板（顶部摘要含拍摄参数自动行 + EXIF/媒体信息结构化明细 + 折叠原始 JSON，D145/D145-R1；消费宿主设置 ui.sizeUnit/dateFormat/dateShowTime）
    metadataInfo.ts   # 元数据面板的**纯解析**（ffprobe 原始 JSON → 容器/逐流事实、EXIF 摘要十键含拍摄参数 → 事实；不解析来源没有的键）
    metadataFormat.ts # 元数据面板的**纯格式化与行构造**（EXIF 日期重排/方向翻译键/容器别名/逐流明细行/拍摄参数自动行，D145/D145-R1）
    MediaPreviewPanel.tsx   # 媒体预览主面板（列表行渲染 + 三种视图容器 + 图片尺寸 CSS 变量；
                            #   **快捷键挂面板根**（D228）：Ctrl/⌘+A 全选、Esc 取消、Delete 删除都在
                            #   handlePanelKeyDown 一处，三个条目容器不再各自带 tabIndex/onKeyDown）
    mediaPreviewData.ts     # 面板取数（全库游标翻页 + 排序后的条目流）
    mediaPreviewPaging.ts   # 游标翻页的纯逻辑（drainPages：严格前进 + 页数上限两道循环安全闸门）
    mediaPreviewSession.ts  # 面板设置读取与本会话覆盖（四条设置的缺省/覆盖口径）
    mediaPreviewToolbar.tsx # 顶部工具条（后缀名多选筛选/计数/尺寸滑条/视图与排序下拉）
                            #   2026-11-24：**「预览图 / 文件名」模式开关已删除**，列表并入视图
                            #   （`MEDIA_VIEW_MODES` 第四项 `name`），容器形态由 `mediaPreviewMode(view)` 派生
                            #   后缀筛选（D239）：候选与每项计数由 `extensionFacet` 从**当前来源/相册**的
                            #   条目算出（不写死清单），复选框在后缀名前，一个都不勾 = 显示全部；
                            #   弹层复用 portal 的 `ContextMenu`；收起与工具条下拉共用
                            #   `menu/useDismissableLayer`（D257：判据只有一份）
    mediaPreviewActions.ts  # 文件操作动作（删除/重命名/复制路径/重新分析）
                            #   **两个面板共用**：媒体预览缺省按相册上下文分流（`albumScoped = true`），
                            #   图书预览传 `false`（文本类进不了相册成员列表，否则删除是静默空操作）
    mediaPreviewMenu.tsx    # 右键菜单（动作开关与渲染；**媒体预览与图书预览同一份实现**）
                            #   收起走 `menu/useDismissableLayer`（D257：左键 / 右键点在别处都收）
    mediaPreviewSelection.ts # 选中集与 `selection_change` / `click` / `double_click` 上报
                            #   （令牌防过期 + 运行期 context）；三处 target 均带 `marks: file.marks`
                            #   （D137/D138：缺 marks 则经标记节点的链永不命中；零额外 IPC）
    mediaPreviewCell.tsx    # 缩略图单元 + 宽高比测量（缓存与通知在 `shared/ratioCache.ts`，D206：
                            #   本文件只把多次写入合并成每帧一次重算，再转出 getRatioCacheVersion）
                            #   缩略图**挂载即预热**（窗口即对称预加载带；`warmedThumbs` + `new Image()`
                            #   把取图与 `content-visibility` 的跳过渲染解耦，D89）
                            #   **音频走同一条路**（D115）：波形图由后端出，前端只显示，
                            #   因此那条例外连同它的 `IntersectionObserver` 一并删除
                            #   取图按 `thumbRequestSize` 分档：缓存与预热键都是 `fileId@bucket`（D159）
    mediaPreviewDropdown.tsx # 工具条下拉
    mediaPreviewFolders.tsx # 子树分区（D241 / D244）：**上一级卡片在最左边**（虚线边框，
                            #   `parentPrefix !== null` 才画）+ **第一层**子树卡片 + 一条横线，横线右端是
                            #   「显示子树文件」**原生复选框**（缺省勾选；胶囊开关只用于设置项）；
                            #   既无上一级也无子树时整块返回 `null`（显示原样、没有分隔线）
    mediaPreviewView.ts     # 取值域与纯函数（含 D239 的后缀名纯函数：`fileExtension` /
                            #   `extensionFacet` / `filterFilesByExtensions` / `toggleExtension`；D241 / D244 的子树纯函数：
                            #   `topFolderOf` / `folderFacet` / `filesAtTopLevel` / `filesUnderPrefix` / `parentPrefixOf`；
                            #   D245：`commonDirPrefix`（相册的子树根 = 成员共同目录）/ `joinRelPrefix`）
    mediaPreviewVirtual.ts  # 虚拟化的行/列模型（纯函数：切行、行高、列偏移、窗口区间、自适应断行）
                            #   + `thumbPixelSize`（D159：按视图几何 × 图片宽度 × DPR 算缩略图长边需求）
    mediaPreviewVirtualRows.tsx # 行虚拟化的共享钩子（定高 / 测量 / 变量行高 + 滚动窗口）
    mediaPreviewScroll.ts   # 滚动位置恢复的纯逻辑（与后台翻页的时序冲突，缺陷 0018 第 6 轮）
    MediaPlayerPanel.tsx    # 媒体播放器面板（**通用播放器**：视频 + 音频的基础播放；
                            #   视频侧接入本地 HTTP CORS 流、MKV 多音轨/字幕、右上角「更多」与右侧可折叠参数侧栏、重构右键菜单与截图；
    player/                 # 媒体播放器视频增强子模块（保持 MediaPlayerPanel < 1200 行）
      playerSettings.ts     # 播放器参数类型、默认值、预设、几何与 GPU 滤镜纯函数（含 `playerSettings.test.ts`）
      usePlayerSettings.ts  # 双向同步 `panel.player.*` 设置与 `localStorage` 侧栏折叠态
      usePlayerAudioGraph.ts # 惰性 Web Audio API 图谱（10 段 EQ + 软限幅增益 + 正向延迟，默认旁路）
      usePlayerStats.ts     # 实时 FPS / 丢帧数 / 解码统计采样（`requestVideoFrameCallback` + 兼容兜底）
      useSubtitleLoader.ts  # 字幕加载、`partial: true` 后台升级轮询与 PGS 拖动窗口刷新
      PlayerSubtitleOverlay.tsx # SRT/WebVTT DOM 层 + ASS `jassub`（WASM + MKV 内封字体）+ PGS Canvas 位图
      TrackPopover.tsx      # 控制栏音量左侧「语言和字幕」按钮与向上浮层（接 `useDismissableLayer`）
      PlayerOptionsRail.tsx # 复用图书阅读器 `.br-rail.br-rail-right` 的七分组可折叠参数侧栏
      PlayerEnhanceSection.tsx # 侧栏「视频增强（Anime4K / 通用增强）」分组
      PlayerPipelineSection.tsx # 侧栏「渲染与画质链路」分组（从 PlayerOptionsRail.tsx 拆出）
      playerPipelineConfig.ts # 从 `PlayerSettings` 组装 `VideoPipelineConfig`（保持 MediaPlayerPanel < 1200 行）
      PlayerPerformanceOsd.tsx # 角落轻量实时性能 OSD
      PlayerContextMenu.tsx # 分组自定义右键菜单（含快捷键提示、音轨/字幕/画面/截图/文件操作）
      PlayerSvgFilter.tsx   # 内联 GPU SVG 滤镜定义（伽马 / 锐化）
      playerFrameCapture.ts # 所见即所得当前帧 Canvas 截图与剪贴板复制（旋转/翻转 + 增强滤镜，不含字幕/OSD）
      playerActions.ts      # 外挂字幕选择、复制文件路径与资源管理器定位封装
      usePlayerFrameActions.ts # 截图/复制帧/文件定位操作 Hook（Canvas 优先 + FFmpeg 兜底）
                            #   2026-11-13 用户澄清"视频播放器可以播放音频，只是音频只有
                            #   基础功能"——音频在这里只有单击暂停 / 进度条 / 波形 / 音量
                            #   （波形**顶替视频区**：`.player-stage[data-stage="audio"]` 里
                            #   `<video>` 缩成 1px 透明只出声、`AudioWaveform` 绝对定位铺满（波形上
                            #   **单击 = 暂停/继续、拖动 = 定位**）；播放内核自 2026-11-13 D168 起
                            #   **不在设源的同一拍 `play()`**：`loadAndPlay` 只认领文件 + 换 src，
                            #   真正的 play 放在 `onLoadedMetadata`（`autoPlayRef` 为真才播），
                            #   `loadedFileIdRef` 在 `await filePath` **之前**认领（否则"选中即预载"
                            #   的 effect 会抢着预载并清掉 autoPlay）；
                            #   画面区单击**不用 `onClick`**（2026-11-14 D176）：dockview 在
                            #   `mousedown` 时把指针交给内容容器，按下/抬起的 target 不同，
                            #   浏览器就不合成 click；改成 `pointerdown` 记起点 + `pointerup`
                            #   比位移（`STAGE_TAP_SLOP_PX` = 6px 以内才算单击）；
                            #   选中即预载 `src`（`autoPlayRef` / `loadedFileIdRef`）但不出声），
                            #   封面 / 歌词 / 两套样式 / 上一首下一首都归 `MusicPlayerPanel`。
                            #   DOM `<video>` 播放控制，
                            #   音频多一条**波形图**——2026-10-17 / D115：游标随播放位置走、
                            #   点 / 拖即定位，且与进度条拖动**共用** `commitSeek`（两条定位
                            #   路径只有一份实现）；视频不画波形，理由见 A/D115 ②⑫）
                            #   进度条右侧另有**音量**（2026-11-07 / D142）：音量图标 + 点开的
                            #   竖状控制条（`rotate(-90deg)` 的原生 range），值存面板设置
                            #   `panel.player.volume`（默认 100），不新增播放器命令 / 事件
                            #   **一个传输按钮都没有**（D142 原样有效，音乐舞台搬去了独立面板，
                            #   见下面的 `MusicPlayerPanel.tsx`）；**视频可像图像查看器那样切换**
                            #   （2026-11-13 用户裁决）：面板聚焦后 ← / → 走上/下一个视频，
                            #   队列用 `playableQueue.ts` 的 `kind = "any"`（一条队列混装音频与
                            #   视频，顺序即媒体预览顺序）再按 `stepPlayable(..., "video")`
                            #   只在视频里走；放音频时方向键不动（"基础功能"里没有上一首）；
                            #   切曲同样复用宿主选中（`setSelectedIds` + `setSelectedFile`）——
                            #   播放器不是第二套"当前文件"
    MusicPlayerPanel.tsx    # 音乐播放器面板（2026-11-13 / D165 → D166 **独立成面板**，
                            #   `panel_id = "music"`，**只做音频**）：播放请求来自
                            #   `core/musicPlayStore` 的 `requestMusicPlay`（蓝图音频双击
                            #   `a_show_music` 的落点，与视频的 `requestPlayerPlay` 是两条
                            #   独立通道，同时开着互不抢 `src`）；选中即预载元数据但**不出声**
                            #   （`preload="metadata"` + `autoPlayRef`，首次播放仍须用户手势），
                            #   于是未开唱就有 `0:00` / `-0:37`；两套样式由设置
                            #   `panel.music.style` 切换，随机 / 循环只存会话 state
    playableQueue.ts        # 可播放队列的取数（**两个播放面板共用**：`usePlayableQueue(app,
                            #   panelApi, kind: QueueKind)`，`kind` 取 `"audio"` / `"video"` /
                            #   `"any"`——音乐面板只要音频，媒体播放器面板要 `"any"`
                            #   （音频与视频混装，用户 2026-11-13 裁决）。相册走 `album.members`，
                            #   其余走 `file.query`
                            #   + `mediaTypes:[kind]`，复用媒体预览的 `drainPages` /
                            #   `sortFiles` / 会话排序覆盖——播放顺序与预览列表同一份口径；
                            #   世代号取消，与 `useViewerSequence` 同构）
    music/                  # 音乐播放器的取料与视图（2026-11-13 / D165、D166；与
                            #   imageviewer/ 同构的多文件功能域，主面板是 `MusicPlayerPanel.tsx`）
                            #   MusicStage.tsx 音乐舞台（两套样式是**两套排版**而不是一套 DOM
                            #   2026-11-14 D176 起歌词正文走 `<LyricText text>`（有注音就出
                            #   `<ruby>`+`<rt>`），当前句是**单层字形蒙版**（`background-clip:
                            #   text` + 两端留 6% 过渡带的渐变），`player-lyric-(base|fill)`
                            #   两层结构已删。2026-11-14 D177–D179 三修：填充色写在
                            #   `-webkit-text-fill-color`（`color` 被样式 2 活动行的 (0,5,0)
                            #   规则盖回）、行盒收成 `width: fit-content`（否则百分比按整列
                            #   算、~48% 就整行亮）、**填充每帧由 rAF 直写**而不是靠 CSS
                            #   过渡（`timeupdate` 只有 ~4Hz，过渡会被反复重启成"追上—停住"）；
                            #   一句折成多行时**按阅读顺序逐行填**（每行一层 `to right`
                            #   渐变由 `lyricBandFill` 写成多层 `background-image`），不再是
                            #   一条纵向渐变自上而下盖住两行。
                            #     换配色：haze = 左列封面卡 + 进度/传输/音量 + 右侧大号歌词；
                            #     disc = 左侧曲名/歌词 + 进度/传输 + 右上按封面上色的大唱片。
                            #     共用的是数据与规则（歌词窗口、队列、配色函数、传输行为）。
                            #     haze 的非当前行**高斯模糊 + 逐行右移**（`lyricIndent`，
                            #     模糊半径按**字号**算 ≈ 8%：行高 19px 配 1.6px，与参考图
                            #     40px 字配 4px 同量级），disc 不模糊不错位、靠透明度分层；
                            #     disc 的唱片不是黑胶黑，盘体取主色提亮、盘外两道独立细环；
                            #     歌词窗口 `LRC_RADIUS = 3`（可见 7 行，D172）；
                            #     收藏是**非交互 `<span role="img">`**，不是 disabled 按钮——
                            #     按钮会暗示"点了会有反应"；无歌词整块 `Lyrics` 直接 return null；
                            #     disc 的控制区（进度/传输/音量/收藏）从 2026-11-13 D168 起固定在
                            #     **面板底部、只占左列**：`.player-layout[data-variant="disc"]` 是两行
                            #     网格（`minmax(0, 1fr) auto`），`.player-bar` 占 `grid-column: 1;
                            #     grid-row: 2`——不再用"给歌词块加 min-height"把控制条顶下去；
                            #     收藏爱心是**空心描边**（实心红留给"已收藏"，功能未实装）；
                            #     色晕是**离线烘焙的噪波纹理**（2026-11-14 D175 起，
                            #     运行时不再跑 SVG 滤镜）：三张 640×640 的 data-URI 纹理
                            #     挂在 CSS 变量上（`--player-haze-tex-a/b/c`，feTurbulence
                            #     `numOctaves=5` + feDisplacementMap 210/190/170 +
                            #     feGaussianBlur 22/25/28），每团是 `.player-haze-cluster`
                            #     里的**两个兄弟 `span`**（遮罩是元素级的，伪元素做不了第二层）
                            #     按 `alternate` / `alternate-reverse` 交叉淡入，轮廓一直变；
                            #     无封面**不省略那一块**：`CoverVisual` 用曲名渲染占位封面
                            #     （同一块画布、同样的圆角与投影），**唱片圆心例外**（不写字，
                            #     无封面就是唱片的正常部分）；`data-has-lyrics` 让"没有歌词"
                            #     时用 `margin-top` 补出同样的空白，控制条始终在歌词底下；
                            #     disc 的唱片钉在右上（`top:-32%` / `right:-18%`）并被裁切）；
                            #     色晕仍是**三团互咬**（`cluster-a/b/c`，第三团压在中间补缝——
                            #     只有两团时中间是一道直边，看上去就是"两个圆贴在一起"）；
                            #     几何与漂移在 cluster 上（53 / 71 / 89s、`translate3d` ±14–20%、
                            #     `scale` 0.80–1.30、`rotate` ±12°），样式 2 的压暗也在 cluster
                            #     上——blob 的 fade 动画会逐帧盖掉普通声明；
                            #     传输行在 disc 下拆成**三段网格**（`.player-transport-side` /
                            #     `.player-transport-main` / `.player-transport-side-end`），
                            #     随机+循环贴左端、上一首+播放+下一首居中、收藏贴右端——两端与
                            #     进度条两沿对齐；歌词行的过渡由 CSS 承担（`transition` 四档时长
                            #     + `player-lyric-in` 淡入），切歌不硬切）
                            #   lrc.ts LRC 解析纯函数（一行多时间标签、`[offset:±ms]` 平移、
                            #     无时间轴退化成 `synced:false` 的整块文本；`activeLrcIndex`
                            #     二分找当前行、`lrcWindow` 取上下文窗口并两端夹紧；
                            #     `pairLrcLines` 把"同一时刻两个时间标签"的相邻两行配成
                            #     主 + 副，得到双语歌词——**按假名定主副**（`KANA_PATTERN`
                            #     `/[぀-ヿ]/` 命中者当 `main`，深海少女那份是"先译文
                            #     后原文"，光按行序会把中文顶上去）；`//`、纯符号、`曲：/詞：/
                            #     作曲：` 这类元信息与 `著作权` 声明**只在配对阶段**剔除
                            #     （`isNoiseLrcLine`，`parseLrc` 仍保留这些行）；阈值
                            #     `LRC_PAIR_GAP_MS` = 120ms 是参数；时间标签小数位 1–6 位
                            #     （素材里的 `[01:32.869995]` 是 6 位，早年只认 1–3 位会整行丢字））
                            #   lyricView.ts 歌词排版纯函数（`lyricIndent(distance)` 返回
                            #     **cqw** 数值：固定像素在宽面板上看不出错位、窄面板上会把
                            #     行推出可视区；阶梯 5 行封顶 + 按行号取的小抖动，避免等距
                            #     排成表格。抽成独立文件的原因同 queueView：组件是 JSX，
                            #     门禁 import 不了）
                            #     另含歌词跟拍三件套（D171 → D172 改口径）：`LYRIC_LEAD_MS`
                            #     （480ms，`clockMs = positionMs + LYRIC_LEAD_MS`，判行与填充
                            #     **共用这一个时钟**）、`lineProgress`（把"这一行过去多少时间"
                            #     换算成 0–1，终点取下一行起点、末行用 `DEFAULT_LINE_MS` 兜底）、
                            #     `lyricFillPercent`（换成 CSS 百分比，0 / 1 两个边界有唯一出处）。
                            #     D171 的逐字方案（`lyricChars` / `sungCharCount`）已删除——D172
                            #     改成进度条式填充，不再按字跳格）
                            #     2026-11-14 D179 加**分行填充**三件套：`lyricBands(rects)`
                            #     把 `Range.getClientRects()` 按纵向重叠归并成行箱（同行的多个
                            #     文本节点并成一行）、`lyricBandProgress(bands, p)` 按**行宽**
                            #     （∝ 字数）切分整句进度、`lyricBandFill(bands, p)` 给每行生成
                            #     一层 `to right` 渐变并给出 `size` / `position`；`LYRIC_BAND_SOFT`
                            #     = 6 是行内柔边百分比（与 CSS 里单行 ±6% 同口径）
                            #   ruby.ts 假名注音纯函数（2026-11-14 D176：`心臓（しんぞう）`
                            #     这种「汉字 + 全角括号假名」渲染成 `<ruby>`+`<rt>`——
                            #     `parseRuby(text)` 切成 `{text, ruby?}` 段，`hasRuby(text)`
                            #     给组件判断要不要走 ruby 分支；**只认全角括号且括号内全是
                            #     假名**，`(weiyun)` / `（Cover）` 这类实词括号原样保留。
                            #     零依赖，门禁可直接 import 断言切分结果）
                            #   queueView.ts 队列纯函数（**零依赖**：只有零依赖才能被门禁
                            #     直接 import 断言；`playableFiles` / `stepPlayable` 在**同类**
                            #     里走、不跨 audio↔video；`StepOptions.shuffle` 只在同类里抽
                            #     且不抽自己，`repeat` = off / all / one —— off 在端点返回
                            #     -1 并禁用按钮、all/one 环绕、one 只管自动续播）；
                            #     2026-11-13 D168 起再收一层 `PlaybackMode {shuffle, repeat}`：
                            #     `DEFAULT_PLAYBACK_MODE = {shuffle: false, repeat: "off"}`，
                            #     `toggleShuffleMode` / `cycleRepeatMode` 保证**随机与循环互斥**
                            #     （点其一取消另一个，循环 off→all→one→off），门禁直接跑行为等式）
                            #   useMusicQueue.ts 音乐队列（`usePlayableQueue(..., "audio")` 的
                            #     一档：面板侧不必再传 kind，类型固定为"只收音频"）
                            #   haze.ts 配色（后端色板 → CSS 变量：`hazeVars` 给**三盏**色晕
                            #     （用户 2026-11-13 D167 要「1-2 个颜色」，D169 改口「最大的 3 个
                            #     色块」，因此 `HAZE_LAYER_COUNT = 3`、键是 a/b/c），
                            #     `stageVars` 再从同一组主色算出样式 2 的整套颜色——天空渐变、
                            #     墨色文字、强调色、唱片盘体与两道细环；**前端不从封面取色**，
                            #     封面经 convertFileSrc 是跨源资源、canvas 读像素会被 taint；
                            #     非法/不足用 HAZE_FALLBACK_COLORS 循环补足。
                            #     `vivid` 只**提饱和、压亮度**（`s*1.3+0.08` 封顶 0.82、亮度
                            #     0.34–0.60），**保留主导色自己的色相**——D170 之前它会给近中性色
                            #     "借"强调色相 240°，白底封面因此出紫块（用户原话「颜色和封面
                            #     关联并不大」）；`stagePalette` 还会把饱和度 < 0.16 的近中性色
                            #     剔出光斑（除非封面上只剩它们），`fillLayers` 在**同一色系**里
                            #     补明暗（提亮 0.24/0.3、压暗 0.16）而不是转色相造色；
                            #     `spreadHues` 只做**最小让步**（撞色判据是"色相近**且**明暗近"，
                            #     单档 ≤ 18°、最多两档），`--player-haze-base` 由主导色压暗而来
                            #     （原来写死 `#241a3a`，任何封面都偏紫）。
                            #     **兜底色例外**：`HAZE_FALLBACK_COLORS` 是浅色系且不经 `vivid`
                            #     压暗（用户「默认的颜色晕不要暗色」），由 `stagePalette` 分流。
                            #     D169 起色源换成 `player.media` 回的**三个主导色**（面积最大、
                            #     2026-11-14 D175 起色团形状由 `styles.css` 里的三张
                            #     `--player-haze-tex-a/b/c`（data-URI SVG，各自 feTurbulence +
                            #     feDisplacementMap + feGaussianBlur，seed 11/23/37）做 mask，
                            #     运行时只跑 transform/opacity（51.3 → 158.5 fps）。
                            #     互不近似），而不是 8 色频率色板的前三个）
                            #   icons.tsx 音乐字形（D211：传输控件、随机/循环、星标/爱心、收藏，
                            #     只认 `currentColor`；原先 160 行 SVG 塞在 MusicStage 里）
                            #   （时间格式已搬到 `panels/shared/time.ts`，D211）`formatMs` = 已播时长、`≤ 0` 记作"未知"，
                            #     `formatClock` = 同一口径但**允许 0**（进度条起点必须是
                            #     `0:00`，它是合法位置），`formatRemaining` = 倒计时 `-3:24`：
                            #     样式 1 的进度条右端是"还剩多久"）
                            #   musicStyle.ts 样式声明（`MUSIC_STYLES = ["haze","disc"]`、
                            #     缺省 haze、`normalizeMusicStyle` 兜底、标题键派生）
                            #   trackInfo.ts 曲名/艺人（文件名首个 `" - "` 切分；索引里没有
                            #     title/artist，读标签未排期，D115 ⑫）
    BlueprintPanel.tsx      # 蓝图编辑器主面板（**入口装配**：状态 + 文档命令 + 层工具 + 图编辑动作；
                            #   界面拼给下面四个区块组件；含当前层状态）
                            #   画布与检查器的排布随面板宽度变（D226）：`.bp-panel` 是 inline-size 查询容器，
                            #   窄于 560px 时改成上下排（画布先拿 360px 高、检查器整宽在下面）
    BlueprintDocList.tsx    # 蓝图文档列表（新建/带结构创建开关/选中/设为默认/模板下拉）
    BlueprintToolbar.tsx    # 编辑器工具条（名称/保存/一键整理/**同步布局**/**刷新**/恢复内置默认/删除/视图切换）
    BlueprintPalette.tsx    # 节点添加面板（**所有类型都可随意创建**，无置灰；层级约束体现在连线上）
    BlueprintJsonView.tsx   # JSON 文本视图（直接改 JSON + 解析回文档）
    BlueprintCanvas.tsx     # 节点画布（拖拽/连线/平移缩放/右键直线刀痕**批量删除**；**只渲染当前层**；挂右下角小地图；
                            #   **点标签切进面板即取焦点**（D228）：api 由 BlueprintPanel 透传，钩子取在 canvasRef；
                            #   连线体验 D107：**几何命中**（连线 10px / 节点外扩 6px）+ **就近吸附**（端口 34px）+
                            #   拖线时**绿圈高亮可连端口**；端点坐标**四级回落**→ 数据里有边就画得出线）
    BlueprintMinimap.tsx    # 小地图（缩略当前层节点/连线 + 视口指示框；拖动即把视口中心移到该处）
    BlueprintHelpView.tsx   # 画布右下角「?」帮助浮层的**展示层**（2026-11-01，D136）：缩进层级树 + 包含关系表 +
                            #   边类型说明；关闭三途（再点 ? / 点浮层外 / Esc）。位置在小地图**正上方**——小地图整块
                            #   是拖拽热区，叠上去会把"点 ?"变成"拖视口"。数据来源见 `blueprintHelp.ts`
    blueprintHelp.ts        # 「?」帮助浮层的**纯数据/纯函数**（D136，零 React）：层级树与包含关系表**全部由定义表派生**
                            #   （`nodeSpecOrNull(t).children` / `CONTAINMENT` / `RULE_EDGE_SOURCES`），**不手写第二份父子常量**
                            #   —— 手写表会在下一次层级变更（如 D136 把标记改挂类目）时与定义表漂移；门禁直接 import 它断言
                            #   「帮助层级 == 定义表」
    BlueprintInspector.tsx  # 节点属性面板（浮层 visible/height/size/anchor/offset/shadow/radius/hide_label）
    BlueprintLayerBar.tsx   # 层工具条（切换/新增/重命名/删除/排序 + 无根层标记）
    useBlueprintEditorState.ts # 编辑器界面状态（文档 / JSON 文本 / 选中项 / 视图模式 / 提示 / **refreshKey**）
    useBlueprintDocuments.ts   # 蓝图文档的后端命令（列表 / 装载 / 保存 / 新建 / 删除 / 设为默认 / 恢复 / 静默保存）
    useBlueprintLayerTools.ts  # 层工具接线（切层 / 新增 / 重命名 / 排序 / 删除 / 设为主界面 + 无根层派生）
    useBlueprintGraphEdits.ts  # 图编辑动作接线（新增节点 / 改字段 / 软删除 / 删边 / **连线原子落引用** / 一键整理 / **同步布局**）
    useBlueprintUnlinked.ts    # 未接通节点的面板侧派生（画布灰显与顶部提示用的 key 集合；随 refreshKey 重算）
    blueprintNodeFactory.ts # 新节点工厂（**只追加自身**：不补最小链、**不产生任何边、也不落定引用字段**；
                            #   显式选中的上级只用于 ① key 命名 ② 缺省字段取值——D107/D109）
    blueprintConnect.ts     # 连线落库纯函数（`connectPatch` / `applyConnect`）：**边 + 引用字段一次落好**
                            #   （原子；三条正交轴按父类型分流；子类补缺省 format）——D103/D109
    blueprintPorts.ts       # 端口与边类型契约（**由 `packages/config` 的节点定义表投影**而来）：`portIdFor`（契约）/
                            #   `portIdForRender`（渲染兜底）/ `portDomId`（DOM 标记唯一拼法）/ `connectTargets`（可连端口清单）
    blueprintLabels.ts      # 节点本地化显示层（显示名/摘要/字段标签；画布与属性面板共用）
    blueprintNodeColors.ts  # 节点/边配色纯数据（画布与小地图共用同一份色板；未知/插件类型有中性兜底色）
    blueprintLayers.ts      # 层操作纯函数（新增层自带界面根/重命名唯一/排序/补根）
    blueprintDelete.ts      # 软删除（节点）+ 一次划线批量删除 `softRemoveMany`（原子）+ 层硬删除 removeLayer（D55）
    blueprintSlots.ts       # 画布槽位（就近空槽；**新增节点落位口径，不受"整理"的间距调整影响**）
    blueprintArrange.ts     # 「一键整理」纯算法（**起始节点位置不变**；间距 ≥ 卡片高 + 余量；落位避让孤立节点）
    blueprintGeometry.ts    # 纯几何（视口换算/贝塞尔采样/刀痕命中；D107 追加：端点**四级回落** `resolveEdgeAnchor`、
                            #   `worldToCanvas`、点到折线/矩形距离、`nearestWithin`（就近吸附））
    blueprintMinimapGeometry.ts # 小地图纯几何（包围盒/等比缩放/坐标换算/视口矩形）
    blueprintStructure.ts   # 由当前布局生成结构骨架（单层）+ 跨窗口结构快照
    blueprintLayoutSync.ts  # 「同步布局」纯算法（把**当前页面布局**写回当前层的节点结构；面板换了
                            #   标签组时，面板与其**后续（尾部）节点当作整体**平移；**浮层拥有的子树
                            #   整体排除**——结构父唯一）——D133
    repoDisplay.ts          # 仓库面板的**当前仓库显示名**解析（纯函数：按 repoId 查名字，
                            #   查不到即占位符——**永不回落 repoId**，内部主键不是显示值）
  dialogs/            # 独立窗口对话框
  i18n/               # 多语言（zh-CN / zh-TW / en；键集一致，支持 {name} 插值）
    playerKeys.ts     # 媒体播放器多音轨/字幕/参数侧栏/右键菜单/OSD 三语词条（由 zh-CN/zh-TW/en 引入）
                      #   **D264 起源域拆成三份**（`zh-CN.source.ts` / `zh-TW.source.ts` /
                      #   `en.source.ts`）：`zh-CN.ts` 在程序档的十条文案之后越过了 1200 行的
                      #   硬门禁，而源域的 60 个键**本来就自成一块**。键集一致性**仍由 TS 类型
                      #   强制**——`zh-CN.source.ts` 是 `as const` + `typeof`（键集的**真相**），
                      #   另两语是 `Record<keyof DictZhCNSource, string>`（少一个键 / 多一个键都
                      #   会报错）。搬的是**位置**，不是**内容**：键名与文案一字未改

apps/desktop/src/test_ui/
  TestUiApp.tsx       # 功能测试 UI 入口
  api/                # 按域拆分（与 app_ui 同构）
  types/              # 按域拆分
  panels/             # 各测试面板（同类组件，平铺即可）
```

### 4. 校验方式

- `tools/check-line-count.mjs`：递归遍历 `apps/**/src`、`crates/**/src`、`packages/**/src`，任一 `.ts/.tsx/.rs` 超过 1200 行即失败（跳过 `node_modules`/`target`/`dist`/`gen`）。
- 目录组织在 code review / AI 生成后人工检查：新文件是否落入职责相符的功能目录、同级是否出现职责混杂（**不看数量**）。
- 违反原则的改动不得合并；先重组再提交。

**三道元门禁（2026-12 新增）**——它们不查"某个东西对不对"，查的是"**约束体系本身有没有漏**"：

| 门禁 | 回答的问题 | 失败即意味着 |
| --- | --- | --- |
| `pnpm check:gate-coverage` | 仓库的每个顶层目录、门禁的输入文档、每个 git 钩子、每条 `check:*` 是否都**登记**在覆盖矩阵里 | 有东西**默认落在全部门禁之外**（矩阵在 `tools/gate-coverage.json`，登记一行是唯一成本）。**私人目录**（`archive` / `backups` / `参考`，均被 `.gitignore` 排除）登记在 `privateTopLevelDirs` 里豁免"目录必须存在"那一条——它们只存在于开发机，全新克隆与 CI 上必然缺席（D259）；豁免清单本身由 git 复核（不在 `.gitignore` 里即 FAIL），否则它会变成"删掉任何一条断言"的万能口子 |
| `pnpm check:doc-facts` | 文档里的定量事实（面板数 / 控件种类数 / 蓝图节点类型数 / 迁移文件数）是否**等于代码派生值** | 文档写了过期数字——这类腐坏不会有任何其它门禁发现 |
| `pnpm check:i18n-literals` | 界面会显示的位置（JSX 文本节点 / JSX 裸字符串 / `title`、`placeholder` 等属性）是否还有**中文硬编码** | D27 的「禁止硬编码」被绕过（该门禁自带 `--self-test` 夹具，防止正则写坏后永远 PASS） |

三者共同的取舍：**窄而准**。宁可断言窄、允许少量人审兜底，也不要把门禁做成噪声——
噪声门禁的结局一定是被加一份全局豁免清单废掉。

**断言计数不在文档里手写**（`check:doc-facts` 守护，2026-12）：门禁的断言条数只有
`pnpm check:*` 的运行输出一个真相。文档里凡写「**N** 项断言」一律写**下限**（`≥ N`），
**不得**写精确值——精确值每加一条断言就过期一次，而这里恰恰没有任何脚本会去核对它。
写作口径的正例：`docs/spec/control-standard.md`「`pnpm check:controls`（≥ 43 项）」。
（`check:doc-facts` 对「内置面板数 / 控件种类数 / 蓝图节点类型数 / 迁移文件数」四类
**可派生事实**另有精确校验：它们是代码的派生值、不是快照。）

> **行数契约的适用范围**：`check-line-count` 目前只扫 `src` 目录，因此 `crates/**/tests/` 下的集成测试与
> `tools/**` 的开发期脚本**不在门禁内**；它们仍受"单文件单一职责"约束，但不按 1200 行硬拦。
> 单文件接近/超过 1000 行时**必须**检查是否该拆，且**不得**靠 `include!`/内部 `mod` 把职责藏起来绕过拆分。
> 已有四轮这种检查，结论都写在文件头里：
> - `crates/hp-core/src/blueprint.rs`（曾 996 行：图文档 + 枚举 + 节点结构 + 校验 + 软告警 + 存储行）→ **拆**成
>   `blueprint.rs` / `blueprint_types.rs` / `blueprint_node.rs` / `blueprint_row.rs` / `blueprint_validate/`（D218 按规则族分文件）/
>   `blueprint_warnings.rs`（各自一句话职责，互相不重叠）；
> - `crates/hp-core/src/blueprint_tests.rs`：**第一版结论是"不拆"**（只服务"蓝图"一个功能域）；
>   但随规则增长它涨到 **1217 行、越过 1200 硬上限**，于是改为：`blueprint_tests.rs` 只作为
>   `mod tests` 外壳（12 行），测试项按"视图/结构类"与"校验/规则类"分到
>   `blueprint_tests_structure.rs`（~620 行）与 `blueprint_tests_rules/`（按规则族四分片：`overlay_and_marks.rs` / `edges_and_graph.rs` / `panels_and_classes.rs` / `layers_and_builtins.rs`；D219 之前是单份 1182 行、距上限只差 18 行），
>   用 `include!` 展开进同一个测试模块——**拆的是文件，不是模块**，私有项照旧可测。
> - 2026-09 第四轮（**按"900 行左右"逐个体检**，结论：七个文件都拆）：见下节「本轮拆分记录」。

## 本轮拆分记录（2026-09 第四轮）

触发口径：**所有 900 行左右（≥870 行）的 `src` 代码文件**逐个体检并按职责拆分。
`tools/check-line-count.mjs` 只扫 `src`，因此 `tools/check-panels.mjs`（1435 行）与
`tools/blueprint-node-check.mjs`（1048 行）**本轮不动**（门禁脚本自身没有测试保护）。

| 拆分前（行数） | 拆分后（各自一句话职责） |
| --- | --- |
| `crates/hp-dict/src/tag_lib_db.rs`（1167） | `tag_lib_db.rs` 四库单库句柄（打开 / 元信息 / 只读查询 / 行映射）· `tag_lib_write.rs` 用户库写入（概念与关系）· `tag_lib_set.rs` 跨层聚合查询层 · `tag_lib_db_tests.rs` 四库测试清单（`include!`） |
| `apps/desktop/src-tauri/src/commands/plugin.rs`（1153） | `plugin.rs` 插件包安装·发现·版本回滚 · `plugin_lifecycle.rs` 按仓库启用·禁用·状态·加载 · `plugin_contributions.rs` 三张注册表的插件注册视图 · `plugin_control_channel.rs` 控件通道地基与 schema/业务级校验命令 · `plugin_control_event.rs` 控件事件回传链 |
| `crates/hp-core/src/plugin.rs`（1053） | `plugin.rs` 清单结构与只读访问器 · `plugin_types.rs` 取值域（信任/来源/运行形态/能力/宿主 API 版本）· `plugin_validate.rs` 清单校验 · `plugin_row.rs` 存储行 · `plugin_tests.rs` 测试清单（`include!`） |
| `apps/desktop/src/app_ui/panels/MediaPreviewPanel.tsx`（965） | `MediaPreviewPanel.tsx` 主面板（列表行渲染 + 三种视图容器 + 尺寸 CSS 变量）· `mediaPreviewData.ts` 取数 · `mediaPreviewSession.ts` 设置读取与本会话覆盖 · `mediaPreviewToolbar.tsx` 顶部工具条 · `mediaPreviewActions.ts` 文件操作动作 · `mediaPreviewMenu.tsx` 右键菜单 · `mediaPreviewSelection.ts` 选中集与 `selection_change` 上报（既有：`mediaPreviewCell.tsx` / `mediaPreviewDropdown.tsx` / `mediaPreviewView.ts`）；**2026-10 缺陷 0018 P1-A 再拆三件**：`mediaPreviewPaging.ts` 游标翻页纯逻辑 · `mediaPreviewVirtual.ts` 行/列模型纯函数 · `mediaPreviewVirtualRows.tsx` 行虚拟化共享钩子；**第 6 轮**再拆 `mediaPreviewScroll.ts` 滚动恢复纯逻辑（`check:panels` 的 `MEDIA_FAMILY_FILES` 同步登记这四件） |
| `crates/hp-core/src/blueprint_registry.rs`（870） | `blueprint_registry.rs` 注册表与查询视图 · `blueprint_node_decl.rs` 节点声明取值域与结构 · `blueprint_node_decl_validate.rs` 声明校验与端口推导 · `blueprint_builtin_nodes.rs` 宿主内置 12 种定义表 |
| `apps/desktop/src/app_ui/panels/BlueprintPanel.tsx`（874） | `BlueprintPanel.tsx` 编辑器装配 · `BlueprintDocList.tsx` 文档列表 · `BlueprintToolbar.tsx` 工具条 · `BlueprintJsonView.tsx` JSON 视图 · `BlueprintPalette.tsx` 节点添加面板 · `useBlueprintEditorState.ts` 界面状态 · `useBlueprintDocuments.ts` 文档命令 · `useBlueprintLayerTools.ts` 层工具接线 · `useBlueprintGraphEdits.ts` 图编辑接线 · `useBlueprintUnlinked.ts` 未接通派生 |
| `apps/desktop/src/app_ui/core/AppUiApp.tsx`（872） | `AppUiApp.tsx` 外壳根组件 · `blueprintExecutor.ts` 蓝图动作执行器 · `useBlueprintRuntimeWiring.ts` 引擎生命周期接线 · `overlayHost.ts` 浮层宿主 · `panelDetach.ts` 面板脱窗 · `usePluginRegistrations.ts` 插件注册表重建 · `useShellSettings.ts` 界面偏好 · `useTaskWiring.ts` 任务浮窗接线 · `workspaceBootstrap.ts` 启动装载 · `defaultWorkspaceLayout.ts` 默认首屏布局 |

约定（本轮确立，后续拆分照此办理）：

- **域内再导出保持历史路径可用**：`hp_core::plugin::Capability`、`crate::blueprint_registry::NodeRole`
  这类历史路径由域入口 `pub use` 兜住，拆分对调用方**透明**；调用方无需跟着改 import。
- **测试文件用 `include!` 挂进原模块的 `mod tests`**（`plugin_tests.rs` / `tag_lib_db_tests.rs`）：
  拆的是文件不是模块，私有项照旧可测。
- **门禁跟着代码走**：`tools/control-check.mjs` 等按路径读取源码的断言，必须与被拆模块同批改指针
  （断言内容不变，只改它读哪个文件），否则门禁会因为"文件里找不到符号"而误报。

## 顶层目录草案

```text
HamsterPouch/
  apps/
    desktop/                  # Tauri 桌面应用壳，尽量薄
      src/                    # React UI：core / menu / shared / panels / dialogs / i18n
      src-tauri/              # Tauri 命令入口、窗口/菜单/事件桥接；命令按领域放 commands/
      package.json
      tauri.conf.json
  crates/
    hp-core/                  # 领域模型：仓库、媒体源、虚拟相册、图像、tag、评分
                              # （蓝图域按职责分文件：blueprint.rs 图文档 / blueprint_types.rs 取值域 /
                              #   blueprint_node.rs 结构 / blueprint_row.rs 存储行 /
                              #   blueprint_validate/{mod,fields,classes,state,edges,layers}.rs 硬错误（D218 按规则族分文件）/ blueprint_warnings.rs 软告警 /
                              #   blueprint_migrate.rs 版本迁移 / blueprint_tests.rs 测试夹具）
                              # （蓝图**节点类型注册表**域：blueprint_registry.rs 注册表与查询视图 /
                              #   blueprint_node_decl.rs 节点声明取值域与结构 /
                              #   blueprint_node_decl_validate.rs 声明校验与端口推导 /
                              #   blueprint_builtin_nodes.rs 宿主内置 12 种定义表，D102）
                              # （控件域：control_types.rs 取值域与**类型注册表** / control.rs schema 结构·解析·校验）
                              # （面板域：面板**分类**与**声明参数**取值域（`category` / `has_class` /
                              #   `blueprint_node` / `mount`，RFC 0010 决策 4，随面板注册表实现落地））
                              # （插件域：plugin.rs 清单结构与只读访问器 / plugin_types.rs 取值域
                              #   （信任等级·来源·运行形态·能力·宿主 API 版本）/ plugin_validate.rs 清单校验
                              #   （结构 / 贡献点完备性 / 取值域 / 声明）/ plugin_row.rs 存储行 /
                              #   plugin_tests.rs 测试夹具 / plugin_contribution.rs 贡献点取值域）
                              # （时间域：time.rs 是**时间戳文本的唯一实现** now_iso（D214）——四张库的写入路径、
                              #   插件 LOCK、AI 输出与桥接层都调它；hp-db::now_iso 只是转调）
    hp-db/                    # SQLite 连接骨架：PragmaSet / 前向迁移执行器 / 关库检查点
    hp-repo/                  # 仓库库（每仓库一个文件）：表结构、16 份迁移、领域仓储（D186）
    hp-global/                # 全局配置库：仓库注册表、设置、面板布局、插件注册表（D187）
    hp-pathrule/              # 纯路径规则：前缀排除判定与可见性过滤（无 IO / 无 SQLite，D187）
    hp-dict/                  # tag 词库（TagDictDb / TagLibDb / TagLibSet），D188 起独立成 crate
    hp-scanner/               # 媒体源扫描、变更检测、索引任务、**启动期数据检查**（data_check/，D256：
                              #   format.rs 格式归一 + missing.rs 完整性清理，入口 run_startup_check）
    hp-hash/                  # 内容哈希、感知哈希、哈希算法版本记录
    hp-album/                 # 相册领域：固定型成员、跟随源同步规则（`sync.rs`）、
                              #   同步相册的源目录镜像树（`mirror.rs`，D128）、
                              #   媒体属性继承（`media.rs`）、移动/同级排序与取消同步（D130 / D132）
    hp-fsops/                 # 源间复制/剪切/移动/重命名等真实文件操作
    hp-plugin-host/           # 插件生命周期、权限、宿主 API
    hp-ai/                    # AI 打标接口抽象、任务队列、结果回写边界
    hp-media/                 # 媒体子进程管理、播放控制、ffprobe 元数据、ffmpeg 抽帧、**音频波形图**
                              #   tracks.rs 异步多轨道与外挂字幕/MKV 字体附件探测（`probe_media_tracks`）
                              #   subtitle.rs 内封文本/ASS 字幕窗口（`-copyts`）与全量抽取、字体附件提取、SRT→VTT
                              #   pgs.rs 纯 Rust HDMV PGS (`.sup`) 解码器、PNG 编码与窗口/全量抽取
                              #   hwaccel.rs 内置 FFmpeg 硬件解码后端探测与 FFmpeg 截图兜底（`detect_best_hwaccel` / `capture_video_frame_ffmpeg`）
                              #   decode.rs 图片解码层：进程内 `image` 优先；**进程内无解码器**的
                              #     格式（FFMPEG_ONLY_IMAGE_EXTS：JPEG 2000 / JPEG XL / PSD / PCX /
                              #     SGI / Sun Raster / DPX / FITS / WBMP / XBM / XPM / JPEG-LS / PFM /
                              #     DIB，2026-10-11 / D111）与 AVIF/HEIC 家族走捆绑 ffmpeg 有界解码；
                              #     判据 `needs_ffmpeg_decode` 是**唯一**入口（三处解码点共用）
                              #   svg.rs SVG / SVGZ **进程内栅格化**（2026-10-16 / D112）：`resvg`
                              #     （纯 Rust：`usvg` 解析 + `tiny-skia` 光栅，不开 `system-fonts`）
                              #     —— ffmpeg 对 SVG **有解复用器 `svg_pipe`、无解码器**，因此
                              #     `svg` / `svgz` **不进** `FFMPEG_ONLY_IMAGE_EXTS`，走独立第四档；
                              #     `svgz` 由 `usvg` 按 **gzip 魔数**（1F 8B）解压，与后缀无关；
                              #     画布有**像素上限 100 MP**（`Pixmap::new` 是 `vec![0; w*h*4]`
                              #     且**没有可失败分配**，无上限时畸形自声明尺寸会让进程 abort）；
                              #     尺寸取 `width`/`height`/`viewBox`，全缺时按 CSS 默认 300×300
                              #   thumb_decode.rs **解码与编码小工具**（2026-11-11 从 thumbnail.rs 拆出：
                              #     该文件已顶到 1200 行门禁）：按扩展名判 WebP / JPEG 原子落盘 /
                              #     解码源文件 / 解码失败兜底——只关心"文件 → 像素或字节"，
                              #     不含"走 lowres 还是全解码"的策略（策略在 thumbnail / lowres）
                              #     与落盘原子性仍复用 `thumbnail::{temp_sibling, commit}`
                              #   thumbnail/ 缩略图生成（D215：1142 行的单文件拆成目录，外部 crate::thumbnail::… 路径不变）
                              #     mod.rs 只做模块文档与再导出；atomic.rs 同目录临时文件 + rename 的唯一实现；
                              #     video.rs 视频首帧与抽帧过滤链（VIDEO_BLACK_SKIP_WINDOW）；image_pipeline.rs 图片档梯 +
                              #     全分辨率预览 + WebP 编码（不叫 image.rs：子模块名会遮蔽 image crate，use super::* 之后
                              #     image::RgbImage 直接失配）；tests.rs 700 行用例原样搬出。check:media-structure 5 条钉住划分。
                              #     图片缩略图（WebP 三级降级）+ 视频首帧（JPEG）；
                              #     视频**跳过片头黑屏**（D143）：一条 `blackframe` + `metadata`
                              #     过滤链在一次 ffmpeg 内完成，输入侧 `-t` 限窗 5 s；窗口内全黑
                              #     则回退到原首帧命令（判据是临时文件是否存在，不是退出码）；
                              #     `generate_image_preview` 的 **SVG 分流必须在 ffmpeg 快路径之前**
                              #     （生产恒传 Some(ffmpeg)，顺序反了 = SVGZ 在查看器里一片空白）
                              #   lowres.rs 大 JPEG 缩略图的 **ffmpeg `-lowres` 快路径**（D148 /
                              #     缺陷 0018 §4.2 ②）：六道闸门按像素分流（jpg 扩展名 / 有 ffmpeg /
                              #     有界请求 / 短边 ≥ 2×max_dim / ≥24 MP / **SOF 分量=3**——CMYK 实测
                              #     两路径反相不一致会偏色，灰度语料未覆盖，一并排除）；档位 = 最小 L
                              #     使两轴 ceil(dim/2^L) ≥ max_dim；9000² 约 2.8×、1536² 反而慢 6 倍
                              #     故小图保持进程内；失败即回退既有路径，接入点唯一在
                              #     `thumbnail::decode_thumbnail_src` 顶部（扫描期与按需同一个函数）
                              #     **2026-11-11 / 缺陷 0043 阶段 3**：判据 4/5 可直接吃索引里的
                              #     `files.width`/`files.height`（`should_use_lowres_known`），
                              #     命中即**完全不读文件头**（此前每张缩略图都要读一次头）；
                              #     未传或不可用才回退读头——宁可多读一次，也不按坏值放行
                              #   waveform.rs 音频**波形图**（2026-10-17 / D115）：ffmpeg
                              #     `showwavespic` 出一张 **PNG**（实测**透明背景** alpha=0 ⇒
                              #     三套主题共用一张图，不生成第二套）；实测**逐字节确定性**
                              #     （⇒ 按内容哈希缓存）；只出一种尺寸 `WAVE_SIZE`（1200×240，
                              #     三处面板共用同一张，避免第二条取图命令与第二个缓存）；
                              #     落盘复用 thumbnail 的**原子写**（temp + rename，并行安全）
                              #   artwork.rs **音乐播放器的取料**（2026-11-13 / D165、D167）：内嵌封面
                              #     （ffmpeg `-map 0:v:0 -frames:v 1`，等比缩到长边 640 的 JPEG；
                              #     没有视频流时 ffmpeg 以 "matches no streams" 退出，按"没有封面"
                              #     而不是错误处理）、同目录同名图片（jpg/jpeg/png/webp/bmp 优先序）、
                              #     同目录同名 `.lrc` 定位——只做"找文件/抽一帧"，编码判定交给 hp-book
                              #   tags.rs 音频标签（2026-11-13 / D167）：`ffprobe -print_format json
                              #     -show_entries format_tags` 读 `title` / `artist`（大小写与
                              #     `album_artist` 都认）；**索引里没有标签字段**，所以播放时按需读、
                              #     不落库；读不到只是 `None`，播放器回退到文件名切分
                              #   + 歌词（2026-11-13 / D168）：`AudioTags.lyrics` 从 `LYRICS` /
                              #     `UNSYNCEDLYRICS` / `SYNCEDLYRICS` / `LRC` 等键取；值若是一段
                              #     JSON 再取其中 `lyrics` / `lrc` 字段；按**字符**截断 20 万
                              #     （中文按字节切会切碎）。微云 flac 的歌词就整段在 `LYRICS` 标签里
    hp-book/                  # 电子书元数据 / 封面 / **正文 + 目录**解析（EPUB = ZIP + OPF；txt/md 需判编码）
                              #   自实现最小 ZIP 读取器（zip.rs）+ 极简 XML 取值（xml.rs）+
                              #   EPUB 元数据解析（epub.rs）+ 封面格式判定（cover.rs）+ 格式分发（meta.rs）；
                              #   **目录（2026-10-16，D113）**：toc.rs —— EPUB 的 nav（EPUB3）→
                              #     NCX（EPUB2）→ 各章 `<title>` 兜底；**纯文本的小说章节规则**
                              #     （`第<数字><章回节篇卷…>` / 英文章节 / 楔子序章番外；另有
                              #     "不超 60 字 / 不以句读收尾 / 第+数字后必跟量词"三条防误判约束）；
                              #     Markdown 的顶层标题块。游标与 `book.content` **同语义**
                              #     （字符偏移 / 章节序号 / 块序号），`read_epub_toc` / `text_toc` /
                              #     `markdown_toc` 与 `hp_book::TocEntry`；
                              #   **正文（2026-10-09 txt/epub；2026-10-10 追加 md 渲染，D100）**：
                              #   block.rs **共用的块模型**（BookBlock / BookSpan / SpanStyle / ColumnAlign；
                              #     EPUB 与 Markdown 都产出它 ⇒ 前端只有一份渲染器）、
                              #   inline.rs 行内累积 + HTML 片段扫描（两格式共用；丢弃深度**跨事件**存活
                              #     ——pulldown 把 `<script>alert()</script>` 拆成 InlineHtml+Text+InlineHtml）、
                              #   text.rs 纯文本判编码与分页（BOM → UTF-8 合法性 → chardetng →
                              #     GBK 可解码性兜底；实测语料 14 本无一带 BOM、7 GBK + 7 UTF-8）、
                              #   epub_text/ 把章节 XHTML 过**受控白名单**转成类型化块（D216 从 1190 行单文件拆出）：
                              #     mod.rs 模块文档 + EpubSectionRead + read_epub_section（公开入口就这三个再导出）；
                              #     blocks.rs 图片/图注抽取 + 行内状态机 + 逐标签主循环（blocks_from_xhtml）；
                              #     spine.rs SpineRead / read_spine（OPF 只读一次，目录解析共用）；tests.rs 725 行用例。
                              #   markdown.rs 把 CommonMark + GFM 转成**同一套**块（pulldown-cmark 只产出
                              #     事件流，`html` 特性**刻意不开**；图片按文档目录解析并确认在盘）、
                              #   markdown_tests.rs 测试独立成文件（守 1200 行）；
                              #   **正文不是 HTML**：渲染它要么 dangerouslySetInnerHTML（不接受）要么白名单，
                              #   白名单做在解析侧；**不引入 `zip` crate**（D20 依赖本地化），
                              #   解压走已在依赖树里的 flate2；
                              #   **流式读（2026-10-18，D116-R3）**：text_stream.rs —— 纯文本正文
                              #     按字符偏移**只读该页窗口**（`read_text_page_window`）、目录**流式扫描**
                              #     （`text_toc_stream`）、总字数流式统计（`scan_text`）；**任何一次调用都
                              #     不得读入整本**（旧"整本解码 + 单本缓存"实测内存 5 GB+ 卡死）；
                              #     定位靠**有界锚点表**（每 64 KiB 一条，全局最多 4 张 ⇒ 常驻 ≤512 KiB），
                              #     连续扫描必须用 `CarryCounter` 带块尾残余（丢残余会永久丢字符）；
                              #   **打开速度（2026-10-19，D116-R4）**：zip.rs 由"整本 `fs::read` 进内存"
                              #     改为**按需定位读**（`Source::{Memory,File}`；`open` 只读尾部 EOCD 窗口
                              #     与中央目录，条目用平台 `read_at`/`seek_read` 定位读、不移动文件指针
                              #     ⇒ `&self` 并发读安全）。旧前提是"封面解析是一次性操作"，阅读器落地后
                              #     一本 EPUB 打开会走 meta/toc/content 三条入口、各 open 一次，前提消失；
                              #     `read_epub_section` 同时删掉无人消费的 `titles` 全章预扫描；
                              #     toc.rs 的标题识别加"首字符可能起头"预筛（见决策 D116-R4）
    hp-pdf/                   # PDF 的**封面（首页栅格化）/ 逐页栅格化 / 元数据**（2026-10-11 / D110）
                              #   lib.rs 模块文档与公开出口、open.rs 打开与**降级口径**（坏文件 / 加密 →
                              #     None 而不是 Err；只有读盘失败是 Err）、
                              #   render.rs 缩放口径（目标像素宽 + **只夹 4 倍上限**，大页面照常缩小）、
                              #     白底渲染（PDF 页面没有底色，透明背景在深色主题下会变成黑底黑字）、
                              #     解预乘（hayro 的 Pixmap 是预乘 RGBA，编码前统一还原）、
                              #   encode.rs RGBA → JPEG（质量 90，阅读用图；与 hp-media 的降级路径同款）、
                              #   meta.rs 作者 / 主题（PDFDocEncoding / UTF-16 BOM）+ **封面 = 第一页**
                              #   **纯 Rust（D20）**：用 `hayro` 0.8（forbid(unsafe_code)、Apache-2.0 OR MIT、
                              #     随 crate 附带 14 个标准字体的宽松许可替代品），**不引入 pdfium / mupdf**
                              #     ——那两个都要运行期原生库。特性 embed-fonts + embed-cmaps **必须保留**
                              #     （关掉它们中文 PDF 会整页变成豆腐块），simd 关掉（只是加速档）
                              #   **与 hp-book 分开成 crate**：两者没有任何共用逻辑（一个是文本流白名单
                              #     转换、一个是光栅化器），合并只会让 hp-book 平白背上 hayro 那棵依赖树
    hp-dto/                   # 跨层 DTO（前端 shared-types 由这些类型生成；`src/lib.rs` 按域分组、
                              #   `src/player.rs` 承载媒体播放器多轨道、流会话、字幕与截图 DTO
                              #   `src/bin/generate.rs` 负责导出）。桥接层必须直接用这里的类型
                              #   **D264 起程序域单独成文件**（`src/program.rs`）：`lib.rs` 在按需扫描的
                              #   五个类型之后越过了 1200 行的硬门禁，而程序域**自成一块**
                              #   （候选 / 登记 / 档案 / 启动 / 按需扫描）。搬的是**位置**，不是
                              #   **内容**——类型与字段一字未改，生成的 TS 也逐字相同
                              #   （`generate.rs` 的导出清单按 `hp_dto::X` 的路径引用，与它们住在
                              #   哪个文件无关）
    # hp-core/examples/check-blueprint.rs：蓝图体检小工具（stdin 读 JSON，打印解析/硬错误/软告警），
    #   不属于产品运行路径；`check-line-count` 只扫 `src`，因此它不受 1200 行门禁约束。
    # hp-book/examples/book_open_bench.rs：**打开图书的耗时基准**（2026-10-19 / D116-R4）。
    #   `cargo run --release -p hp-book --example book_open_bench -- <目录>`；txt 分
    #   `scan=` / `toc=` / `page0=` 三列（差值即标题识别成本）、epub 分 `toc=` / `sec0=`、
    #   md 分 `toc=` / `page0=`。**接目录参数、不写死本机路径**，谁都能复现决策里的数字；
    #   动 text_stream.rs / toc.rs / zip.rs 前后各跑一次，不要靠体感判断快慢。
  packages/
    ui/                       # 可复用面板组件、布局组件、设计 tokens
    shared-types/             # 由 Rust 类型生成的前端共享类型，生成文件必须标记来源
                              #   （marker：`// @generated by hp-dto (ts-rs) — DO NOT EDIT` + source + regenerate）
    config/                   # 前端共享配置、常量、面板注册表类型、布局类型
      panels.ts               # **面板注册表**（RFC 0010 决策 4：内置 17 个 + 插件可注册；`category` /
      playerPanelSettings.ts  # 媒体播放器 `panel.player.*` 视觉/EQ/字幕/OSD 偏好项定义（由 `panels.ts` 引入）
                              #   `has_class` 有无类目 / `blueprint_node` / `settings` / `mount` / `origin`）
      settings.ts             # 应用设置键与默认值（「全部设置」设置注册表，`docs/spec/settings-standard.md`）
      blueprint.ts            # 蓝图图文档类型 / 分层工具 / 解析层校验 / 用户保存与旧默认识别（取值域再导出）
      blueprintValues.ts      # 蓝图**取值域**（枚举清单与固定常量 + 判定函数；被 blueprint.ts 再导出）
      blueprintNodes.ts       # 蓝图**节点定义表**（节点标准第 2 节：字段/取值域/父子/事件；画布与解析共用）
      blueprintOverlay.ts     # 浮层外观档位与相对定位纯函数（RFC 0007：这类纯函数落在 config）
      blueprintDefault.ts     # 内置默认蓝图 DEFAULT_BLUEPRINT（Rust 夹具的唯一来源）
      layoutDefault.ts        # 出厂默认布局 DEFAULT_LAYOUT_LAYERS（按蓝图层存放；与 DEFAULT_BLUEPRINT 逐层配对，D158）
      controlKinds.ts         # 控件取值域（26 种 kind / 事件谓词表 / 各类档位清单）
      controlRegistry.ts      # 控件**类型注册表**（每种 kind 的专属字段/事件/是否容器）
      control.ts              # 控件 schema 类型、解析层校验、业务级校验、事件载荷
      index.ts                # 包入口：`export *` 汇总上面各模块（消费方只认包入口）
  plugins/
    system/                   # 系统插件源码与打包输入（随应用发布；运行时插件目录在 app_data/plugins）
      python-core/            # Python 核心 system 插件：宿主基础设施，提供随包 Python 解释器并拉起 Python 插件
                              #   （`runtime/` 与 `bin/*.exe` 是构建产物、不入库；打包自检 fail-closed）
    examples/                 # 插件示例与接口夹具，不放核心逻辑
    # 插件分发与打包产物不入库：Rust 插件走 .zip 二进制包（RFC 0009）
  external-cli/               # 外部 CLI 程序（ffmpeg 等编解码工具），随应用捆绑发布（D14）。
                              #   **入包方式**：`tools/package-build.mjs` 复制到包内 exe 同级
                              #   （dev 走 NTFS 硬链接省盘、release 真实复制），与仓库内布局
                              #   同构 ⇒ 运行时 `find_upwards` 从 exe 目录第一跳命中，
                              #   包整夹搬走仍可用。
                              #   ffmpeg 只带**运行时子集**（bin\ 全部 + LICENSE.txt），
                              #   ffplay.exe / doc / include / lib / presets 不带。
                              #   **不含 mpv**（D162 移出资产 / D163 删休眠代码 /
                              #   D242 清打包链）：打包链里没有任何读该目录的代码。
                              #   mpv 是**可选**资产（2026-11-11 / D162 起资产已移出
                              #   仓库 ⇒ 新克隆与 CI 没有）：存在则入包、缺失则跳过，不裁剪。
                              #   门禁：`pnpm check:bundled-runtime`
  docs/
    architecture/             # 文件架构、总体架构、决策清单
    rfc/                      # 决策记录（0001–0012；0011 = 布局预设与仓库绑定，0012 = 程序自更新）
    spec/                     # 模块技术规范（control-standard / panel-standard / settings-standard /
                              #   blueprint-node-standard / plugin-standard / commands-events / module-boundaries …）
    roadmap/                  # 实施路线图
    issues/                   # **缺陷与已知问题登记**（编号 NNNN；准入判据见该目录 README：
                              #   违反已确认决策/已定稿规范，或造成数据损坏。「还没做」属 roadmap 不属此列）
  tools/                      # 开发脚本、校验脚本、迁移检查
                              # 自检脚本（`pnpm check:*`）：蓝图 runtime/delete/engine/nodes/**connect**/geometry/slots、
                              #   控件标准 `control-check.mjs`（Rust↔TS 注册表、渲染覆盖、文档一致性）、
                              #   **布局结构 `layout-check.mjs`**（grid.root 必须是 branch 等 dockview 不变量）、
                              #   行数与文档状态。节点/控件夹具目录**只由脚本产出**，不手工维护。
                              #   **`check-status.mjs`**（`pnpm check:status`）：守护 `docs/architecture/
                              #   implementation-status.md` 的机械一致性（§1↔§2 计数与状态分布、状态取值、
                              #   `路径:行号` 引用可解析且在界内）；权威描述见该文档第 5 节。
                              # **真机验证器**（无头 Edge + 仓库真实 CSS，手工跑，不是 `check:*`）：
                              #   `reader-layout-verify.mjs` / `reader-typography-verify.mjs`（D116 纸张与
                              #   排版档位）、`settings-overlay-hittest-verify.mjs`（D141 用
                              #   `document.elementFromPoint()` 量「全部设置」浮层有没有被浮动层抢走指针；
                              #   三个夹具含**回退即红**对照——把层级按回旧值必须复现缺陷）、
                              #   `filmstrip-layout-verify.mjs`（D147 / 缺陷 0041 量胶片栏自适应视图：
                              #   单元不溢出客户区 / 无第二条滚动条 / 外框比例对齐 76e073a 原视图，
                              #   26 项；`HP_FILM_CROSS_MODE` / `HP_FILM_EXTENT_MODE` 两个回退旋钮
                              #   各自复现修复前的红）、
                              #   `real-interaction-verify.mjs`（D148 扩展真机验证：真实 app +
                              #   WebView2 CDP，六交互面 16 项——媒体预览翻页计数收敛 / 右键定位与
                              #   关闭 / 相册建删 / 真实 DataTransfer 拖拽入相册 / 查看器键盘翻页与
                              #   序列后台翻完 / 胶片栏有界窗口 + 深处跳图；语料 = real-source-prep
                              #   写入的 4700 张真实照片。**缺陷 0042（分页游标键名蛇形 → 真机翻页
                              #   从未生效）就是这条链首跑抓到的**——夹具桩测不到真实序列化）
                              # **版本号工具 `version.mjs`**（D140 / D230，纯 Node 无依赖，`pnpm version:next` /
                              #   `pnpm check:version`）：版本事实在 `tools/versions.json` 的 `release` / `dev`
                              #   两个字段里，CLI 用全局 `--pipeline dev|release` 选管线（缺省 release）：
                              #   `--current` 显示、`--next` 预览 +1、`--write <v>` 指定、`--apply` 按 `HP_VERSION`
                              #   或 +1 落盘、`--verify` 校验三处发布副本与 `versions.json` 一致。
                              #   **开发管线**是四段 `X.Y.Z.A-Alpha`，`bumpDev` 只把 A 段 +1，后缀必须是 -Alpha（D231：
                              #   自动推导时三段会重新对齐到当前发布版本，避免长期各走各的越差越远）
                              #   （大小写不限）；**发布管线**是 `X.Y.Z`，`bumpPatch` 只把 Z 段 +1，后缀（`-beta`
                              #   或无）与 `+build` **逐字保留**，并**拒绝 -Alpha**（那是开发管线独占的）。
                              #   写开发版本只动 `versions.json` 的 `dev` 字段，**不碰**任何发布副本；写发布版本
                              #   才派生三处（`tauri.conf.json` / 桥接 `Cargo.toml` / `apps/desktop/package.json`），
                              #   用**定点替换而非 `JSON.stringify`**（后者会把 `"scope": ["**"]` 展开成多行，
                              #   产生与版本无关的 diff 噪声）。
                              # **构建编排 `build.mjs`**（D230 / D231）：`pnpm app:build` = `--pipeline dev`、
                              #   `pnpm app:release` = `--pipeline release`；一次只跑一条管线，把 `HP_APP_VERSION`
                              #   与 `HP_APP_PIPELINE` 传给 tauri 与打包脚本——四段版本就这样绕过 cargo 的三段限制。
                              #   **版本号只在真实编译时落盘**（D231）：`--dry-run` 与 `HP_SKIP_TAURI_BUILD=1` 都不写
                              #   `versions.json`，编译失败则把版本号回滚到编译前的值——避免「版本升了、产物却没
                              #   出来」的悬空版本，也保证只提交代码不动版本号。两条管线的偏差由 `version.mjs` 的
                              #   `pipelineDrift()` 判定：`X.Y.Z` 相差 ≤1 只说明，>1 或 major/minor 不同打警告；
                              #   发布管线在编译前必须由开发者确认版本号（交互终端输 `yes`，回车取消，输别的合法
                              #   版本号则改用它；`CI=true` 与 `--yes` 跳过确认）。
                              #   **两条管线的默认推导不同**（D232）：开发管线默认 `A` 段 +1（迭代密，每次构建
                              #   都该有个新号）；发布管线默认**沿用当前版本**，重打同一个版本不会莫名抬号，要发新号
                              #   得显式 `--bump`（或 `--version` / `HP_VERSION` / `HP_BUMP=1`）。默认值由纯函数
                              #   `defaultBump(pipeline)` 决定，决策逻辑抽在纯函数 `decideVersionPlan()` 里，
                              #   `node tools/build.mjs --self-test`（`pnpm check:build-plan`）把这条口径钉死。
                              # **发布产物命名 `artifact-name.mjs`**（D153，纯 Node 无依赖，`pnpm check:artifact-name`）：
                              #   `--version <v> [--zip]` 打印 `Hamster-Pouch-v0.1.1-beta-Windows-x64-Portable.zip`
                              #   形式的产物名（五段：软件名-版本-平台-架构-安装方式；版本段也接受开发管线的四段
                              #   `0.1.1.1-Alpha`），`--self-test` 做纯函数自检。
                              #   是**唯一命名源**——`release.yml` 的 zip 名、artifact 名、Release 资产路径都向它取；
                              #   逐段字符集校验，版本先过 `version.mjs` 的 `normalizeVersion` 再摘 `+` 构建元数据。
                              # **随包插件资产**（D156）：`bundled-assets.json` 是唯一事实源
                              #   （`release: "plugin-assets"` + 资产的 `sha256`）；
                              #   `fetch-bundled-plugin.mjs` 下载该资产 → 比对 sha256 → 解包到临时目录
                              #   → 用内置公钥验签 → **整目录替换** `plugins/system/python-core`
                              #   （`--from <zip>` 本地演练 / `--dest <dir>` 换落地目录）；
                              #   `verify-plugin-signature.mjs <插件目录>` 是纯校验：签名、逐文件哈希、
                              #   以及「清单外的多余文件」——公钥**从 `hp-plugin-signing/src/lib.rs`
                              #   的 `BUILTIN_PUBKEY_HEX` 解析**，不读 pem（读 pem 等于允许信任锚漂移）。
                              # **自更新资产指纹 `assets-rev.mjs`**（RFC 0012 决策 4，`pnpm check:assets-rev`）：
                              #   `sha256(sorted("<相对路径>:<字节数>:<sha256>\n"))[0..16]`，覆盖 `external-cli/**`、
                              #   `plugins/system/**`、基底词库。**只纳入内容**——不纳入 mtime / BUILD-INFO（那两样
                              #   每次构建都变，纳入后「资产没变」会被误判成「变了」，客户端每次启动都提示整包）。
                              #   写入方：`package-build.mjs` 的 `writeAssetsRev`（**dev 与 release 两条管线都写**——
                              #   读取方只认「exe 旁边有没有这个文件」，只写发布包的话开发期一次也测不到）。
                              # **`gen-manifest.mjs`**（决策 2）：从构建产物生成 `latest.json`；assets_rev
                              #   **读包内的 assets-rev.txt 而不重算**（两处各算一次必然漂移）。
                              # **`check-manifest.mjs`**（`pnpm check:manifest`）：11 项静态门禁——schema、
                              #   版本与 `versions.json` 逐字一致、两个 sha256 形状、两条 URL 白名单、
                              #   assets_rev 形状、包名取自 artifact-name。这是「忘了回写 latest.json 就永远
                              #   收不到更新」这条静默失效通道的唯一防线。
                              # 修数据工具（默认 dry-run，需 `--apply` 才写库，写前自动备份到 `backups/`）：
                              #   `fix-layer-layout.mjs`（给缺布局的层补该层专属布局）、
                              #   `fix-blueprint-home.mjs`（把某层标为主界面并清掉"上次所在层"）。
  Cargo.toml
  package.json                # pnpm workspace 根配置
```

## 依赖方向草案

允许方向：

```text
apps/desktop -> packages/ui -> packages/shared-types
apps/desktop -> src-tauri -> crates/*
crates/hp-* -> hp-core
hp-scanner/hp-album/hp-ai -> hp-repo（RepoDb）+ hp-pathrule（排除判定）
hp-media -> hp-core（媒体任务模型；不碰任何库 crate）
hp-repo/hp-global/hp-dict -> hp-db（开库 / 迁移 / 检查点）；hp-repo 另依赖 hp-pathrule
hp-book -> hp-core（只用 HpError/HpResult；纯文件格式解析，不碰数据库、不碰 Tauri）
hp-pdf -> hp-core（同上；纯 PDF 栅格化与元数据，**不依赖 hp-book**——两者没有共用逻辑）
hp-plugin-host -> hp-core + hp-global（只要全局配置库，D187）
hp-fsops -> hp-core + hp-repo（D188）
hp-dto -> hp-core（跨层 DTO；由 ts-rs 生成 packages/shared-types）
```

禁止方向：

- `hp-core` 依赖任何 Tauri、React、SQLite、文件系统细节。
- UI 直接读写 SQLite；必须经过 Tauri 命令/事件。
- 插件直接操作数据库或文件系统；必须经过宿主 API。
- 插件创建自由 React 组件、自定义 CSS/配色或独立窗口；控件（面板**内部**的标准 UI 单元）必须走 `docs/spec/control-standard.md`。**注册权（RFC 0010 决策 2）**：插件**可以**注册**面板**与**蓝图节点类型**（纯声明式，命名空间 `plugin.<plugin_id>.<local_id>`，不落库），**不可以**注册**控件**（26 种 `kind` 是宿主内置白名单）。**「浮动控件」类别已于 2026-09 取消**，浮层由蓝图的 `overlay` 容器承载。
- `src-tauri` 内堆积业务规则；它只做参数校验、权限检查和调用 crate。

## 1200 行规则的执行方式

- 任一代码文件接近 1000 行时，必须在 code review 或 AI 生成后检查是否应拆分。
- 拆分优先级：按领域职责拆 > 按算法步骤拆 > 按 UI 区块拆。
- 不允许为了规避行数把逻辑塞进 `.ts/.rs` 的深层嵌套闭包或内部模块。
- 文档、生成的类型文件、锁文件不受该规则限制，但生成文件必须标记来源。

## 实现注意

- 面板布局表放全局配置库，每行带 `repo_id`；读取布局时必须按当前仓库过滤。
- 桌面应用构建走 `pnpm app:build`（开发管线）或 `pnpm app:release`（发布管线），两者核心都是 `tauri build --no-bundle` 加按管线的打包，**不要直接用 `cargo build --release`**：前者会重新打包 `apps/desktop/dist` 前端产物并嵌入二进制，后者在前端已构建过时会认为资产未变而**静默沿用旧的内嵌产物**，表现为"改了前端但运行的是旧界面"。
- **换图标必须逼 `build.rs` 重跑**（D125）：`tauri_build` 的 `cargo:rerun-if-changed` 只盯 `tauri.conf.json` 与 `capabilities`，**不盯 `icons/icon.ico`**；只换图标文件时构建脚本不重跑，链接沿用旧 `resource.lib` ⇒ **"编译成功"但 exe 里还是旧图标**。做法：换完 `apps/desktop/src-tauri/icons/icon.ico` 后 `touch apps/desktop/src-tauri/tauri.conf.json`（只改 mtime、内容不变，git 仍干净）再 `pnpm app:build`，最后取 exe 内嵌帧与 `icon.ico` 的 32px 帧逐像素比对确认（`magick compare -metric AE` 应为 0；取帧用 `[System.Drawing.Icon]::ExtractAssociatedIcon`）。
- **应用图标只有一处**：`apps/desktop/src-tauri/icons/icon.ico`（七帧 16/24/32/48/64/128/256、全部 32 位，256 帧为 PNG 载荷）。`tauri.conf.json` 没有 `bundle` 段、构建走 `--no-bundle`，故 PNG 组与 `.icns` 非必需；前端**唯一**的引用点是「关于」页（D140-R1：`AboutPanel.tsx` 直接 `import appIconUrl from "../../../src-tauri/icons/icon.ico"`，Vite 认 `*.ico` 资产、WebView2 能原生解码该 ICO 的 256×256 帧，因此不需要 PNG 副本，也不新增第二份二进制）⇒ 这个 `.ico` 就是唯一品牌面。**不要用 ImageMagick 的 ICO writer 生成它**——它会把小帧降成 8 位调色板 DIB，透明只剩 1 位 AND mask，圆角发毛（详见 D125）。
- 前端资产文件名带内容哈希，重建后旧哈希文件会被删除；若 WebView2 缓存了旧 `index.html`，可能引用已删除的 chunk 而白屏，排查时可清理 `%LOCALAPPDATA%\<identifier>\EBWebView`。
- 打包运行（无 devtools）下排查前端链路的诊断通道：前端调用 `debug_log` 命令，日志追加到应用数据目录 `debug.log`。
- git 插件更新保留旧插件包目录；回滚是目录切换，不依赖网络。
- 系统/受信动态库插件使用 C ABI + 版本化结构体；`community`/`local-dev` 不允许动态库。
- WASM 插件有资源限额、按仓库授权、纯数据输出，并只允许受控查询宿主函数；运行时为 `wasmi`（D42）。
- 来源由宿主判定，manifest 不得自称 `system`；`system` 等级必须持主线仓库构建者签名（D40）。
- Rust 插件走 `.zip` 二进制包，不做源码分发；Python 插件由 Python 核心提供环境后走源码分发（D38/D39）。
- 插件控件标准先于插件 UI 实现落地：`docs/spec/control-standard.md`（「浮动控件」已于 2026-09 取消，浮层改由蓝图 `overlay` 容器承载）。
- **面板注册表与蓝图节点注册表不得用"先到先得"消歧**（RFC 0010）：插件注册项**必须**是 `plugin.<plugin_id>.<local_id>`，宿主内置项用裸 id，形式本身保证不冲突；宿主不接受任何覆盖内置项的路径。
- **插件缺失不得绑架用户数据**（RFC 0010 决策 6）：蓝图里引用了未安装/未启用插件注册的面板或节点类型时，按**未接通**处理——软告警 + 画布灰显 + **允许保存** + 节点与边原样保留 + 插件恢复后自动恢复。**不要**把它做成硬错误。
- **「全部设置」不是蓝图层**（RFC 0010 决策 7）：它是应用级系统界面，**不进 `blueprints` 表、不受蓝图引擎管辖、不参与布局预设（`layout_presets` / `layout_bindings`）**；设置值只写全局库 `app_settings`，不新增库表。
- 插件运行时目录不使用 Windows Roaming 目录（插件与原生依赖可能数百 MB）。
- 文件变更监听采用 watcher + 定期全量校验；watcher 事件丢失必须触发重扫。

## 漫画与作品档案模块（2026-12）

- `crates/hp-manga/`：压缩包（ZIP/CBZ、7z/CB7、RAR/CBR）探测与按页读取、文件夹章节聚合、自然排序、PDF 桥接。
- `crates/hp-heif-ffi/`：独立 C ABI 动态库（`hp_heif.dll`），隔离 `libheif` / `aom` / `libde265` 静态体积；宿主经 `hp-media/src/heif_loader.rs` 动态加载，缺失时降级 FFmpeg。
- `crates/hp-doc-worker/`：独立常驻工作进程（`hp-doc-worker.exe`），经 stdin/stdout JSON-RPC 承载 `hp-pdf` 与 `hp-manga` 解析及漫画封面 `.thumb.webp` 压缩（60s 空闲退出、崩溃自动重启）。
- `crates/hp-media/src/cache_gc.rs`：运行时缓存统计、TTL + 优先集 LRU 90% 水位清理、命中 `mtime` 节流续期与 `debug.log` 轮转。
- `apps/desktop/src-tauri/src/{cache_manager,doc_worker,ffmpeg_resolver}.rs`：桌面端缓存后台治理、`hp-doc-worker` 客户端、FFmpeg 动态解析与热重载运行时。
- `apps/desktop/src/app_ui/settings/SystemStoragePanel.tsx`：「全部设置 → 系统与存储」面板（缓存配额/清理与 FFmpeg 路径配置）。
- `crates/hp-dto/src/work.rs`：漫画、作品档案、阅读会话与父子标签跨层 DTO。
- `apps/desktop/src-tauri/src/commands/manga/`（`mod.rs` / `pages.rs` / `cover.rs`）：`manga.*` 命令族。
- `apps/desktop/src-tauri/src/commands/work.rs`：`work.*` 命令族。
- `apps/desktop/src-tauri/src/mcp/work_tools.rs`：漫画与作品档案 MCP 工具集。
- `packages/config/src/panelMcpPlans.ts`：全部 26 个内置面板的蓝图角色与 MCP 工具规划单一事实来源（含 `SYSTEM_DOMAIN_MCP_TOOLS`）。
- `apps/desktop/src/app_ui/core/useMcpUiBridge.ts`：MCP 实时 UI 控制事件桥接（`panel.focus` / `viewer.open` / `bookreader.open` / `mangareader.open` / `music.play` / `layout.changed`），纯函数抽取在同级 `mcpUiBridgeHelpers.ts`（单测 `useMcpUiBridge.test.ts`）。
- `tools/check-mcp.mjs`：MCP 工具表、AI 助手去重、面板规划登记与文档计数对账门禁（`pnpm check:mcp`）。
- `apps/desktop/src-tauri/src/assistant/blueprint_guide.rs`：注入 AI 助手 system prompt 的面板对象联动说明。
- `apps/desktop/src-tauri/src/gpu_pref.rs`：启动期 WebView2 GPU 偏好注入（只读预读 `ui.gpuPreference`，拼接 `--force_high_performance_gpu` / `--force_low_power_gpu`，默认独显优先、核显自动回退）。
- `apps/desktop/src/app_ui/panels/mangapreview/`：漫画预览面板（含 `mangaPreviewHelpers.ts` 封面尺寸/筛选/排序纯逻辑）。
- `apps/desktop/src/app_ui/panels/mangaprofile/`：漫画档案面板。
- `apps/desktop/src/app_ui/panels/mangareader/`：漫画阅读器面板。
- `apps/desktop/src/app_ui/panels/bookprofile/`：图书档案面板。
- `apps/desktop/src/app_ui/panels/workprofile/`：作品档案共享组件（`WorkProfileShell.tsx`、`workProfileHelpers.ts`）。
- `apps/desktop/src/app_ui/panels/shared/parentChildTags.ts` / `ParentChildTagSection.tsx`：父子标签预设（`aa：bb cc`）与 A4 去重分区。
