// 微信指令的繁简兼容：只转换指令里会出现的繁体字，不动正文与文件名。
// 说明：这是「指令词表」级别的映射，不是完整的繁简转换器；转换只用于识别指令。
const TRAD2SIMP = {
  單: "单",
  類: "类",
  頁: "页",
  態: "态",
  狀: "状",
  簡: "简",
  佇: "队",
  隊: "队",
  處: "处",
  繼: "继",
  續: "续",
  著: "着",
  條: "条",
  暫: "暂",
  採: "采",
  復: "复",
  幫: "帮",
  紹: "绍",
  說: "说",
  尋: "寻",
  編: "编",
  關: "关",
  鍵: "键",
  詞: "词",
  顯: "显",
  讀: "读",
  檢: "检",
  問: "问",
  題: "题",
  開: "开",
  結: "结",
  束: "束",
  檔: "档",
  錄: "录",
  記: "记",
  覽: "览",
  閱: "阅",
  選: "选",
  這: "这",
  個: "个",
  們: "们",
  務: "务",
  動: "动",
  啟: "启",
  閉: "闭",
};

const CHARS = Object.keys(TRAD2SIMP).join("");
const REPLACE_RE = new RegExp(`[${CHARS}]`, "g");
const TEST_RE = new RegExp(`[${CHARS}]`);

/** 把指令里的繁体字换成简体，便于同一套正则识别 */
export function toSimplified(text) {
  return String(text || "").replace(REPLACE_RE, (c) => TRAD2SIMP[c] || c);
}

/** 是否含繁体指令字（用于日志/测试） */
export function hasTraditional(text) {
  return TEST_RE.test(String(text || ""));
}
