const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../extension/src/core.js");
const dict = require("../extension/data/dict.json");
const Dicts = require("../extension/src/dicts.js");

const event = (tStartMs, dDurationMs, utf8) => ({ tStartMs, dDurationMs, segs: [{ utf8 }] });
const analyse = (events, options = {}) => {
  const sentences = Core.buildSentences(Core.parseJson3({ events }));
  const occurrences = Core.indexOccurrences(sentences);
  const entries = {};
  for (const o of occurrences) {
    const entry = Core.lookupWord(dict, o.norm);
    if (entry) entries[o.norm] = entry;
  }
  const selected = Core.selectOccurrences(occurrences, entries, { settings: { standard: "size", level: 6000 }, known: {}, book: {}, ...options });
  return { sentences, selected, words: selected.map((s) => s.entry.word) };
};

test("人工字幕：跨条拼成一句，去掉音效和说话人标记", () => {
  const { sentences } = analyse([
    event(1000, 1000, "[Music]"),
    event(2000, 2000, "- Dr. Smith wrote\na paper"),
    event(4000, 2000, "about it. Then he left."),
  ]);
  assert.deepEqual(sentences.map((s) => s.text), ["Dr. Smith wrote a paper about it.", "Then he left."]);
  assert.equal(sentences[0].start > 1.9 && sentences[0].start < 2.3, true);
});

test("自动字幕：用逐词时间，忽略换行事件和重叠时长", () => {
  const chunks = Core.parseJson3({ events: [
    { tStartMs: 0, dDurationMs: 99999, id: 1 },
    { tStartMs: 1000, dDurationMs: 5000, segs: [{ utf8: "so" }, { utf8: " in", tOffsetMs: 200 }] },
    { tStartMs: 1990, dDurationMs: 100, aAppend: 1, segs: [{ utf8: "\n" }] },
    { tStartMs: 2000, dDurationMs: 5000, segs: [{ utf8: "college" }, { utf8: " I", tOffsetMs: 1000 }] },
  ] });
  assert.deepEqual(chunks.map((c) => [c.text, c.start]), [["so", 1], ["in", 1.2], ["college", 2], ["I", 3]]);
  assert.equal(chunks[1].end, 2);
});

test("没有标点的字幕也会断句", () => {
  const events = Array.from({ length: 100 }, (_, i) => event(i * 400, 400, "word"));
  const sentences = Core.buildSentences(Core.parseJson3({ events }));
  assert.ok(sentences.length > 1);
  assert.ok(sentences.every((s) => s.text.length < 240));
});

test("只选出少见词，变形还原成词头", () => {
  const { words } = analyse([event(0, 3000, "He's been procrastinating because fashions weren't really ephemeral, you know.")]);
  assert.deepEqual(words, ["procrastinate", "ephemeral"]);
});

test("人名和缩写不提示，句中小写出现过的词仍提示", () => {
  const { words } = analyse([event(0, 5000, "I met Nancy at NASA. Epiphany came late. It was an epiphany.")]);
  assert.deepEqual([...new Set(words)], ["epiphany"]);
});

test("总是大写的普通词汇不会被当成人名", () => {
  const { words } = analyse([event(0, 5000, "Meet the Instant Gratification Monkey and Nancy Kerrigan.")]);
  assert.deepEqual(words, ["gratification"]);
});

test("品牌、派生词和常见合成词不会当成生词", () => {
  const { words } = analyse([
    event(0, 5000, "My iPhone is unusable and the old iphone near the playground staircase is weirdly long-term."),
  ]);
  assert.deepEqual(words, []);
  assert.deepEqual(analyse([event(0, 3000, "a podcast about unhappiness and a listless selfie")]).words, ["listless"]);
});

test("四种标准：越高的水平提示越少，难词始终提示", () => {
  const events = [event(0, 9000, "The banker felt frustration, dread and a dormant, ephemeral, meticulous solitude.")];
  const at = (settings) => analyse(events, { settings }).words;
  for (const [standard, key, values] of [
    ["size", "level", [3000, 6000, 12000]], ["cefr", "cefr", ["A2", "B2", "C1"]],
    ["ielts", "ielts", [4, 6.5, 8]], ["exam", "exam", ["gk", "cet4", "cet6"]],
  ]) {
    const counts = values.map((value) => at({ standard, [key]: value }).length);
    assert.ok(counts[0] > counts[1] && counts[1] >= counts[2] && counts[2] > 0, `${standard}: ${counts}`);
    assert.ok(at({ standard, [key]: values[2] }).includes("ephemeral"), standard);
  }
});

test("全大写字幕不会被当成人名", () => {
  const { words } = analyse([event(0, 3000, "FASHIONS ARE EPHEMERAL AND STRANGE.")]);
  assert.ok(words.includes("ephemeral"));
});

test("认识的词不提示，生词表里的常用词会提示", () => {
  const events = [event(0, 3000, "The ephemeral house.")];
  assert.deepEqual(analyse(events, { known: { ephemeral: 1 }, book: { house: {} } }).words, ["house"]);
});

test("原型链上的名字不会被误认为数据", () => {
  assert.doesNotThrow(() => analyse([event(0, 1000, "constructor valueOf hasOwnProperty")]));
  assert.equal(Core.lookupWord(dict, "hasownproperty"), null);
});

test("提前出现、说完后变暗、重复词只留最近一次", () => {
  const at = (start, word) => ({ start, end: start + 0.5, entry: { word } });
  const list = [at(10, "a"), at(12, "b"), at(20, "a")];
  const show = (t) => Core.visibleAt(list, t, { lead: 1, linger: 4, maxItems: 8 }).map((x) => [x.item.entry.word, x.active]);
  assert.deepEqual(show(8.9), []);
  assert.deepEqual(show(9), [["a", true]]);
  assert.deepEqual(show(15), [["b", true], ["a", false]]);
  assert.deepEqual(show(19.5), [["a", true], ["b", false]]);
});

test("释义按词性拆分", () => {
  assert.deepEqual(Core.parseSenses("n. 邻居\nvi.vt. 邻近\nvt. & vi. 结邻\n线粒体"), [
    { pos: "n.", meaning: "邻居" }, { pos: "vi.vt.", meaning: "邻近" }, { pos: "vt. & vi.", meaning: "结邻" }, { pos: "", meaning: "线粒体" },
  ]);
});

test("短语动词按原形查", () => {
  assert.equal(Core.lookupPhrase(dict, "gave up,").word, "give up");
  assert.ok(Core.lookupPhrase(dict, "gave up").meaning);
});

test("导出：缺释义的跳过，按视频分组，链接标题转义", () => {
  const context = (title, sentence) => ({ title, sentence, videoId: "abc", time: 83.4 });
  const out = Core.buildHeronExport([
    { word: "ephemeral", meaning: "adj. 短暂的，短命的\nn. 短命的东西", contexts: [context("A [1]", "Fashions are ephemeral.")] },
    { word: "blorp", meaning: " ", contexts: [context("A [1]", "x")] },
    { word: "give up", meaning: "放弃", contexts: [context("B", "Never give up."), context("A [1]", "I give up.")] },
  ], new Date(2026, 11, 22, 21, 5, 9));
  assert.deepEqual(out.exported, ["ephemeral", "give up"]);
  assert.deepEqual(out.skipped.map((w) => w.word), ["blorp"]);
  assert.equal(out.payload.deck.slug, "video-vocab-2026-12-22-210509");
  assert.deepEqual(out.payload.items.map((i) => [i.section_order, i.item_order, i.card_type]), [[0, 0, "word"], [1, 0, "word"]]);
  assert.equal(out.payload.items[0].payload.prompt_sub, "adj. / n.");
  assert.equal(out.payload.cards[0].body_md, "来源：[A \\[1\\] 01:23](https://www.youtube.com/watch?v=abc&t=83s)");
  assert.equal(out.payload.cards[1].structured.senses[0].examples.length, 2);
});

test("词典设置：保留用户顺序，去掉无效和重复的，补上新增的词典", () => {
  assert.deepEqual(Dicts.dictList(Core.DEFAULT_SETTINGS.dicts), Core.DEFAULT_SETTINGS.dicts);
  assert.deepEqual(Dicts.dictList([{ id: "collins", enabled: false, open: true }, { id: "gone", enabled: true }, { id: "collins", enabled: true }, null]), [
    { id: "collins", enabled: false, open: true },
    { id: "cambridge-zh", enabled: true, open: false },
    { id: "cambridge-en", enabled: true, open: false },
  ]);
  assert.equal(Dicts.dictList(undefined).length, 3);
});

test("词典网址：短语用连字符，特殊字符转义", () => {
  assert.equal(Dicts.DICTS["cambridge-zh"].url("give up"), "https://dictionary.cambridge.org/dictionary/english-chinese-simplified/give-up");
  assert.equal(Dicts.DICTS.collins.url("O'Clock"), "https://www.collinsdictionary.com/dictionary/english/o-clock");
  assert.equal(Dicts.DICTS.collins.url("../a?b"), "https://www.collinsdictionary.com/dictionary/english/..-a%3Fb");
});

// ---------- 备份 ----------

const bookWord = (word, addedAt, extra = {}) => ({ word, phonetic: "", meaning: "n. 释义", contexts: [], addedAt, exportedAt: 0, ...extra });

test("合并备份：新词加入，已有的词合并例句，认识与生词以后一次操作为准", () => {
  const context = (sentence) => ({ sentence, title: "t", videoId: "v", time: 1 });
  const stored = {
    book: { keep: bookWord("keep", 5, { meaning: "我的释义", contexts: [context("a")] }), later: bookWord("later", 5), earlier: bookWord("earlier", 5) },
    known: { mine: 10 },
    settings: { level: 3000 },
  };
  const data = Core.makeBackup({
    book: { keep: bookWord("keep", 3, { contexts: [context("a"), context("b")], exportedAt: 7 }), fresh: bookWord("fresh", 1), mine: bookWord("mine", 2) },
    known: { later: 9, earlier: 1, extra: 4 },
    settings: { level: 9000 },
  });
  const merged = Core.mergeBackup(stored, JSON.parse(JSON.stringify(data)));
  assert.equal(merged.book.keep.meaning, "我的释义");
  assert.deepEqual(merged.book.keep.contexts.map((c) => c.sentence), ["a", "b"]);
  assert.equal(merged.book.keep.exportedAt, 7);
  assert.deepEqual(Object.keys(merged.book).sort(), ["earlier", "fresh", "keep"]);
  assert.deepEqual(Object.keys(merged.known).sort(), ["extra", "later", "mine"]);
  assert.equal(merged.settings.level, 3000);
  assert.deepEqual(merged.counts, { words: 1, known: 2 });
  assert.throws(() => Core.mergeBackup(stored, { schema_version: 1 }), /备份/);
});

test("本地影片的出处没有网址，导出时只写片名和时间", () => {
  const word = bookWord("reluctant", 1, { contexts: [{ sentence: "He was reluctant.", title: "Movie", videoId: "file:Movie", time: 65 }] });
  assert.equal(Core.sourceUrl(word.contexts[0]), "");
  assert.equal(Core.buildHeronExport([word]).payload.cards[0].body_md, "来源：Movie 01:05");
});
