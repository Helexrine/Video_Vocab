// 纯逻辑：字幕解析、生词筛选、HeronLab 导出。
// 不碰 DOM 和 chrome API，content script、service worker、生词表页面和 node 测试共用。
(function (root) {
  "use strict";

  const DEFAULT_SETTINGS = {
    enabled: true,
    standard: "size", // 按哪种标准判断生词：size | cefr | ielts | exam
    level: 6000, // size：认识多少个词（按词族算）
    cefr: "B2",
    ielts: 6.5,
    exam: "cet6",
    lead: 1, // 提前几秒出现
    linger: 4, // 说完后继续高亮几秒
    maxItems: 8, // 侧栏最多保留几个词
    theme: "night",
    panelHeight: 344, // 侧栏词语列表的高度
    dockOpen: true, // 全屏时在右边单独占一栏
    dockWidth: 360, // 全屏侧栏的宽度
    overlayHints: true, // 叠在画面上时是否提示生词
    pauseOnExpand: true, // 展开词典时暂停视频
    dicts: [ // 数组顺序就是显示顺序；open：展开生词时直接显示内容
      { id: "cambridge-zh", enabled: true, open: true },
      { id: "cambridge-en", enabled: true, open: false },
      { id: "collins", enabled: true, open: false },
    ],
  };

  const CEFR_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];

  // 雅思没有官方分级词表。这里先按雅思公布的对照换成 CEFR（5 分为 B1 上限、6.5 为 B2、8 为 C1），
  // 再用各级词汇的难度分界插值，得到相当于认识多少个词。
  const IELTS_SIZES = { 4: 2300, 4.5: 2700, 5: 3100, 5.5: 3700, 6: 4400, 6.5: 5100, 7: 6400, 7.5: 7900, 8: 9500, 8.5: 11500, 9: 14000 };

  // bits 对应 dict.json 里的考试掩码，包含更低阶的考试；比 size 更常见的超纲词也算认识
  const EXAMS = {
    gk: { name: "高考", bits: 0b11, size: 3500 },
    cet4: { name: "四级", bits: 0b111, size: 4800 },
    cet6: { name: "六级", bits: 0b1111, size: 6500 },
    ky: { name: "考研", bits: 0b10111, size: 6500 },
    ielts: { name: "雅思词表", bits: 0b1000111, size: 7000 },
    toefl: { name: "托福词表", bits: 0b101111, size: 8000 },
    gre: { name: "GRE 词表", bits: 0b11111111, size: 14000 },
  };

  /** 按用户选的标准，这个词是不是生词。 */
  function isUnfamiliar(entry, settings) {
    switch (settings.standard) {
      case "cefr":
        return Math.abs(entry.cefr) > CEFR_LEVELS.indexOf(settings.cefr) + 1;
      case "ielts":
        return entry.rank > (IELTS_SIZES[settings.ielts] || IELTS_SIZES[6.5]);
      case "exam": {
        const exam = EXAMS[settings.exam] || EXAMS.cet6;
        return !(entry.exams & exam.bits) && entry.rank > exam.size;
      }
      default:
        return entry.rank > settings.level;
    }
  }

  const CONTROLS = {
    size: { key: "level", label: "词汇量" },
    cefr: { key: "cefr", label: "CEFR", options: CEFR_LEVELS.slice(0, 5).map((l) => [l, l]) },
    ielts: { key: "ielts", label: "雅思分数", options: Object.keys(IELTS_SIZES).map(Number).sort((a, b) => a - b).map((n) => [n, n.toFixed(1)]) },
    exam: { key: "exam", label: "考试词表", options: Object.entries(EXAMS).map(([id, e]) => [id, e.name]) },
  };

  /** 按当前标准，刚好认识和刚好不认识的例词，给设置页预览用。 */
  function previewWords(dict, settings, count = 14) {
    const all = Object.keys(dict.words)
      .filter((w) => !w.includes("-") && w.length > 3 && !dict.words[w][5] && (dict.words[w][4] || dict.words[w][3] > 0))
      .map((w) => lookupWord(dict, w))
      .filter((e, i, list) => e && list[i].word === e.word)
      .sort((a, b) => a.rank - b.rank || (a.word < b.word ? -1 : 1));
    const spread = (list) => {
      const step = Math.max(1, Math.floor(list.length / count));
      return list.filter((_, i) => i % step === Math.floor(step / 2)).slice(0, count);
    };
    const unknown = all.filter((e) => isUnfamiliar(e, settings));
    const familiar = all.filter((e) => !isUnfamiliar(e, settings));
    return { known: spread(familiar.slice(-420)), unknown: spread(unknown.slice(0, 420)) };
  }

  // 缩写去掉尾巴后就是基础词，没有提示价值
  const CONTRACTION = /^(?:[a-z]+n't|(?:i|you|he|she|it|we|they|that|there|here|what|who|where|when|how|why|let)'(?:s|m|re|ve|ll|d)|y'all|ma'am|o'clock|'?(?:em|cause|til|bout))$/;
  const TOKEN = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
  const SENTENCE_END = /[.!?…]["'”’)\]]*$/;
  const ABBREVIATION = /(?:^|\s)(?:mr|mrs|ms|dr|prof|st|vs|etc|e\.g|i\.e|jr|sr|[a-z])\.$/i;

  // ---------- 字幕 ----------

  /** 把 YouTube json3 字幕转成带时间的词块：[{text, start, end}]，时间单位为秒。 */
  function parseJson3(data) {
    const events = (data && data.events ? data.events : []).filter(
      (e) => e.segs && !e.aAppend && e.segs.some((s) => s.utf8 && s.utf8.trim())
    );
    const chunks = [];
    events.forEach((event, i) => {
      const start = event.tStartMs || 0;
      let end = start + (event.dDurationMs || 3000);
      const next = events[i + 1];
      // 自动字幕是滚动显示的，前后两条的时间会重叠
      if (next && next.tStartMs > start) end = Math.min(end, next.tStartMs);
      const timed = event.segs.some((s) => s.tOffsetMs);
      if (timed) {
        event.segs.forEach((seg, j) => {
          const from = start + (seg.tOffsetMs || 0);
          const following = event.segs[j + 1];
          const to = following && following.tOffsetMs ? start + following.tOffsetMs : end;
          pushWords(chunks, (seg.utf8 || "").trim(), from, Math.max(from, to));
        });
      } else {
        pushWords(chunks, event.segs.map((s) => s.utf8 || "").join(""), start, end);
      }
    });
    return chunks;
  }

  /** 人工字幕只有整句时间，按字符位置估算每个词说出的时刻。 */
  function pushWords(chunks, raw, startMs, endMs) {
    const text = raw
      .replace(/\[[^\]]*\]|♪|♫/g, " ")
      .replace(/^\s*(?:-|>>+)\s*/gm, " ")
      .replace(/[\u200b\u200e\u200f\ufeff]/g, "");
    const total = text.length || 1;
    for (const m of text.matchAll(/\S+/g)) {
      const at = (offset) => (startMs + ((endMs - startMs) * offset) / total) / 1000;
      chunks.push({ text: m[0], start: at(m.index), end: at(m.index + m[0].length) });
    }
  }

  /** 把词块拼成句子。自动字幕可能没有标点，这时按停顿和长度切。 */
  function buildSentences(chunks) {
    const sentences = [];
    let current = null;
    const close = () => {
      if (current) {
        current.text = current.chunks.map((c) => c.text).join(" ");
        sentences.push(current);
      }
      current = null;
    };
    for (const chunk of chunks) {
      if (current) {
        const last = current.chunks[current.chunks.length - 1];
        const gap = chunk.start - last.end;
        const tooLong = current.length > 220 || (current.length > 90 && gap > 0.35);
        if (gap > 1.5 || tooLong) close();
      }
      if (!current) current = { start: chunk.start, end: chunk.end, chunks: [], length: 0 };
      current.chunks.push(chunk);
      current.end = Math.max(current.end, chunk.end);
      current.length += chunk.text.length + 1;
      if (SENTENCE_END.test(chunk.text) && !ABBREVIATION.test(chunk.text)) close();
    }
    close();
    return sentences;
  }

  /** 某一时刻正在说的句子；两句之间的停顿归前一句。第一句之前返回 -1。 */
  function sentenceIndexAt(sentences, time) {
    let lo = 0;
    let hi = sentences.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sentences[mid].start <= time + 0.05) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }

  // ---------- 词 ----------

  function tokensOf(text) {
    return [...text.matchAll(TOKEN)].map((m) => ({ text: m[0], index: m.index }));
  }

  /** 去掉大小写和所有格，得到用来查词典的形式；数字和缩写返回空串。 */
  function normalise(token) {
    let word = token.toLowerCase().replace(/’/g, "'");
    if (/\d/.test(word) || CONTRACTION.test(word)) return "";
    word = word.replace(/'(?:s|re|ve|ll|d|m)$/, "").replace(/'$/, "");
    return word.length > 1 ? word : "";
  }

  const own = (object, key) => (Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined);

  /** 在词典里查一个词，返回 {word, rank, phonetic, meaning} 或 null。 */
  function lookupWord(dict, normalised) {
    const get = (w) => {
      const head = own(dict.forms, w) || w;
      const row = own(dict.words, head);
      return row
        ? { word: head, rank: row[0], phonetic: row[1], meaning: row[2], cefr: row[3], exams: row[4], quiet: row[5] === 1 }
        : null;
    };
    const direct = get(normalised);
    if (direct || !normalised.includes("-")) return direct;
    // 词典没有的复合词（deadline-based），取其中最少见的一部分
    return normalised.split("-").filter((p) => p.length > 2).map(get).filter(Boolean)
      .sort((a, b) => b.rank - a.rank)[0] || null;
  }

  /** 查短语动词：gave up -> give up。 */
  function lookupPhrase(dict, text) {
    const parts = tokensOf(text).map((t) => t.text.toLowerCase().replace(/’/g, "'"));
    const plain = parts.join(" ");
    const lemma = [own(dict.forms, parts[0]) || parts[0], ...parts.slice(1)].join(" ");
    for (const phrase of [plain, lemma]) {
      const meaning = own(dict.phrases, phrase);
      if (meaning) return { word: phrase, rank: 0, phonetic: "", meaning };
    }
    return { word: plain, rank: 0, phonetic: "", meaning: "" };
  }

  /**
   * 找出专有名词：在句子中间只以大写形式出现过的词。
   * 全大写字幕没有大小写信息，不做判断。
   */
  function findProperNouns(sentences) {
    const lower = new Set();
    const upperMid = new Set();
    let capsTokens = 0;
    let total = 0;
    for (const s of sentences) {
      tokensOf(s.text).forEach((t, i) => {
        if (!/^\p{L}{2,}/u.test(t.text)) return;
        const word = normalise(t.text);
        if (!word) return;
        total++;
        const isCaps = t.text === t.text.toUpperCase();
        if (isCaps) capsTokens++;
        const first = t.text[0];
        if (first === first.toLowerCase()) lower.add(word);
        else if (i > 0 || isCaps) upperMid.add(word);
      });
    }
    if (total && capsTokens / total > 0.6) return new Set();
    return new Set([...upperMid].filter((w) => !lower.has(w)));
  }

  /** 整个视频里词典能查到的所有词，按出现时间排序。是否显示由 selectOccurrences 决定。 */
  function indexOccurrences(sentences) {
    const proper = findProperNouns(sentences);
    const out = [];
    sentences.forEach((sentence, si) => {
      for (const chunk of sentence.chunks) {
        for (const token of tokensOf(chunk.text)) {
          const norm = normalise(token.text);
          if (norm) {
            // iPhone、YouTube 这类中间有大写的一定是品牌或人名
            const brand = /\p{Ll}\p{Lu}/u.test(token.text);
            out.push({ norm, brand, form: token.text, start: chunk.start, end: chunk.end, sentence: si, proper: proper.has(norm) });
          }
        }
      }
    });
    return out;
  }

  /**
   * 按水平和用户操作筛选。
   * entries: {norm: 词典条目}；known: {词头: 时间}；book: {词头: 生词}
   * 生词表里的词总是提示，标为“认识”的词从不提示。
   */
  function selectOccurrences(occurrences, entries, { settings, known, book }) {
    return occurrences
      .map((o) => ({ ...o, entry: own(entries, o.norm) }))
      .filter(({ entry, proper, brand }) => {
        if (!entry || own(known, entry.word)) return false;
        if (own(book, entry.word)) return true;
        if (brand || entry.quiet) return false;
        // 考试大纲里的词即使总是大写（Instant Gratification Monkey）也不是人名
        return (!proper || entry.exams > 0) && isUnfamiliar(entry, settings);
      });
  }

  /** 某一时刻侧栏该显示的词，新的在前。只由时间决定，所以拖动进度条也正确。 */
  function visibleAt(selected, time, { lead, linger, maxItems }) {
    const seen = new Set();
    const out = [];
    for (let i = upperBound(selected, time + lead) - 1; i >= 0 && out.length < maxItems; i--) {
      const item = selected[i];
      if (seen.has(item.entry.word)) continue;
      seen.add(item.entry.word);
      out.push({ item, active: time <= item.end + linger });
    }
    return out;
  }

  function upperBound(list, time) {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].start <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // ---------- 释义 ----------

  const POS_LINE = /^([a-z]+\.(?:\s*&?\s*[a-z]+\.)*)\s*(.*)$/i;

  /** "adj. 短暂的\nn. 短命的东西" -> [{pos, meaning}] */
  function parseSenses(meaning) {
    return String(meaning || "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const m = line.match(POS_LINE);
        return m && m[2] ? { pos: m[1], meaning: m[2] } : { pos: "", meaning: line };
      });
  }

  /** 侧栏用的极短释义，只留第一个词性的前几个意思。 */
  function shortGloss(meaning, count = 2) {
    const [first] = parseSenses(meaning);
    if (!first) return { pos: "", text: "" };
    return { pos: first.pos, text: first.meaning.split(/[，；]/).slice(0, count).join("，") };
  }

  function formatTime(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const pad = (n) => String(n).padStart(2, "0");
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
  }

  function videoUrl(videoId, seconds) {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${Math.max(0, Math.floor(seconds))}s`;
  }

  /** 生词出处的网址。桌面版的本地影片没有网址，返回空串。 */
  function sourceUrl(context) {
    return String(context.videoId).startsWith("file:") ? "" : videoUrl(context.videoId, context.time);
  }

  // ---------- 备份：在扩展和桌面版之间搬生词表 ----------

  const MAX_CONTEXTS = 5;
  const BACKUP_TYPE = "video-vocab-backup";
  const LEVEL_KEYS = ["standard", "level", "cefr", "ielts", "exam", "dicts"];

  function makeBackup({ book, known, settings }, now = new Date()) {
    return { type: BACKUP_TYPE, version: 1, savedAt: now.getTime(), book, known, settings };
  }

  /** 把备份合并进现有数据。同一个词一边是生词、一边标了“认识”时，以后一次操作为准。 */
  function mergeBackup(stored, data) {
    if (!data || data.type !== BACKUP_TYPE || typeof data.book !== "object" || typeof data.known !== "object") {
      throw new Error("这不是 Video Vocab 的备份文件");
    }
    const book = { ...stored.book };
    const known = { ...stored.known };
    const counts = { words: 0, known: 0 };
    const text = (value) => (typeof value === "string" ? value : "");
    const number = (value) => (Number.isFinite(value) ? value : 0);
    for (const [key, w] of Object.entries(data.book || {})) {
      if (!w || w.word !== key || key === "__proto__") continue;
      const addedAt = number(w.addedAt);
      if (number(own(known, key)) > addedAt) continue;
      const old = own(book, key);
      const contexts = [...(old ? old.contexts : [])];
      for (const c of Array.isArray(w.contexts) ? w.contexts : []) {
        if (!c || contexts.some((x) => x.sentence === c.sentence && x.videoId === c.videoId)) continue;
        contexts.push({ sentence: text(c.sentence), title: text(c.title), videoId: text(c.videoId), time: number(c.time) });
      }
      book[key] = {
        word: key,
        phonetic: (old && old.phonetic) || text(w.phonetic),
        meaning: (old && old.meaning) || text(w.meaning),
        contexts: contexts.slice(-MAX_CONTEXTS),
        addedAt: old ? Math.min(old.addedAt, addedAt) : addedAt,
        exportedAt: Math.max(old ? old.exportedAt : 0, number(w.exportedAt)),
      };
      delete known[key];
      if (!old) counts.words++;
    }
    for (const [key, time] of Object.entries(data.known || {})) {
      if (key === "__proto__" || own(known, key)) continue;
      const old = own(book, key);
      if (old && old.addedAt > number(time)) continue;
      delete book[key];
      known[key] = number(time) || 1;
      counts.known++;
    }
    // 水平设置只在这边还没设置过时带过来
    const settings = Object.keys(stored.settings).length ? stored.settings
      : Object.fromEntries(LEVEL_KEYS.filter((k) => own(data.settings || {}, k) !== undefined).map((k) => [k, data.settings[k]]));
    return { book, known, settings, counts };
  }

  // ---------- 导出到 HeronLab（QuizImportPayload v1） ----------

  const MAX_EXPORT_BYTES = 10 * 1024 * 1024;

  /**
   * 没有释义的词无法出题，放进 skipped 交给界面提示。
   * slug 和 source_ref 带时间戳：HeronLab 会拒绝重复的导入。
   */
  function buildHeronExport(words, now = new Date()) {
    const pad = (n) => String(n).padStart(2, "0");
    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const stamp = `${date}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const skipped = [];
    const usable = [];
    for (const w of words) (parseSenses(w.meaning).length ? usable : skipped).push(w);

    const sectionOf = (w) => (w.contexts[0] && w.contexts[0].title) || "未分类";
    const sections = [...new Set(usable.map(sectionOf))];
    const itemCounts = new Map();
    const items = [];
    const cards = [];
    const ordered = [...usable].sort((a, b) => sections.indexOf(sectionOf(a)) - sections.indexOf(sectionOf(b)));
    for (const w of ordered) {
      const section = sectionOf(w);
      const order = itemCounts.get(section) || 0;
      itemCounts.set(section, order + 1);
      const senses = parseSenses(w.meaning);
      const examples = [...new Set(w.contexts.map((c) => c.sentence).filter(Boolean))];
      items.push({
        section_title: section,
        section_order: sections.indexOf(section),
        item_order: order,
        prompt: senses.map((s) => s.meaning).join("；"),
        answer_canonical: w.word,
        aliases: [],
        payload: {
          prompt_sub: [...new Set(senses.map((s) => s.pos).filter(Boolean))].join(" / "),
          hint: `${w.word[0]}-`,
          explanation: examples.join("\n"),
        },
        card_ref: w.word,
        card_type: "word", // HeronLab 没有短语类型，短语也用单词卡
      });
      cards.push({
        card_type: "word",
        canonical_name: w.word,
        aliases: [],
        structured: {
          senses: senses.map((s, i) => ({
            pos: s.pos,
            meaning: s.meaning,
            examples: i === 0 ? examples : [],
            synonyms: [],
            antonyms: [],
          })),
        },
        body_md: w.contexts.map((c) => {
          const label = `${c.title || "YouTube"} ${formatTime(c.time)}`.replace(/[\\[\]]/g, "\\$&");
          const url = sourceUrl(c);
          return url ? `来源：[${label}](${url})` : `来源：${label}`;
        }).join("\n\n"),
      });
    }
    return {
      skipped,
      exported: ordered.map((w) => w.word),
      filename: `video-vocab-${stamp}.json`,
      payload: {
        schema_version: 1,
        deck: {
          title: `Video Vocab ${date} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
          slug: `video-vocab-${stamp}`,
          description: "从视频收集的生词",
          question_type: "text_recall",
          source_type: "video_vocab",
          source_ref: `export-${stamp}`,
          tags: ["video"],
        },
        items,
        cards,
        source_meta: { tool: "Video_Vocab" },
      },
    };
  }

  const api = {
    DEFAULT_SETTINGS, MAX_EXPORT_BYTES, CEFR_LEVELS, IELTS_SIZES, EXAMS, CONTROLS, isUnfamiliar, previewWords,
    parseJson3, pushWords, buildSentences, sentenceIndexAt, tokensOf, normalise, lookupWord, lookupPhrase,
    findProperNouns, indexOccurrences, selectOccurrences, visibleAt,
    parseSenses, shortGloss, formatTime, videoUrl, sourceUrl, makeBackup, mergeBackup, MAX_CONTEXTS, buildHeronExport,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.VVCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
