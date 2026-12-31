// PotPlayer 侧栏：跟着播放进度显示生词，暂停时显示字幕并挑词。
(async () => {
  "use strict";

  const Core = globalThis.VVCore;
  const Dicts = globalThis.VVDicts;
  const Subtitles = globalThis.VVSubtitles;
  const host = globalThis.VVHost;
  const $ = (id) => document.getElementById(id);
  const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const PAUSED = 1;
  const PLAYING = 2;
  const WORD_HEIGHT = 66; // 一个词的大致高度
  const AROUND = 40; // 暂停时前后各显示多少句
  const OVERLAY_ITEMS = 4;
  const EXAMPLES = 2;
  const MAX_PICKS = 300;
  const BOOKMARK = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4 2.5h8v11L8 10.6l-4 2.9z"/></svg>';

  let settings = { ...Core.DEFAULT_SETTINGS };
  let ui = {};
  let book = {};
  let known = {};
  let picks = {}; // 手动选过的字幕：{ 影片路径: { file } 或 { track } }

  let player = { connected: false, position: 0, status: 0, total: 0 };
  let movie = { path: null, title: "" };
  let sources = []; // 可选的字幕：{ id, label, cues } 或 { id, label, track }
  let source = null;
  let queue = []; // 自动挑选时还没试过的内封字幕
  let state = "idle"; // idle | scanning | reading | ready | none | images | failed
  let percent = 0;
  let fallback = null; // 上次选的字幕文件读不到时，改为自动挑选

  let sentences = [];
  let occurrences = [];
  let entries = {};
  let selected = [];

  let expanded = null; // { item, element, resume }，resume 表示收起后要继续播放
  let detail = null;
  let drag = null;
  let dragging = false; // 正在拖词汇量滑块
  let wordsKey = "";
  let linesKey = "";
  let overlayKey = "";
  const pages = new Map(); // 读过的词典网页

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else if (key in el) el[key] = value;
      else el.setAttribute(key, value);
    }
    el.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
    return el;
  }

  async function send(message) {
    const response = await chrome.runtime.sendMessage(message);
    if (!response.ok) throw new Error(response.error);
    return response.result;
  }
  const act = (message) => send(message).catch((error) => host.post({ type: "log", text: `${message.type}: ${error.message}` }));
  const set = (changes) => act({ type: "setSettings", settings: changes });
  const now = () => player.position / 1000;

  // ---------- 字幕 ----------

  function reset() {
    fallback = null;
    sources = [];
    source = null;
    queue = [];
    clearSentences();
  }
  function clearSentences() {
    sentences = [];
    occurrences = [];
    entries = {};
    selected = [];
    expanded = null;
    detail = null;
  }

  host.on("movie", (m) => {
    movie = { path: m.path, title: Subtitles.cleanTitle(m.title) };
    reset();
    state = m.path ? "scanning" : "idle";
    render(true);
  });

  host.on("subtitles", ({ files, tracks }) => {
    const parsed = files.map((f, i) => ({ id: `file:${i}`, name: f.name, path: f.path, label: f.name, cues: Subtitles.parseFile(f.name, f.text) }));
    const embedded = tracks.filter((t) => t.text).map((t) => ({ ...t, id: `track:${t.number}`, track: t.number, label: `内封 ${[t.language, t.name].filter(Boolean).join(" ")}` }));
    sources = [...parsed, ...embedded];
    const automatic = () => {
      queue = Subtitles.rankTracks(embedded);
      const [best] = Subtitles.rankFiles(parsed);
      if (best) use(best);
      else tryNext(tracks.some((t) => !t.text) ? "images" : "none");
    };
    const picked = has(picks, movie.path) ? picks[movie.path] : null;
    const same = picked && sources.find((s) => (picked.file ? s.path === picked.file : s.track === picked.track));
    if (same) use(same);
    else if (picked?.file) {
      fallback = automatic;
      host.post({ type: "loadSubtitle", path: picked.file });
    } else automatic();
  });

  /** 手动选的字幕，下次打开同一部影片时直接用。 */
  function remember(chosen) {
    const { [movie.path]: _, ...others } = picks;
    picks = Object.fromEntries([...Object.entries(others).slice(-MAX_PICKS + 1), [movie.path, chosen.path ? { file: chosen.path } : { track: chosen.track }]]);
    chrome.storage.local.set({ picks });
  }

  function tryNext(otherwise) {
    const next = queue.shift();
    if (next) use(next, otherwise);
    else {
      source = null;
      state = otherwise;
      render(true);
    }
  }

  /** otherwise：自动挑选时，这份不是英文就试下一份，都不是就进入这个状态。手动选的不检查。 */
  function use(next, otherwise = null) {
    source = next;
    clearSentences();
    next.otherwise = otherwise;
    if (next.cues) analyse(next);
    else {
      state = "reading";
      percent = 0;
      host.post({ type: "track", number: next.track });
    }
    render(true);
  }

  host.on("progress", (m) => {
    if (source?.track !== m.number || state !== "reading") return;
    percent = m.percent;
    render();
  });

  host.on("track", (m) => {
    const read = sources.find((s) => s.track === m.number);
    if (!read) return;
    if (!m.error) read.cues = Subtitles.parseTrack(read.codec, m.cues);
    if (source !== read) return;
    if (m.error || (read.otherwise && !Subtitles.isEnglish(read.cues))) tryNext(read.otherwise || "failed");
    else analyse(read);
  });

  host.on("chosen", (m) => {
    const automatic = fallback;
    fallback = null;
    if (m.error) { // 上次用的文件已经不在了
      automatic?.();
      return;
    }
    let added = sources.find((s) => s.path === m.path);
    if (!added) sources.push(added = { id: `file:${sources.length}`, name: m.name, path: m.path, label: m.name });
    added.cues = Subtitles.parseFile(m.name, m.text);
    use(added);
    if (!automatic) remember(added);
  });

  async function analyse(from) {
    const chunks = [];
    for (const c of from.cues) Core.pushWords(chunks, c.text, c.start * 1000, c.end * 1000);
    sentences = Core.buildSentences(chunks);
    Subtitles.attach(sentences, from.cues.filter((c) => c.zh));
    occurrences = Core.indexOccurrences(sentences).sort((a, b) => a.start - b.start);
    let found;
    try {
      found = await send({ type: "lookup", words: [...new Set(occurrences.map((o) => o.norm))] });
    } catch (error) {
      host.post({ type: "log", text: `词典：${error.message}` });
    }
    if (source !== from) return;
    entries = found || {};
    state = found ? "ready" : "failed";
    reselect();
  }

  function reselect() {
    if (expanded && has(known, expanded.item.entry.word)) collapse();
    selected = Core.selectOccurrences(occurrences, entries, { settings, known, book });
    render(true);
  }

  // ---------- 词典 ----------

  function collapse() {
    const { resume } = expanded;
    expanded = null;
    if (resume && player.status === PAUSED) host.post({ type: "play" });
  }

  function toggleWord(item) {
    if (expanded?.item.entry.word === item.entry.word) collapse();
    else {
      let resume = Boolean(expanded?.resume);
      if (settings.pauseOnExpand && player.status === PLAYING) {
        host.post({ type: "pause" });
        resume = true;
      }
      expanded = { item, resume, element: dictsView(item.entry.word) };
    }
    render(true);
    $("words").querySelector(".is-open")?.scrollIntoView({ block: "start" });
  }

  function readPage(id, word) {
    const key = `${id}|${word}`;
    if (!pages.has(key)) {
      const reading = send({ type: "dictPage", id, word }).then((page) => {
        if (page.missing) return { note: "这本词典没有收录这个词。" };
        if (page.blocked) return { note: "词典网站拒绝了读取，请点“原网页”查看。", retry: true };
        const sections = Dicts.parsePage(id, page.html);
        return sections.length ? { sections } : { note: "没能从网页里读出词条，请点“原网页”查看。", retry: true };
      }).catch(() => ({ note: "读取失败，请检查网络后重试。", retry: true }));
      pages.set(key, reading);
      reading.then((result) => result.retry && pages.delete(key));
    }
    return pages.get(key);
  }

  function senseView(s) {
    return h("li", {},
      s.level ? h("span", { className: "level" }, s.level) : null,
      s.label ? h("b", { className: "label" }, s.label) : null,
      s.grammar ? h("span", { className: "grammar" }, s.grammar) : null,
      s.translation ? h("div", { className: "translation" }, s.translation) : null,
      s.definition ? h("div", { lang: "en" }, s.definition) : null,
      ...s.examples.slice(0, EXAMPLES).map((e) => h("div", { className: "example" },
        h("span", { lang: "en" }, e.text), e.translation ? h("div", {}, e.translation) : null)));
  }

  function sectionView(section, word) {
    return h("div", { className: "section" },
      h("div", { className: "section-head" },
        section.title.toLowerCase() === word.toLowerCase() ? null : h("b", { lang: "en" }, section.title),
        section.pos ? h("span", {}, section.pos) : null,
        ...section.phonetics.map((p) => h("span", {}, `${p.region.toUpperCase()} /${p.text}/`.trim()))),
      h("ol", {}, ...section.senses.map(senseView)));
  }

  function dictView({ id, open }, word) {
    const { name, url } = Dicts.DICTS[id];
    const body = h("div", { className: "dict-body" });
    const toggle = h("button", { type: "button", onclick: () => show(body.hidden) }, name);
    let loaded = false;
    async function load() {
      loaded = true;
      body.replaceChildren("正在读取…");
      const { sections, note, retry } = await readPage(id, word);
      if (sections) body.replaceChildren(...sections.map((s) => sectionView(s, word)));
      else body.replaceChildren(note, retry ? h("button", { className: "link", type: "button", onclick: load }, "重试") : "");
    }
    function show(visible) {
      body.hidden = !visible;
      toggle.setAttribute("aria-expanded", visible);
      if (visible && !loaded) load();
    }
    show(open);
    return h("div", {}, h("div", { className: "dict-head" }, toggle,
      h("a", { href: url(word), target: "_blank", rel: "noreferrer" }, "原网页 ↗")), body);
  }

  function dictsView(word) {
    const list = Dicts.dictList(settings.dicts).filter((d) => d.enabled);
    return h("div", { className: "dicts" }, ...(list.length ? list.map((d) => dictView(d, word)) : ["没有启用词典，可以在设置里打开。"]));
  }

  // ---------- 生词 ----------

  const contextOf = (sentence, time) => ({ sentence: sentence.text, title: movie.title, videoId: `file:${movie.title}`, time });

  function wordCard({ item, active }) {
    const { entry } = item;
    const saved = has(book, entry.word);
    const open = expanded?.item.entry.word === entry.word;
    const gloss = Core.shortGloss(saved ? book[entry.word].meaning : entry.meaning);
    const save = saved ? "移出生词表" : "加入生词表";
    const mark = h("button", {
      className: "icon", type: "button", title: save, "aria-label": save,
      onclick: () => act(saved ? { type: "removeWords", words: [entry.word] }
        : { type: "addWord", entry, context: contextOf(sentences[item.sentence], item.start) }),
    });
    mark.innerHTML = BOOKMARK;
    return h("div", { className: `word${active ? " is-active" : ""}${saved ? " is-saved" : ""}${open ? " is-open" : ""}` },
      h("div", { className: "word-row" },
        h("button", { className: "main", type: "button", "aria-expanded": String(open), title: open ? "收起词典" : "展开词典", onclick: () => toggleWord(item) },
          h("span", { className: "name", lang: "en" }, entry.word),
          entry.phonetic ? h("span", { className: "phonetic" }, `/${entry.phonetic}/`) : null,
          h("span", { className: "gloss" }, `${gloss.pos} ${gloss.text}`.trim())),
        mark,
        h("button", { className: "link", type: "button", title: "以后不再提示", onclick: () => act({ type: "setKnown", word: entry.word, known: true }) }, "认识")),
      open ? expanded.element : null);
  }

  function messageText() {
    if (!player.connected) return ["打开 PotPlayer 播放影片，生词会出现在这里。"];
    switch (state) {
      case "idle": return ["在 PotPlayer 里打开一部影片。"];
      case "scanning": return ["正在找字幕…"];
      case "reading": return [`正在读取内封字幕… ${percent}%`];
      case "images": return ["这部影片内封的是图片字幕，现在还不支持。可以另外下载英文 SRT 字幕。", true];
      case "failed": return ["读取失败，请换一份字幕试试。", true];
      case "none": return ["没有找到英文字幕。把字幕文件放到影片旁边，拖进侧栏，或者手动选择。", true];
      default: return [selected.length ? `这部影片有 ${new Set(selected.map((s) => s.entry.word)).size} 个生词，说到时会出现在这里。`
        : "按现在的水平，这部影片没有生词。"];
    }
  }

  function renderWords(force) {
    const list = $("words");
    let visible = [];
    if (player.connected && state === "ready") {
      const maxItems = Math.max(settings.maxItems, Math.floor(innerHeight / WORD_HEIGHT));
      visible = Core.visibleAt(selected, now(), { ...settings, maxItems });
      if (expanded && !visible.some((x) => x.item.entry.word === expanded.item.entry.word)) visible.push({ item: expanded.item, active: false });
    }
    const [text, choose] = visible.length ? [""] : messageText();
    const key = JSON.stringify([text, visible.map((x) => [x.item.start, x.item.entry.word, x.active])]);
    if (!force && key === wordsKey) return visible;
    wordsKey = key;
    $("message").hidden = !text;
    list.hidden = !visible.length;
    $("message").replaceChildren(text, choose ? h("div", {}, h("button", { className: "btn", type: "button", onclick: () => host.post({ type: "chooseSubtitle" }) }, "选择字幕文件")) : "");
    // 上方插入新词时，正在看的词典留在原来的位置
    const top = () => list.querySelector(".is-open")?.getBoundingClientRect().top;
    const before = top();
    const scrolled = list.scrollTop;
    list.replaceChildren(...visible.map(wordCard));
    list.scrollTop = scrolled;
    if (before !== undefined && top() !== undefined) list.scrollTop += top() - before;
    return visible;
  }

  // ---------- 暂停时的字幕 ----------

  function lineView(index, current) {
    const s = sentences[index];
    const tokens = s.chunks.map((chunk, i) => {
      const token = Core.tokensOf(chunk.text)[0];
      const norm = token ? Core.normalise(token.text) : "";
      const entry = has(entries, norm) ? entries[norm] : null;
      const word = entry ? entry.word : norm;
      const kind = word && has(book, word) ? " is-saved"
        : entry && !entry.quiet && Core.isUnfamiliar(entry, settings) && !has(known, word) ? " is-hint" : "";
      const span = h("span", { className: `token${kind}` }, chunk.text);
      span.dataset.chunk = i;
      return span;
    });
    const line = h("div", { className: `line${index === current ? " is-current" : ""}` },
      h("button", { className: "at", type: "button", title: "从这句开始播放", onclick: () => jump(index) }, Core.formatTime(s.start)),
      h("div", {}, h("p", {}, ...tokens.flatMap((t, i) => (i ? [" ", t] : [t]))),
        s.zh ? h("div", { className: "zh", lang: "zh-CN" }, s.zh) : null));
    line.dataset.index = index;
    return line;
  }

  function renderTranscript(force) {
    // 因为展开词典而暂停时，留出地方看词典
    const show = player.connected && state === "ready" && player.status === PAUSED && !expanded?.resume && sentences.length > 0;
    if (!show) {
      if (player.status !== PAUSED) detail = null;
      $("transcript").hidden = true;
      linesKey = "";
      return;
    }
    const current = Math.max(0, Core.sentenceIndexAt(sentences, now()));
    const key = String(current);
    if (!force && key === linesKey) return;
    const moved = key !== linesKey;
    linesKey = key;
    drag = null;
    $("transcript").hidden = false;
    const lines = $("lines");
    const scrolled = lines.scrollTop;
    const from = Math.max(0, current - AROUND);
    const count = Math.min(sentences.length, current + AROUND + 1) - from;
    lines.replaceChildren(...Array.from({ length: count }, (_, i) => lineView(from + i, current)));
    if (moved) {
      const line = lines.querySelector(".is-current");
      lines.scrollTop = line.offsetTop - lines.offsetTop - lines.clientHeight / 3;
    } else lines.scrollTop = scrolled;
    renderDetail();
  }

  function renderDetail() {
    if (!detail) {
      $("detail").replaceChildren("点单词加入生词表，按住拖动可以选短语，点左边的时间从那句开始播放。");
      return;
    }
    const { word } = detail;
    const saved = has(book, word);
    $("detail").replaceChildren(
      h("span", { className: "name", lang: "en" }, word),
      detail.phonetic ? h("span", { className: "phonetic" }, `/${detail.phonetic}/`) : "",
      saved ? h("button", { className: "link", type: "button", onclick: () => act({ type: "removeWords", words: [word] }) }, "移出生词表")
        : h("button", { className: "link", type: "button", onclick: () => act({ type: "addWord", entry: detail, context: detail.context }) }, "加入生词表"),
      has(known, word) ? h("span", {}, "已标为认识")
        : h("button", { className: "link", type: "button", onclick: () => act({ type: "setKnown", word, known: true }) }, "认识"),
      h("div", { className: "meaning" }, (saved ? book[word].meaning : detail.meaning) || "词典里没有释义，可以在生词表里补上。"));
  }

  const tokenAt = (e) => {
    const token = e.target.closest?.(".token");
    return token && { index: Number(token.closest(".line").dataset.index), chunk: Number(token.dataset.chunk), line: token.closest(".line") };
  };
  function markSelection() {
    for (const el of $("lines").querySelectorAll(".is-selecting")) el.classList.remove("is-selecting");
    if (!drag || drag.from === drag.to) return;
    const [lo, hi] = [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)];
    [...drag.line.querySelectorAll(".token")].slice(lo, hi + 1).forEach((el) => el.classList.add("is-selecting"));
  }
  $("lines").addEventListener("pointerdown", (e) => {
    const at = tokenAt(e);
    if (at && !e.button) drag = { index: at.index, line: at.line, from: at.chunk, to: at.chunk };
  });
  $("lines").addEventListener("pointerover", (e) => {
    const at = drag && tokenAt(e);
    if (!at || at.index !== drag.index) return;
    drag.to = at.chunk;
    markSelection();
  });
  addEventListener("pointerup", (e) => {
    const done = drag;
    drag = null;
    markSelection();
    if (done && tokenAt(e)?.index === done.index) pick(done.index, Math.min(done.from, done.to), Math.max(done.from, done.to));
  });

  async function pick(index, from, to) {
    const sentence = sentences[index];
    const chunks = sentence.chunks.slice(from, to + 1);
    let entry;
    if (chunks.length === 1) {
      const token = Core.tokensOf(chunks[0].text)[0];
      const norm = token && Core.normalise(token.text);
      if (!norm) return;
      entry = has(entries, norm) ? entries[norm] : { word: norm, phonetic: "", meaning: "" };
    } else entry = await send({ type: "phrase", text: chunks.map((c) => c.text).join(" ") });
    if (!entry.word) return;
    detail = { ...entry, context: contextOf(sentence, chunks[0].start) };
    if (has(book, entry.word)) renderDetail();
    else act({ type: "addWord", entry, context: detail.context });
  }

  // ---------- 播放控制 ----------

  function jump(index) {
    host.post({ type: "seek", ms: Math.round(Math.max(0, sentences[index].start - 0.2) * 1000) });
    host.post({ type: "play" });
  }
  function step(by) {
    if (!sentences.length) return;
    const index = Core.sentenceIndexAt(sentences, now() + 0.2) + by;
    jump(Math.min(sentences.length - 1, Math.max(0, index)));
  }
  const toggle = () => host.post({ type: player.status === PLAYING ? "pause" : "play" });
  $("previous").addEventListener("click", () => step(-1));
  $("next").addEventListener("click", () => step(1));
  $("toggle").addEventListener("click", toggle);
  addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.target.closest?.("select, input")) return;
    const action = { Space: toggle, ArrowLeft: () => step(-1), ArrowRight: () => step(1) }[e.code];
    if (!action) return;
    e.preventDefault();
    if (!e.repeat) action();
  });
  // 点过的按钮不留焦点，否则空格会再按一次它
  addEventListener("click", (e) => e.detail && e.target.closest?.("button")?.blur());

  // ---------- 全屏叠加 ----------

  function renderOverlay(visible) {
    const line = (text, size, color, gap = 0) => ({ text, size, color, gap });
    const words = [];
    if (settings.overlayHints) {
      for (const { item: { entry } } of visible.filter((x) => x.active).slice(0, OVERLAY_ITEMS)) {
        const saved = has(book, entry.word);
        const gloss = Core.shortGloss(saved ? book[entry.word].meaning : entry.meaning);
        words.push(line(entry.word, 2.8, saved ? accent() : "#ffffff", words.length ? 1 : 0), line(`${gloss.pos} ${gloss.text}`.trim() || " ", 2.1, "#ffffff"));
      }
    }
    const caption = [];
    if (state === "ready" && player.status === PAUSED && sentences.length) {
      const i = Core.sentenceIndexAt(sentences, now());
      if (i > 0) caption.push(line(sentences[i - 1].text, 2.4, "#e4e4e4"));
      if (i >= 0) caption.push(line(sentences[i].text, 3.7, "#ffffff"));
      if (i >= 0 && sentences[i].zh) caption.push(line(sentences[i].zh, 2.6, "#e4e4e4", 0.3));
      caption.push(line(`生词提示：${settings.overlayHints ? "开" : "关"}（Ctrl+Alt+B）`, 1.5, "#c4c4c4", 0.8));
    }
    const key = JSON.stringify([words, caption]);
    if (key === overlayKey) return;
    overlayKey = key;
    host.post({ type: "overlay", words, caption });
  }
  host.on("toggleHints", () => set({ overlayHints: !settings.overlayHints }));

  // ---------- 外框 ----------

  const CHOOSE = "choose";

  const accent = () => getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim();

  function renderFrame() {
    $("title").textContent = movie.path ? movie.title : "Video Vocab";
    $("title").title = movie.path || "";
    $("source").replaceChildren(
      ...(source ? [] : [h("option", { value: "" }, "字幕")]),
      ...sources.map((s) => h("option", { value: s.id }, s.label)), h("option", { value: CHOOSE }, "选择文件…"));
    $("source").value = source ? source.id : "";
    $("source").disabled = !movie.path;
    $("standard").value = settings.standard;
    const { key, options } = Core.CONTROLS[settings.standard];
    $("level").hidden = $("level-text").hidden = Boolean(options);
    $("grade").hidden = !options;
    if (options) {
      $("grade").replaceChildren(...options.map(([value, text]) => h("option", { value: String(value) }, text)));
      $("grade").value = String(settings[key]);
    }
    if (!dragging) {
      $("level").value = settings.level;
      $("level-text").textContent = settings.level;
    }
    const style = ui.style || "plain";
    document.documentElement.dataset.theme = settings.theme;
    $("accent").hidden = style !== "plain";
    if (document.activeElement !== $("accent")) $("accent").value = accent();
    $("style").value = style === "plain" ? "plain" : settings.theme;
  }

  function render(force = false) {
    if (force) renderFrame();
    $("toggle").textContent = player.status === PLAYING ? "暂停" : "播放";
    $("toggle").disabled = $("native").disabled = !player.connected;
    $("previous").disabled = $("next").disabled = !player.connected || !sentences.length;
    $("time").textContent = player.connected && player.total > 0 ? `${Core.formatTime(now())} / ${Core.formatTime(player.total / 1000)}` : "";
    const visible = renderWords(force);
    renderTranscript(force);
    renderOverlay(visible);
  }

  $("standard").append(...Object.entries(Core.CONTROLS).map(([value, c]) => h("option", { value }, c.label)));
  $("standard").addEventListener("change", (e) => set({ standard: e.target.value }));
  $("grade").addEventListener("change", (e) => {
    const { key } = Core.CONTROLS[settings.standard];
    set({ [key]: key === "ielts" ? Number(e.target.value) : e.target.value });
  });
  $("level").addEventListener("input", (e) => { dragging = true; $("level-text").textContent = e.target.value; });
  $("level").addEventListener("change", (e) => { dragging = false; set({ level: Number(e.target.value) }); e.target.blur(); });
  $("style").addEventListener("change", async (e) => {
    const { value } = e.target;
    if (value !== "plain") await set({ theme: value });
    await chrome.storage.local.set({ ui: { ...ui, style: value === "plain" ? "plain" : "blue" } });
    e.target.blur();
  });
  $("accent").addEventListener("change", (e) => {
    chrome.storage.local.set({ ui: { ...ui, accent: e.target.value } });
    e.target.blur();
  });
  $("source").addEventListener("change", (e) => {
    const { value } = e.target;
    e.target.blur();
    if (value === CHOOSE) {
      renderFrame();
      host.post({ type: "chooseSubtitle" });
    } else {
      const chosen = sources.find((s) => s.id === value);
      use(chosen);
      remember(chosen);
    }
  });
  $("native").addEventListener("click", () => host.post({ type: "toggleNativeSubtitle" }));

  // 把字幕文件拖进来。路径只有程序端能读到，所以把文件对象交给它
  const hasFile = (e) => Boolean(movie.path) && e.dataTransfer?.types.includes("Files");
  addEventListener("dragover", (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = hasFile(e) ? "copy" : "none";
    document.body.classList.toggle("is-dropping", hasFile(e));
  });
  addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("is-dropping"); });
  addEventListener("drop", (e) => {
    e.preventDefault();
    document.body.classList.remove("is-dropping");
    if (hasFile(e)) host.postFiles({ type: "dropped" }, e.dataTransfer.files);
  });
  $("open-book").addEventListener("click", () => act({ type: "openBook" }));
  $("open-settings").addEventListener("click", () => act({ type: "openBook", settings: true }));

  // ---------- 开始 ----------

  host.on("state", (m) => {
    const before = player;
    player = m;
    if (expanded?.resume) {
      // 展开词典后先等它真的暂停；之后用户自己继续播放了，就不再替他控制
      if (m.status === PAUSED) expanded.paused = true;
      else if (expanded.paused && m.status === PLAYING) expanded.resume = false;
    }
    if (before.connected !== m.connected) render(true);
    else render();
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.ui) ui = changes.ui.newValue;
    if (changes.picks) return;
    if (changes.settings) {
      const dicts = JSON.stringify(settings.dicts);
      settings = { ...Core.DEFAULT_SETTINGS, ...changes.settings.newValue };
      if (expanded && JSON.stringify(settings.dicts) !== dicts) expanded.element = dictsView(expanded.item.entry.word);
    }
    if (changes.book) book = changes.book.newValue;
    if (changes.known) known = changes.known.newValue;
    reselect();
  });

  addEventListener("resize", () => render(true));
  addEventListener("error", (e) => host.post({ type: "log", text: `${e.message} ${e.filename}:${e.lineno}` }));
  addEventListener("unhandledrejection", (e) => host.post({ type: "log", text: String(e.reason?.stack || e.reason) }));
  host.post({ type: "ready" });
  const stored = await chrome.storage.local.get({ settings: {}, book: {}, known: {}, ui: {}, picks: {} });
  settings = { ...Core.DEFAULT_SETTINGS, ...stored.settings };
  ({ book, known, ui, picks } = stored);
  reselect();
})();
