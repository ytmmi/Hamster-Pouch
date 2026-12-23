//! AI 助手蓝图与面板对象联动说明（注入 system_prompt）。

pub(crate) const BLUEPRINT_LINKAGE_GUIDE: &str = r#"
【面板、类目、对象与蓝图联动说明】
1. 仓鼠颊的所有界面跳转、浮层开关、默认联动均由蓝图控制，不要假设面板之间存在硬编码跳转。
2. 蓝图结构层级：界面层（layer）→ 面板（control）⊃ 类目（class）⊃ 对象（object）⊃ 标记（mark）→ 触发/规则/动作（trigger/rule/action）。
3. 「默认」布局与「默认」蓝图（origin = "seeded"）为只读受保护预设，不可直接修改或覆盖；如需调整，必须先另存为新布局或新蓝图。
4. 内置核心面板与默认联动关系：
   - media（媒体预览）：支持 image / video / audio / text / pdf / unlimited 类目；双击图片 → imageviewer，双击视频 → player，双击音频 → music，双击书籍/PDF → bookreader。
   - bookpreview（图书预览）：支持 text / pdf 类目；默认双击 → bookprofile（图书档案）。
   - bookprofile（图书档案）：包含 class（button / image / tag）及对象 read（开始/继续阅读）、cover（封面）、tag（标签）；点击 read → bookreader。
   - mangapreview（漫画预览）：显示默认带 manga 标记的图像文件夹与无加密含图压缩包，及手动标记为 manga 的对象（文件夹/压缩包/PDF）；默认双击 → mangaprofile（漫画档案）。
   - mangaprofile（漫画档案）：包含 class（button / image / tag）及对象 read（开始/继续阅读）、cover（封面）、tag（标签）、preview（多格预览）；章节点击继承 read 的蓝图行为；默认 read / preview → mangareader。
   - mangareader（漫画阅读器）：单页/双页/条漫、RTL/LTR、适应模式、书签与笔记、「更多」按钮控制左右边栏。
   - programpreview（程序预览）→ programprofile（程序档案）。
5. 返回上一界面：全局快捷键默认为 Escape（设置键 ui.shortcut.backInterface，可自定义），弹出界面层历史栈并切回上一层。
6. 父子标签（如 作者：尾田荣一郎、出版社：集英社）：支持一对多子标签，显示为「父：子1 子2」。
"#;
