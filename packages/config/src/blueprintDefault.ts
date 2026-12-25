/**
 * 蓝图**内置默认图**（RFC 0007 决策 5 / D32 / D47 / D51）。
 *
 * 权威来源只有这一处：本文件的 `DEFAULT_BLUEPRINT` 常量；Rust 侧夹具由
 * `pnpm generate:blueprint-fixture` 从它生成（`crates/hp-repo/tests/default_blueprint.json`，
 * `include_str!` 引用）。两侧不得手工各写一份。
 *
 * `makeEmptyBlueprint` 是新建蓝图起步用的空文档；`forUserSave` / `isObsoleteDefaultBlueprint`
 * 属版本升级语义，留在 `blueprint.ts`（与 `DEFAULT_BLUEPRINT_VERSION` 同处）。
 */

import {
  BLUEPRINT_SCHEMA_VERSION,
  DEFAULT_BLUEPRINT_VERSION,
  type BlueprintGraph,
  type BlueprintNode,
} from "./blueprint";

// ============================== 内置默认蓝图 ==============================

/**
 * 内置默认蓝图 v13：**与随包的「出厂布局」同一份编辑**（RFC 0007 / D155 / D271）。
 *
 * - **2 层 / 143 节点 / 142 边**；
 * - 通过内置 MCP 服务在真实开发包中校验（0 错误 / 0 告警）并直接落盘到 `seeded`「默认」蓝图；
 * - `l_main` 中栏 `g_media` 统一收纳 13 个内容与档案面板（与出厂布局 Group 4 一一对应），
 *   `ov_1` 浮层正确挂在 `ui` 下且最小宽度对齐 `240×600`；
 * - 保留全部 v12 预览 / 档案 / 阅读器联动链（媒体/音乐/图书/漫画/程序），
 *   并补全 `albums`（相册）与 `sources`（源）面板的 10 项系统标记单击切换链
 *   （宽类在前、专类在后，复合标记优先命中特化预览）。
 */
export const DEFAULT_BLUEPRINT: BlueprintGraph = {
  schema_version: BLUEPRINT_SCHEMA_VERSION,
  default_version: DEFAULT_BLUEPRINT_VERSION,
  layers: [
    {"is_home":true,"key":"l_main","name":"主界面"},
    {"is_home":false,"key":"l_2","name":"界面 2"},
  ],
  nodes: [
    {"key":"ui","layer":"l_main","position":{"x":40,"y":40},"type":"interface"},
    {"key":"blk_left","layer":"l_main","name":"左栏","position":{"x":340,"y":40},"type":"layout_block"},
    {"key":"blk_center","layer":"l_main","name":"中栏","position":{"x":340,"y":210},"type":"layout_block"},
    {"key":"blk_right","layer":"l_main","name":"右栏","position":{"x":340,"y":380},"type":"layout_block"},
    {"height":2,"hide_label":true,"key":"ov_1","layer":"l_main","position":{"x":40,"y":210},"radius":"lg","shadow":"sm","size":{"height":600,"width":240},"type":"overlay","visible":true},
    {"key":"c_1","layer":"l_main","panel_id":"tasks","position":{"x":340,"y":550},"type":"control"},
    {"key":"c_repo","layer":"l_main","panel_id":"repo","position":{"x":640,"y":40},"title_key":"panel.repo","type":"control"},
    {"key":"c_sources","layer":"l_main","panel_id":"sources","position":{"x":640,"y":210},"title_key":"panel.sources","type":"control"},
    {"key":"c_albums","layer":"l_main","panel_id":"albums","position":{"x":640,"y":380},"title_key":"panel.albums","type":"control"},
    {"key":"g_media","layer":"l_main","mode":"exclusive","name":"媒体·查看器·播放","position":{"x":640,"y":550},"type":"group"},
    {"key":"c_media","layer":"l_main","panel_id":"media","position":{"x":940,"y":380},"title_key":"panel.media","type":"control"},
    {"key":"c_1_3","layer":"l_main","name":"图像查看器","panel_id":"imageviewer","position":{"x":940,"y":550},"title_key":"panel.imageviewer","type":"control"},
    {"key":"c_player","layer":"l_main","panel_id":"player","position":{"x":940,"y":720},"title_key":"panel.player","type":"control"},
    {"key":"c_musicpreview","layer":"l_main","panel_id":"musicpreview","position":{"x":940,"y":890},"title_key":"panel.musicpreview","type":"control"},
    {"key":"c_music","layer":"l_main","panel_id":"music","position":{"x":940,"y":1060},"title_key":"panel.music","type":"control"},
    {"key":"c_mp","layer":"l_main","panel_id":"mangapreview","position":{"x":940,"y":1230},"title_key":"panel.mangapreview","type":"control"},
    {"key":"c_mr","layer":"l_main","panel_id":"mangareader","position":{"x":940,"y":1400},"title_key":"panel.mangareader","type":"control"},
    {"key":"c_1_5","layer":"l_main","panel_id":"bookpreview","position":{"x":940,"y":1570},"title_key":"panel.bookpreview","type":"control"},
    {"key":"c_1_6","layer":"l_main","panel_id":"bookreader","position":{"x":940,"y":1740},"title_key":"panel.bookreader","type":"control"},
    {"key":"c_pp","layer":"l_main","panel_id":"programpreview","position":{"x":940,"y":1910},"title_key":"panel.programpreview","type":"control"},
    {"key":"c_pf","layer":"l_main","panel_id":"programprofile","position":{"x":940,"y":2080},"title_key":"panel.programprofile","type":"control"},
    {"key":"c_mf","layer":"l_main","panel_id":"mangaprofile","position":{"x":940,"y":2250},"title_key":"panel.mangaprofile","type":"control"},
    {"key":"c_bp","layer":"l_main","panel_id":"bookprofile","position":{"x":940,"y":2420},"title_key":"panel.bookprofile","type":"control"},
    {"key":"c_color","layer":"l_main","panel_id":"color","position":{"x":640,"y":720},"title_key":"panel.color","type":"control"},
    {"key":"g_inspector","layer":"l_main","mode":"exclusive","name":"色彩·标签·元数据","position":{"x":640,"y":890},"type":"group"},
    {"key":"c_1_4","layer":"l_main","panel_id":"viewer","position":{"x":940,"y":2590},"title_key":"panel.viewer","type":"control"},
    {"key":"c_tags","layer":"l_main","panel_id":"tags","position":{"x":940,"y":2760},"title_key":"panel.tags","type":"control"},
    {"key":"c_metadata","layer":"l_main","panel_id":"metadata","position":{"x":640,"y":1060},"title_key":"panel.metadata","type":"control"},
    {"control":"c_media","key":"k_image","layer":"l_main","media_type":"image","position":{"x":1240,"y":380},"type":"class"},
    {"control":"c_media","key":"k_video","layer":"l_main","media_type":"video","position":{"x":1240,"y":550},"type":"class"},
    {"control":"c_media","key":"k_audio","layer":"l_main","media_type":"audio","position":{"x":1240,"y":720},"type":"class"},
    {"class":"k_image","key":"o_img","layer":"l_main","position":{"x":1540,"y":3440},"scope":"double_clicked","type":"object"},
    {"class":"k_video","key":"o_vid","layer":"l_main","position":{"x":1540,"y":3610},"scope":"double_clicked","type":"object"},
    {"class":"k_audio","key":"o_aud","layer":"l_main","position":{"x":1540,"y":3780},"scope":"double_clicked","type":"object"},
    {"key":"e_dbl_img","layer":"l_main","position":{"x":1840,"y":3440},"target":"o_img","trigger":"double_click","type":"event"},
    {"key":"e_dbl_vid","layer":"l_main","position":{"x":1840,"y":3610},"trigger":"double_click","type":"event"},
    {"key":"e_dbl_aud","layer":"l_main","position":{"x":1840,"y":3780},"trigger":"double_click","type":"event"},
    {"key":"a_show_viewer","layer":"l_main","op":"show","position":{"x":2140,"y":3440},"target":"c_1_3","type":"action"},
    {"key":"a_show_player","layer":"l_main","op":"show","payload":{"play":true},"position":{"x":2140,"y":3610},"target":"c_player","type":"action"},
    {"key":"a_play_audio","layer":"l_main","op":"show","payload":{"play":true},"position":{"x":2140,"y":3780},"target":"c_player","type":"action"},
    {"control":"c_musicpreview","key":"k_mp_audio","layer":"l_main","media_type":"audio","position":{"x":1240,"y":890},"type":"class"},
    {"class":"k_mp_audio","key":"o_mp_aud_dbl","layer":"l_main","position":{"x":1540,"y":3950},"scope":"double_clicked","type":"object"},
    {"key":"e_mp_aud_dbl","layer":"l_main","position":{"x":1840,"y":3950},"target":"o_mp_aud_dbl","trigger":"double_click","type":"event"},
    {"key":"a_mp_play_music","layer":"l_main","op":"show","payload":{"play":true},"position":{"x":2140,"y":3950},"target":"c_music","type":"action"},
    {"control":"c_1_5","key":"c_media_image","layer":"l_main","media_type":"text","position":{"x":1240,"y":1230},"type":"class"},
    {"format":"epub","key":"k_1","layer":"l_main","position":{"x":1540,"y":4290},"subclass":"c_media_image","type":"subclass"},
    {"key":"k_1_dbl","layer":"l_main","position":{"x":1840,"y":4290},"scope":"double_clicked","subclass":"k_1","type":"object"},
    {"key":"k_1_dbl_event","layer":"l_main","position":{"x":2140,"y":4290},"trigger":"double_click","type":"event"},
    {"key":"k_1_dbl_event_show","layer":"l_main","op":"open","payload":{"panel":"bookprofile"},"position":{"x":2440,"y":210},"target":"c_bp","type":"action"},
    {"class":"c_media_image","key":"c_media_image_dbl","layer":"l_main","position":{"x":1540,"y":4460},"scope":"double_clicked","type":"object"},
    {"key":"c_media_image_dbl_event","layer":"l_main","position":{"x":1840,"y":4460},"trigger":"double_click","type":"event"},
    {"key":"c_media_image_dbl_event_show","layer":"l_main","op":"open","payload":{"panel":"bookprofile"},"position":{"x":2140,"y":4460},"target":"c_bp","type":"action"},
    {"control":"c_1_5","key":"k_book_pdf","layer":"l_main","media_type":"pdf","position":{"x":1240,"y":1400},"type":"class"},
    {"class":"k_book_pdf","key":"o_book_pdf_dbl","layer":"l_main","position":{"x":1540,"y":4630},"scope":"double_clicked","type":"object"},
    {"key":"e_book_pdf_dbl","layer":"l_main","position":{"x":1840,"y":4630},"target":"o_book_pdf_dbl","trigger":"double_click","type":"event"},
    {"key":"a_pdf_open_bp","layer":"l_main","op":"open","payload":{"panel":"bookprofile"},"position":{"x":2140,"y":4630},"target":"c_bp","type":"action"},
    {"control":"c_bp","key":"k_bp_btn","layer":"l_main","media_type":"button","position":{"x":1240,"y":1910},"type":"class"},
    {"class":"k_bp_btn","key":"o_bp_read","layer":"l_main","position":{"x":1540,"y":5310},"scope":"read","type":"object"},
    {"key":"e_bp_read","layer":"l_main","position":{"x":1840,"y":5310},"target":"o_bp_read","trigger":"click","type":"event"},
    {"key":"a_bp_open_reader","layer":"l_main","op":"open","payload":{"panel":"bookreader"},"position":{"x":2140,"y":5140},"target":"c_1_6","type":"action"},
    {"control":"c_mp","key":"k_manga","layer":"l_main","media_type":"unlimited","position":{"x":1240,"y":1060},"type":"class"},
    {"class":"k_manga","key":"o_manga_dbl","layer":"l_main","position":{"x":1540,"y":4120},"scope":"double_clicked","type":"object"},
    {"key":"m_manga","layer":"l_main","mark":"manga","object":"o_manga_dbl","position":{"x":1840,"y":4120},"type":"mark"},
    {"key":"e_manga_dbl","layer":"l_main","position":{"x":2140,"y":4120},"target":"o_manga_dbl","trigger":"double_click","type":"event"},
    {"key":"a_open_mangaprofile","layer":"l_main","op":"open","payload":{"panel":"mangaprofile"},"position":{"x":2440,"y":40},"target":"c_mf","type":"action"},
    {"control":"c_mf","key":"k_mf_btn","layer":"l_main","media_type":"button","position":{"x":1240,"y":1740},"type":"class"},
    {"class":"k_mf_btn","key":"o_mf_read","layer":"l_main","position":{"x":1540,"y":4970},"scope":"read","type":"object"},
    {"key":"e_mf_read","layer":"l_main","position":{"x":1840,"y":4970},"target":"o_mf_read","trigger":"click","type":"event"},
    {"key":"a_open_mangareader","layer":"l_main","op":"open","payload":{"panel":"mangareader"},"position":{"x":2140,"y":4970},"target":"c_mr","type":"action"},
    {"class":"k_mf_btn","key":"o_mf_preview","layer":"l_main","position":{"x":1540,"y":5140},"scope":"preview","type":"object"},
    {"key":"e_mf_preview","layer":"l_main","position":{"x":1840,"y":5140},"target":"o_mf_preview","trigger":"click","type":"event"},
    {"control":"c_pp","key":"k_program","layer":"l_main","media_type":"unlimited","position":{"x":1240,"y":1570},"type":"class"},
    {"class":"k_program","key":"o_program_dbl","layer":"l_main","position":{"x":1540,"y":4800},"scope":"double_clicked","type":"object"},
    {"key":"m_program","layer":"l_main","mark":"program","object":"o_program_dbl","position":{"x":1840,"y":4800},"type":"mark"},
    {"key":"e_program_dbl","layer":"l_main","position":{"x":2140,"y":4800},"target":"o_program_dbl","trigger":"double_click","type":"event"},
    {"key":"a_open_profile","layer":"l_main","op":"open","payload":{"panel":"programprofile"},"position":{"x":2440,"y":380},"target":"c_pf","type":"action"},
    {"control":"c_albums","key":"c_albums_album","layer":"l_main","media_type":"album","position":{"x":940,"y":210},"type":"class"},
    {"class":"c_albums_album","key":"o_1","layer":"l_main","position":{"x":1240,"y":210},"scope":"clicked","type":"object"},
    {"control":"c_sources","key":"k_sources_src","layer":"l_main","media_type":"source","position":{"x":940,"y":40},"type":"class"},
    {"class":"k_sources_src","key":"o_src_click","layer":"l_main","position":{"x":1240,"y":40},"scope":"clicked","type":"object"},
    {"key":"ui_2","layer":"l_2","position":{"x":40,"y":5550},"type":"interface"},
    {"key":"blk_1","layer":"l_2","position":{"x":340,"y":5550},"type":"layout_block"},
    {"key":"c_1_2","layer":"l_2","panel_id":"sources","position":{"x":640,"y":5550},"type":"control"},
    {"key":"c_albums_album_media","layer":"l_main","mark":"media","object":"o_1","position":{"x":1540,"y":1740},"type":"mark"},
    {"key":"c_albums_album_media_dbl_event","layer":"l_main","position":{"x":1840,"y":1740},"target":"c_albums_album_media","trigger":"click","type":"event"},
    {"key":"c_albums_album_media_dbl_event_show","layer":"l_main","op":"show","position":{"x":2140,"y":1740},"target":"c_media","type":"action"},
    {"key":"o_1_image","layer":"l_main","mark":"image","object":"o_1","position":{"x":1540,"y":1910},"type":"mark"},
    {"key":"o_1_image_event","layer":"l_main","position":{"x":1840,"y":1910},"target":"o_1_image","trigger":"click","type":"event"},
    {"key":"o_1_image_show","layer":"l_main","op":"show","position":{"x":2140,"y":1910},"target":"c_media","type":"action"},
    {"key":"o_1_video","layer":"l_main","mark":"video","object":"o_1","position":{"x":1540,"y":2080},"type":"mark"},
    {"key":"o_1_video_event","layer":"l_main","position":{"x":1840,"y":2080},"target":"o_1_video","trigger":"click","type":"event"},
    {"key":"o_1_video_show","layer":"l_main","op":"show","position":{"x":2140,"y":2080},"target":"c_media","type":"action"},
    {"key":"o_1_audio","layer":"l_main","mark":"audio","object":"o_1","position":{"x":1540,"y":2250},"type":"mark"},
    {"key":"o_1_audio_event","layer":"l_main","position":{"x":1840,"y":2250},"target":"o_1_audio","trigger":"click","type":"event"},
    {"key":"o_1_audio_show","layer":"l_main","op":"show","position":{"x":2140,"y":2250},"target":"c_media","type":"action"},
    {"key":"o_1_media","layer":"l_main","mark":"document","object":"o_1","position":{"x":1540,"y":2420},"type":"mark"},
    {"key":"o_1_event","layer":"l_main","position":{"x":1840,"y":2420},"target":"o_1_media","trigger":"click","type":"event"},
    {"key":"o_1_event_show","layer":"l_main","op":"show","position":{"x":2140,"y":2420},"target":"c_1_5","type":"action"},
    {"key":"o_1_text","layer":"l_main","mark":"text","object":"o_1","position":{"x":1540,"y":2590},"type":"mark"},
    {"key":"o_1_text_event","layer":"l_main","position":{"x":1840,"y":2590},"target":"o_1_text","trigger":"click","type":"event"},
    {"key":"o_1_text_show","layer":"l_main","op":"show","position":{"x":2140,"y":2590},"target":"c_1_5","type":"action"},
    {"key":"o_1_book","layer":"l_main","mark":"book","object":"o_1","position":{"x":1540,"y":2760},"type":"mark"},
    {"key":"o_1_book_event","layer":"l_main","position":{"x":1840,"y":2760},"target":"o_1_book","trigger":"click","type":"event"},
    {"key":"o_1_book_show","layer":"l_main","op":"show","position":{"x":2140,"y":2760},"target":"c_1_5","type":"action"},
    {"key":"o_1_music","layer":"l_main","mark":"music","object":"o_1","position":{"x":1540,"y":2930},"type":"mark"},
    {"key":"o_1_music_event","layer":"l_main","position":{"x":1840,"y":2930},"target":"o_1_music","trigger":"click","type":"event"},
    {"key":"o_1_music_show","layer":"l_main","op":"show","position":{"x":2140,"y":2930},"target":"c_musicpreview","type":"action"},
    {"key":"o_1_manga","layer":"l_main","mark":"manga","object":"o_1","position":{"x":1540,"y":3100},"type":"mark"},
    {"key":"o_1_manga_event","layer":"l_main","position":{"x":1840,"y":3100},"target":"o_1_manga","trigger":"click","type":"event"},
    {"key":"o_1_manga_show","layer":"l_main","op":"show","position":{"x":2140,"y":3100},"target":"c_mp","type":"action"},
    {"key":"o_1_program","layer":"l_main","mark":"program","object":"o_1","position":{"x":1540,"y":3270},"type":"mark"},
    {"key":"o_1_program_event","layer":"l_main","position":{"x":1840,"y":3270},"target":"o_1_program","trigger":"click","type":"event"},
    {"key":"o_1_program_show","layer":"l_main","op":"show","position":{"x":2140,"y":3270},"target":"c_pp","type":"action"},
    {"key":"m_src_media","layer":"l_main","mark":"media","object":"o_src_click","position":{"x":1540,"y":40},"type":"mark"},
    {"key":"e_src_media","layer":"l_main","position":{"x":1840,"y":40},"target":"m_src_media","trigger":"click","type":"event"},
    {"key":"a_src_media","layer":"l_main","op":"show","position":{"x":2140,"y":40},"target":"c_media","type":"action"},
    {"key":"m_src_image","layer":"l_main","mark":"image","object":"o_src_click","position":{"x":1540,"y":210},"type":"mark"},
    {"key":"e_src_image","layer":"l_main","position":{"x":1840,"y":210},"target":"m_src_image","trigger":"click","type":"event"},
    {"key":"a_src_image","layer":"l_main","op":"show","position":{"x":2140,"y":210},"target":"c_media","type":"action"},
    {"key":"m_src_video","layer":"l_main","mark":"video","object":"o_src_click","position":{"x":1540,"y":380},"type":"mark"},
    {"key":"e_src_video","layer":"l_main","position":{"x":1840,"y":380},"target":"m_src_video","trigger":"click","type":"event"},
    {"key":"a_src_video","layer":"l_main","op":"show","position":{"x":2140,"y":380},"target":"c_media","type":"action"},
    {"key":"m_src_audio","layer":"l_main","mark":"audio","object":"o_src_click","position":{"x":1540,"y":550},"type":"mark"},
    {"key":"e_src_audio","layer":"l_main","position":{"x":1840,"y":550},"target":"m_src_audio","trigger":"click","type":"event"},
    {"key":"a_src_audio","layer":"l_main","op":"show","position":{"x":2140,"y":550},"target":"c_media","type":"action"},
    {"key":"m_src_document","layer":"l_main","mark":"document","object":"o_src_click","position":{"x":1540,"y":720},"type":"mark"},
    {"key":"e_src_document","layer":"l_main","position":{"x":1840,"y":720},"target":"m_src_document","trigger":"click","type":"event"},
    {"key":"a_src_document","layer":"l_main","op":"show","position":{"x":2140,"y":720},"target":"c_1_5","type":"action"},
    {"key":"m_src_text","layer":"l_main","mark":"text","object":"o_src_click","position":{"x":1540,"y":890},"type":"mark"},
    {"key":"e_src_text","layer":"l_main","position":{"x":1840,"y":890},"target":"m_src_text","trigger":"click","type":"event"},
    {"key":"a_src_text","layer":"l_main","op":"show","position":{"x":2140,"y":890},"target":"c_1_5","type":"action"},
    {"key":"m_src_book","layer":"l_main","mark":"book","object":"o_src_click","position":{"x":1540,"y":1060},"type":"mark"},
    {"key":"e_src_book","layer":"l_main","position":{"x":1840,"y":1060},"target":"m_src_book","trigger":"click","type":"event"},
    {"key":"a_src_book","layer":"l_main","op":"show","position":{"x":2140,"y":1060},"target":"c_1_5","type":"action"},
    {"key":"m_src_music","layer":"l_main","mark":"music","object":"o_src_click","position":{"x":1540,"y":1230},"type":"mark"},
    {"key":"e_src_music","layer":"l_main","position":{"x":1840,"y":1230},"target":"m_src_music","trigger":"click","type":"event"},
    {"key":"a_src_music","layer":"l_main","op":"show","position":{"x":2140,"y":1230},"target":"c_musicpreview","type":"action"},
    {"key":"m_src_manga","layer":"l_main","mark":"manga","object":"o_src_click","position":{"x":1540,"y":1400},"type":"mark"},
    {"key":"e_src_manga","layer":"l_main","position":{"x":1840,"y":1400},"target":"m_src_manga","trigger":"click","type":"event"},
    {"key":"a_src_manga","layer":"l_main","op":"show","position":{"x":2140,"y":1400},"target":"c_mp","type":"action"},
    {"key":"m_src_program","layer":"l_main","mark":"program","object":"o_src_click","position":{"x":1540,"y":1570},"type":"mark"},
    {"key":"e_src_program","layer":"l_main","position":{"x":1840,"y":1570},"target":"m_src_program","trigger":"click","type":"event"},
    {"key":"a_src_program","layer":"l_main","op":"show","position":{"x":2140,"y":1570},"target":"c_pp","type":"action"},
  ],
  edges: [
    {"from":"ui","kind":"contains","order":1,"to":"blk_left"},
    {"from":"ui","kind":"contains","order":2,"to":"blk_center"},
    {"from":"ui","kind":"contains","order":3,"to":"blk_right"},
    {"from":"ui","kind":"contains","order":4,"to":"ov_1"},
    {"from":"ov_1","kind":"contains","order":5,"to":"c_1"},
    {"from":"blk_left","kind":"contains","order":6,"to":"c_repo"},
    {"from":"blk_left","kind":"contains","order":7,"to":"c_sources"},
    {"from":"blk_left","kind":"contains","order":8,"to":"c_albums"},
    {"from":"blk_center","kind":"contains","order":9,"to":"g_media"},
    {"from":"g_media","kind":"contains","order":10,"to":"c_media"},
    {"from":"g_media","kind":"contains","order":11,"to":"c_1_3"},
    {"from":"g_media","kind":"contains","order":12,"to":"c_player"},
    {"from":"g_media","kind":"contains","order":13,"to":"c_musicpreview"},
    {"from":"g_media","kind":"contains","order":14,"to":"c_music"},
    {"from":"g_media","kind":"contains","order":15,"to":"c_mp"},
    {"from":"g_media","kind":"contains","order":16,"to":"c_mr"},
    {"from":"g_media","kind":"contains","order":17,"to":"c_1_5"},
    {"from":"g_media","kind":"contains","order":18,"to":"c_1_6"},
    {"from":"g_media","kind":"contains","order":19,"to":"c_pp"},
    {"from":"g_media","kind":"contains","order":20,"to":"c_pf"},
    {"from":"g_media","kind":"contains","order":21,"to":"c_mf"},
    {"from":"g_media","kind":"contains","order":22,"to":"c_bp"},
    {"from":"blk_right","kind":"contains","order":23,"to":"c_color"},
    {"from":"blk_right","kind":"contains","order":24,"to":"g_inspector"},
    {"from":"g_inspector","kind":"contains","order":25,"to":"c_1_4"},
    {"from":"g_inspector","kind":"contains","order":26,"to":"c_tags"},
    {"from":"blk_right","kind":"contains","order":27,"to":"c_metadata"},
    {"from":"c_media","kind":"contains","order":28,"to":"k_image"},
    {"from":"c_media","kind":"contains","order":29,"to":"k_video"},
    {"from":"c_media","kind":"contains","order":30,"to":"k_audio"},
    {"from":"k_image","kind":"contains","order":31,"to":"o_img"},
    {"from":"k_video","kind":"contains","order":32,"to":"o_vid"},
    {"from":"k_audio","kind":"contains","order":33,"to":"o_aud"},
    {"from":"o_img","kind":"on","order":34,"to":"e_dbl_img"},
    {"from":"o_vid","kind":"on","order":35,"to":"e_dbl_vid"},
    {"from":"o_aud","kind":"on","order":36,"to":"e_dbl_aud"},
    {"from":"e_dbl_img","kind":"fires","order":37,"to":"a_show_viewer"},
    {"from":"e_dbl_vid","kind":"fires","order":38,"to":"a_show_player"},
    {"from":"e_dbl_aud","kind":"fires","order":39,"to":"a_play_audio"},
    {"from":"c_musicpreview","kind":"contains","order":40,"to":"k_mp_audio"},
    {"from":"k_mp_audio","kind":"contains","order":41,"to":"o_mp_aud_dbl"},
    {"from":"o_mp_aud_dbl","kind":"on","order":42,"to":"e_mp_aud_dbl"},
    {"from":"e_mp_aud_dbl","kind":"fires","order":43,"to":"a_mp_play_music"},
    {"from":"c_1_5","kind":"contains","order":44,"to":"c_media_image"},
    {"from":"c_media_image","kind":"contains","order":45,"to":"k_1"},
    {"from":"k_1","kind":"contains","order":46,"to":"k_1_dbl"},
    {"from":"k_1_dbl","kind":"on","order":47,"to":"k_1_dbl_event"},
    {"from":"k_1_dbl_event","kind":"fires","order":48,"to":"k_1_dbl_event_show"},
    {"from":"c_media_image","kind":"contains","order":49,"to":"c_media_image_dbl"},
    {"from":"c_media_image_dbl","kind":"on","order":50,"to":"c_media_image_dbl_event"},
    {"from":"c_media_image_dbl_event","kind":"fires","order":51,"to":"c_media_image_dbl_event_show"},
    {"from":"c_1_5","kind":"contains","order":52,"to":"k_book_pdf"},
    {"from":"k_book_pdf","kind":"contains","order":53,"to":"o_book_pdf_dbl"},
    {"from":"o_book_pdf_dbl","kind":"on","order":54,"to":"e_book_pdf_dbl"},
    {"from":"e_book_pdf_dbl","kind":"fires","order":55,"to":"a_pdf_open_bp"},
    {"from":"c_bp","kind":"contains","order":56,"to":"k_bp_btn"},
    {"from":"k_bp_btn","kind":"contains","order":57,"to":"o_bp_read"},
    {"from":"o_bp_read","kind":"on","order":58,"to":"e_bp_read"},
    {"from":"e_bp_read","kind":"fires","order":59,"to":"a_bp_open_reader"},
    {"from":"c_mp","kind":"contains","order":60,"to":"k_manga"},
    {"from":"k_manga","kind":"contains","order":61,"to":"o_manga_dbl"},
    {"from":"o_manga_dbl","kind":"contains","order":62,"to":"m_manga"},
    {"from":"m_manga","kind":"on","order":63,"to":"e_manga_dbl"},
    {"from":"e_manga_dbl","kind":"fires","order":64,"to":"a_open_mangaprofile"},
    {"from":"c_mf","kind":"contains","order":65,"to":"k_mf_btn"},
    {"from":"k_mf_btn","kind":"contains","order":66,"to":"o_mf_read"},
    {"from":"o_mf_read","kind":"on","order":67,"to":"e_mf_read"},
    {"from":"e_mf_read","kind":"fires","order":68,"to":"a_open_mangareader"},
    {"from":"k_mf_btn","kind":"contains","order":69,"to":"o_mf_preview"},
    {"from":"o_mf_preview","kind":"on","order":70,"to":"e_mf_preview"},
    {"from":"e_mf_preview","kind":"fires","order":71,"to":"a_open_mangareader"},
    {"from":"c_pp","kind":"contains","order":72,"to":"k_program"},
    {"from":"k_program","kind":"contains","order":73,"to":"o_program_dbl"},
    {"from":"o_program_dbl","kind":"contains","order":74,"to":"m_program"},
    {"from":"m_program","kind":"on","order":75,"to":"e_program_dbl"},
    {"from":"e_program_dbl","kind":"fires","order":76,"to":"a_open_profile"},
    {"from":"c_albums","kind":"contains","order":77,"to":"c_albums_album"},
    {"from":"c_albums_album","kind":"contains","order":78,"to":"o_1"},
    {"from":"c_sources","kind":"contains","order":79,"to":"k_sources_src"},
    {"from":"k_sources_src","kind":"contains","order":80,"to":"o_src_click"},
    {"from":"ui_2","kind":"contains","order":81,"to":"blk_1"},
    {"from":"blk_1","kind":"contains","order":82,"to":"c_1_2"},
    {"from":"o_1","kind":"contains","order":83,"to":"c_albums_album_media"},
    {"from":"c_albums_album_media","kind":"on","order":84,"to":"c_albums_album_media_dbl_event"},
    {"from":"c_albums_album_media_dbl_event","kind":"fires","order":85,"to":"c_albums_album_media_dbl_event_show"},
    {"from":"o_1","kind":"contains","order":86,"to":"o_1_image"},
    {"from":"o_1_image","kind":"on","order":87,"to":"o_1_image_event"},
    {"from":"o_1_image_event","kind":"fires","order":88,"to":"o_1_image_show"},
    {"from":"o_1","kind":"contains","order":89,"to":"o_1_video"},
    {"from":"o_1_video","kind":"on","order":90,"to":"o_1_video_event"},
    {"from":"o_1_video_event","kind":"fires","order":91,"to":"o_1_video_show"},
    {"from":"o_1","kind":"contains","order":92,"to":"o_1_audio"},
    {"from":"o_1_audio","kind":"on","order":93,"to":"o_1_audio_event"},
    {"from":"o_1_audio_event","kind":"fires","order":94,"to":"o_1_audio_show"},
    {"from":"o_1","kind":"contains","order":95,"to":"o_1_media"},
    {"from":"o_1_media","kind":"on","order":96,"to":"o_1_event"},
    {"from":"o_1_event","kind":"fires","order":97,"to":"o_1_event_show"},
    {"from":"o_1","kind":"contains","order":98,"to":"o_1_text"},
    {"from":"o_1_text","kind":"on","order":99,"to":"o_1_text_event"},
    {"from":"o_1_text_event","kind":"fires","order":100,"to":"o_1_text_show"},
    {"from":"o_1","kind":"contains","order":101,"to":"o_1_book"},
    {"from":"o_1_book","kind":"on","order":102,"to":"o_1_book_event"},
    {"from":"o_1_book_event","kind":"fires","order":103,"to":"o_1_book_show"},
    {"from":"o_1","kind":"contains","order":104,"to":"o_1_music"},
    {"from":"o_1_music","kind":"on","order":105,"to":"o_1_music_event"},
    {"from":"o_1_music_event","kind":"fires","order":106,"to":"o_1_music_show"},
    {"from":"o_1","kind":"contains","order":107,"to":"o_1_manga"},
    {"from":"o_1_manga","kind":"on","order":108,"to":"o_1_manga_event"},
    {"from":"o_1_manga_event","kind":"fires","order":109,"to":"o_1_manga_show"},
    {"from":"o_1","kind":"contains","order":110,"to":"o_1_program"},
    {"from":"o_1_program","kind":"on","order":111,"to":"o_1_program_event"},
    {"from":"o_1_program_event","kind":"fires","order":112,"to":"o_1_program_show"},
    {"from":"o_src_click","kind":"contains","order":113,"to":"m_src_media"},
    {"from":"m_src_media","kind":"on","order":114,"to":"e_src_media"},
    {"from":"e_src_media","kind":"fires","order":115,"to":"a_src_media"},
    {"from":"o_src_click","kind":"contains","order":116,"to":"m_src_image"},
    {"from":"m_src_image","kind":"on","order":117,"to":"e_src_image"},
    {"from":"e_src_image","kind":"fires","order":118,"to":"a_src_image"},
    {"from":"o_src_click","kind":"contains","order":119,"to":"m_src_video"},
    {"from":"m_src_video","kind":"on","order":120,"to":"e_src_video"},
    {"from":"e_src_video","kind":"fires","order":121,"to":"a_src_video"},
    {"from":"o_src_click","kind":"contains","order":122,"to":"m_src_audio"},
    {"from":"m_src_audio","kind":"on","order":123,"to":"e_src_audio"},
    {"from":"e_src_audio","kind":"fires","order":124,"to":"a_src_audio"},
    {"from":"o_src_click","kind":"contains","order":125,"to":"m_src_document"},
    {"from":"m_src_document","kind":"on","order":126,"to":"e_src_document"},
    {"from":"e_src_document","kind":"fires","order":127,"to":"a_src_document"},
    {"from":"o_src_click","kind":"contains","order":128,"to":"m_src_text"},
    {"from":"m_src_text","kind":"on","order":129,"to":"e_src_text"},
    {"from":"e_src_text","kind":"fires","order":130,"to":"a_src_text"},
    {"from":"o_src_click","kind":"contains","order":131,"to":"m_src_book"},
    {"from":"m_src_book","kind":"on","order":132,"to":"e_src_book"},
    {"from":"e_src_book","kind":"fires","order":133,"to":"a_src_book"},
    {"from":"o_src_click","kind":"contains","order":134,"to":"m_src_music"},
    {"from":"m_src_music","kind":"on","order":135,"to":"e_src_music"},
    {"from":"e_src_music","kind":"fires","order":136,"to":"a_src_music"},
    {"from":"o_src_click","kind":"contains","order":137,"to":"m_src_manga"},
    {"from":"m_src_manga","kind":"on","order":138,"to":"e_src_manga"},
    {"from":"e_src_manga","kind":"fires","order":139,"to":"a_src_manga"},
    {"from":"o_src_click","kind":"contains","order":140,"to":"m_src_program"},
    {"from":"m_src_program","kind":"on","order":141,"to":"e_src_program"},
    {"from":"e_src_program","kind":"fires","order":142,"to":"a_src_program"},
  ],
};

/** 空蓝图文档（新建蓝图起步用）。 */
export function makeEmptyBlueprint(): BlueprintGraph {
  return { schema_version: BLUEPRINT_SCHEMA_VERSION, nodes: [], edges: [] };
}

/**
 * 用户保存前的规范化：**去掉内置默认标记 `default_version`**，
 * 并清掉已取消的旧字段（`control_id`：2026-09 取消「浮动控件」绑定后不再有意义）。
 *
 * `default_version` 的语义是"这份文档是随应用分发的内置默认蓝图、可按版本自动升级"。
 * 用户一旦在编辑器中编辑并保存（哪怕编辑的就是默认蓝图），它就不再是内置默认，
 * 必须停止自动升级，否则下次装载会被新版内置默认静默覆盖，用户改动白丢。
 */
export function forUserSave(doc: BlueprintGraph): BlueprintGraph {
  const nodes = doc.nodes.map((node) => {
    if (!("control_id" in node)) {
      return node;
    }
    const { control_id: _retired, ...rest } = node as BlueprintNode & {
      control_id?: string;
    };
    return rest as BlueprintNode;
  });
  const cleaned: BlueprintGraph = { ...doc, nodes };
  if (cleaned.default_version === undefined) {
    return cleaned;
  }
  const { default_version: _ignored, ...rest } = cleaned;
  return rest;
}

/**
 * 旧版内置默认蓝图识别（用于自动升级为新版）。
 *
 * 规则：
 * - 带 `default_version` 且小于当前版本 → 旧库存内置默认（引擎种子写入，仅内置默认携带）；
 * - 无版本号时只在**结构特征明确指向旧默认**（存在 `blk_*` → 旧分组 key 的 contains 边）
 *   才判定为旧默认。仅"有分组但无布局块"不算——那是用户自建的合法图，
 *   不能被静默覆盖；用户一旦在编辑器保存，`default_version` 会被移除（`forUserSave`）。
 */
export function isObsoleteDefaultBlueprint(g: BlueprintGraph): boolean {
  if (g.default_version !== undefined) {
    return g.default_version < DEFAULT_BLUEPRINT_VERSION;
  }
  const legacyGroupKeys = ["g_viewers", "g_tags", "g_player"];
  return g.edges.some(
    (e) =>
      e.kind === "contains" &&
      e.from.startsWith("blk_") &&
      legacyGroupKeys.includes(e.to),
  );
}
