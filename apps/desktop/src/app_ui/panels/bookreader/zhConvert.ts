/**
 * 零依赖轻量简繁转换器（图书阅读器专用）。
 * 采用高频词组优先 + 常用汉字映射表，纯函数且不修改输入对象。
 */

import type {
  BookBlockItem,
  BookContentResult,
  BookSpanItem,
} from "../../shared/types";

export const READER_ZH_CONVERTS = ["none", "s2t", "t2s"] as const;
export type ReaderZhConvert = (typeof READER_ZH_CONVERTS)[number];

export function isReaderZhConvert(raw: unknown): raw is ReaderZhConvert {
  return raw === "none" || raw === "s2t" || raw === "t2s";
}

const S2T_PHRASES: ReadonlyArray<readonly [string, string]> = [
  ["软件", "軟體"],
  ["硬件", "硬體"],
  ["网络", "網路"],
  ["文件", "檔案"],
  ["设置", "設定"],
  ["默认", "預設"],
  ["搜索", "搜尋"],
  ["书签", "書籤"],
  ["笔记", "筆記"],
  ["阅读器", "閱讀器"],
  ["图书馆", "圖書館"],
  ["计算机", "電腦"],
  ["数据库", "資料庫"],
  ["服务器", "伺服器"],
  ["屏幕", "螢幕"],
  ["鼠标", "滑鼠"],
  ["信息", "資訊"],
  ["数据", "資料"],
  ["视频", "影片"],
  ["音频", "音訊"],
  ["内存", "記憶體"],
];

const S2T_CHARS_SRC =
  "书页章阅读写说说话语言文字体号间开关机发发现实实际时时间长短买卖点电车东东西南北国国家爱爱国来去进出过过错还还有没没有这这个那那个为为什么发发生经已经从从来里里面后后来发发展对对错会可以学学习生生活开开始关关系头头发电电脑网网络风风浪门门口问问题见看见听听说看看见画画面图图书选选择转转换简简体繁繁体变变化动动作动静态高高级低级强强大弱小难难以易容易真真实假假装新新建旧旧版多多少少长长久短短期正正确错错误明明白暗黑暗白白色黑黑色红红色绿绿色蓝蓝色黄黄色金金色银银色铁铁路飞飞机马马上鱼鱼儿鸟鸟儿龙龙王凤凤凰龟龟壳";
const S2T_CHARS_DST =
  "書頁章閱讀寫說說話語言文字體號間開關機發發現實實際時時間長短買賣點電車東東西南北國國家愛愛國來去進出過過錯還還有沒沒有這這個那那個為為什麼發發生經已經從從來裡裡面後後來發發展對對錯會可以學學習生生活開開始關關係頭頭髮電電腦網網路風風浪門門口問問題見看見聽聽說看看見畫畫面圖圖書選選擇轉轉換簡簡體繁繁體變變化動動作動靜態高高級低級強強大弱小難難以易容易真真實假假裝新新建舊舊版多多少少長長久短短期正正確錯錯誤明明白暗黑暗白白色黑黑色紅紅色綠綠色藍藍色黃黃色金金色銀銀色鐵鐵路飛飛機馬馬上魚魚兒鳥鳥兒龍龍王鳳鳳凰龜龜殼";

const S2T_MAP = new Map<string, string>();
const T2S_MAP = new Map<string, string>();

const CORE_PAIRS =
  "书書页頁阅閱讀讀说說语語体體号號间間开開关關机機发發实實时時长長买買卖賣点點电電車車东東国國爱愛来來进進过過还還没沒这這这這为為经經从從里裡后後对對会會学學头頭网網风風门門问問见見听聽画畫图圖选選转轉简簡繁繁变變动動静靜高高强強难難真真旧舊错錯红紅绿綠蓝藍黄黃银銀铁鐵飞飛马馬鱼魚鸟鳥龙龍凤鳳龟龜编編辑輯录錄档檔记記签簽笔筆译譯释釋导導览覽页頁层層组組项項键鍵盘盤鼠鼠标標视視频頻音音讯訊库庫数數據據据據处處构構架架总總结結优優化化检檢测測错錯誤誤认認识識证證据據参參与與产產业業专專门門决決策策创創作作划劃分分制制胜勝势勢劳勞务務医醫療療卫衛厅廳历歷史史压壓厅廳参參双雙台臺号號叹嘆团團园園围圍图圖场場坏壞块塊坚堅坛壇坝壩垫墊声聲处處备備复複夏夏奖獎奥奧妇婦妈媽孙孫宝寶宽寬审審寻尋导導层層岁歲岗崗岛島岭嶺币幣师師帐帳带帶帮幫广廣庆慶废廢应應庙廟开開异異弃棄张張归歸当當录錄彻徹怀懷态態恶惡恼惱惊驚惠惠想想象意意义愿願感感戏戲战戰户戶执執扩擴扫掃扬揚护護报報拟擬拥擁拨撥择擇担擔按按挑挑捕捕损損换換据據摆擺摇搖摄攝收收效效敌敵断斷无無旧舊显顯晓曉暂暫术術权權条條极極林林果果架架标標树樹样樣检檢楼樓欢歡欧歐残殘气氣没沒济濟浅淺测測济濟浓濃涂涂涉涉液液润潤深深清清渔漁温溫游游湾灣湿濕源源满滿演演潜潜激激火火灰灰灾灾灶灶炉炉点點烟烟烦煩烧燒热熱灯灯灵靈燥燥爷爺牵牽独獨狭狹猫猫献獻环環现現画畫畅暢略略疯瘋症症痛痛盘盤盛盛眠眠省省真真确確离離秋秋种種积積称稱税稅稳穩究究穷窮空空窗窗立立竞競童童竖豎竹竹笑笑笔筆符符筑筑简簡算算管管箱箱篇篇类類粉粉粮粮系系紧緊累累红紅约約级級纪紀纬緯纯純纳納纵縱纸紙纹紋线線练練组組细細织織终終经經结結绕繞绘繪给給络絡绝絕统統续續维維综合绿綠编編缓緩缘緣缩縮网網罗羅罚罰置置美美义義羽羽习習翻翻老老考考耳耳联聯聚聚聪聰肉肉胜勝脑腦脚脚脱脱脸臉自自致致航航船船艺藝节節范范茶茶荣榮营營获獲菜菜落落著著蓝藍藏藏虫虫虾虾虽雖行行术術街街补補表表装裝规規视視觉覺览覽解解言言计計订訂认認讨討让讓训訓议議讯訊记記讲講许許论論设設访訪证證评評识識诉訴词詞译譯试試诗詩诚誠话話诞誕询詢该該详詳语語误誤诱誘说說请請读讀课課谁誰调調谈談谊誼谋謀谱譜谷谷账賬质質贫貧货貨购購贯貫贵貴贷貸费費贴貼资資赋賦赏賞赔賠赖賴赛賽赞贊赢贏走走跃躍践踐跨跨路路跳跳躯軀转轉轮輪软軟轻輕较較载載辅輔辑輯输輸辞辭边邊达達迁遷过過运運近近返返还還这這进進远遠违違连連迟遲迪迪迫迫迹迹适適选選递遞途途通通遗遺遥遥邓鄧邮郵邻鄰部部都都酒酒醒醒采采里裡重重野野量量金金鉴鑑针針钟鐘钢鋼钥鑰钱錢铁鐵铃铃银銀销銷锁鎖错錯锦錦镜鏡长長门門闪閃闭閉问問闯闖闲閒间間闷悶闹鬧闻聞阅閱阁閣队隊阳阳阴阴阶阶际际陆陆陈陈险险随随隐隐隔隔难难雪雪零零雾雾需需静静面面革革鞋鞋音音页页顶顶项项顺顺须须顽顽顾顾顿顿预预领领频频题题颜颜额额风风飘飘飞飞食食饭饭饮饮饰饰饱饱馆馆首首香香马马驱驱驶驶驻驻驾驾验验骑骑骗骗骚骚高高鱼鱼鲁鲁鲜鲜鸟鸟鸡鸡鸣鸣鸭鸭鸿鸿鹤鹤鹿鹿麦麦黄黄黑黑齐齐齿齿龄龄";

for (let i = 0; i < Math.min(S2T_CHARS_SRC.length, S2T_CHARS_DST.length); i += 1) {
  const s = S2T_CHARS_SRC[i];
  const t = S2T_CHARS_DST[i];
  if (s && t && s !== t) {
    S2T_MAP.set(s, t);
    T2S_MAP.set(t, s);
  }
}
for (let i = 0; i + 1 < CORE_PAIRS.length; i += 2) {
  const s = CORE_PAIRS[i];
  const t = CORE_PAIRS[i + 1];
  if (s && t && s !== t) {
    S2T_MAP.set(s, t);
    T2S_MAP.set(t, s);
  }
}

const T2S_PHRASES: ReadonlyArray<readonly [string, string]> = S2T_PHRASES.map(([s, t]) => [t, s]);

/** 将文本按 `none` / `s2t` / `t2s` 转换。 */
export function convertZhText(text: string, mode: ReaderZhConvert): string {
  if (mode === "none" || text.length === 0) return text;
  let out = text;
  const phrases = mode === "s2t" ? S2T_PHRASES : T2S_PHRASES;
  for (const [from, to] of phrases) {
    if (out.includes(from)) out = out.replaceAll(from, to);
  }
  const map = mode === "s2t" ? S2T_MAP : T2S_MAP;
  let result = "";
  for (const ch of out) {
    result += map.get(ch) ?? ch;
  }
  return result;
}

function convertSpans(spans: BookSpanItem[], mode: ReaderZhConvert): BookSpanItem[] {
  return spans.map((span) => ({
    ...span,
    text: convertZhText(span.text, mode),
  }));
}

function convertBlock(block: BookBlockItem, mode: ReaderZhConvert): BookBlockItem {
  return {
    ...block,
    spans: block.spans ? convertSpans(block.spans, mode) : null,
    text: block.text ? convertZhText(block.text, mode) : null,
    label: block.label ? convertZhText(block.label, mode) : null,
    head: block.head ? block.head.map((cell) => convertSpans(cell, mode)) : null,
    rows: block.rows
      ? block.rows.map((row) => ({
          cells: row.cells.map((cell) => convertSpans(cell, mode)),
        }))
      : null,
    blocks: block.blocks ? block.blocks.map((b) => convertBlock(b, mode)) : null,
    list_items: block.list_items
      ? block.list_items.map((item) => ({
          ...item,
          blocks: item.blocks.map((b) => convertBlock(b, mode)),
        }))
      : null,
    definitions: block.definitions
      ? block.definitions.map((def) => ({
          term: convertSpans(def.term, mode),
          definitions: def.definitions.map((group) => group.map((b) => convertBlock(b, mode))),
        }))
      : null,
    figure: block.figure ? convertBlock(block.figure, mode) : null,
    caption: block.caption ? convertSpans(block.caption, mode) : null,
  };
}

const s2tPageCache = new WeakMap<BookContentResult, BookContentResult>();
const t2sPageCache = new WeakMap<BookContentResult, BookContentResult>();

/** 不可变地转换整批书页的正文（`none` 时直接原样返回引用；其余模式按页 `WeakMap` 缓存）。 */
export function convertBookPages(
  pages: BookContentResult[],
  mode: ReaderZhConvert,
): BookContentResult[] {
  if (mode === "none" || pages.length === 0) return pages;
  const cache = mode === "s2t" ? s2tPageCache : t2sPageCache;
  return pages.map((page) => {
    const hit = cache.get(page);
    if (hit) return hit;
    const converted: BookContentResult = {
      ...page,
      title: page.title ? convertZhText(page.title, mode) : page.title,
      text: page.text ? convertZhText(page.text, mode) : page.text,
      blocks: page.blocks ? page.blocks.map((b) => convertBlock(b, mode)) : page.blocks,
    };
    cache.set(page, converted);
    return converted;
  });
}
