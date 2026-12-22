// 播放页界面：侧边生词，暂停时的完整字幕与挑词。
(() => {
  "use strict";

  const Core = globalThis.VVCore;
  const REQUEST = "video-vocab:request";
  const RESPONSE = "video-vocab:response";
  const OVERLAY_ITEMS = 4;

  const MESSAGES = {
    loading: "正在读取字幕。有广告时会等广告结束。",
    "no-english": "这个视频没有英文字幕，无法提示生词。",
    player: "没有读到视频信息，请重试。",
    token: "没有拿到字幕，请重试；仍不行就手动开关一次 CC 字幕。",
    empty: "YouTube 返回了空字幕，请重试。",
    network: "读取字幕失败，请检查网络后重试。",
    dict: "词典加载失败，请重试。",
    updated: "扩展已更新，请刷新页面。",
  };

  let settings = { ...Core.DEFAULT_SETTINGS };
  let book = {};
  let known = {};

  let videoId = null;
  let status = "loading"; // loading | ready | MESSAGES 里的错误
  let sentences = [];
  let occurrences = [];
  let entries = {};
  let selected = [];

  let captionIndex = -1; // 暂停字幕正在看的句子
  let pausedAt = null;
  let detail = null; // 暂停字幕下方显示的词
  let drag = null;
  let panelKey = "";
  let captionKey = "";

  // ---------- 工具 ----------

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else if (key in el && key !== "list") el[key] = value;
      else el.setAttribute(key, value);
    }
    el.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
    return el;
  }

  async function send(message) {
    let response;
    try {
      response = await chrome.runtime.sendMessage(message);
    } catch (error) {
      if (!chrome.runtime?.id) {
        status = "updated";
        render(true);
      }
      throw error;
    }
    if (!response || !response.ok) throw new Error(response ? response.error : "no response");
    return response.result;
  }

  const act = (message) => send(message).catch((error) => console.warn("[Video Vocab]", error));
  const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const video = () => document.querySelector("#movie_player video");
  const player = () => document.querySelector("#movie_player");
  const adShowing = () => Boolean(player()?.classList.contains("ad-showing"));

  function currentVideoId() {
    return location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") : null;
  }

  function videoTitle() {
    const heading = document.querySelector("ytd-watch-metadata h1");
    return (heading?.textContent || document.title.replace(/^\(\d+\)\s*/, "").replace(/ - YouTube$/, "")).trim();
  }

  // ---------- 宿主元素 ----------

  function createHost(role) {
    const host = document.createElement("div");
    host.dataset.role = role;
    host.id = `video-vocab-${role}`;
    const root = host.attachShadow({ mode: "open" });
    for (const file of ["src/theme.css", "src/panel.css"]) {
      root.append(h("link", { rel: "stylesheet", href: chrome.runtime.getURL(file) }));
    }
    const body = h("div");
    root.append(body);
    // 播放器会把冒泡上来的点击当成“播放 / 暂停”
    for (const type of ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend", "contextmenu"]) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }
    // 不抢焦点，点完按钮后空格仍然是播放 / 暂停
    body.addEventListener("mousedown", (e) => {
      if (!e.target.closest("input, select")) e.preventDefault();
    });
    return { host, body };
  }

  const panel = createHost("panel");
  const caption = createHost("caption");
  caption.host.hidden = true;

  /** 视频右侧有空间就放在旁边，影院模式、全屏或窄窗口就叠在画面上。 */
  function place() {
    const p = player();
    if (!p) return;
    const side = document.querySelector("ytd-watch-flexy #secondary-inner");
    let beside = false;
    if (side && !document.fullscreenElement) {
      const a = p.getBoundingClientRect();
      const b = side.getBoundingClientRect();
      beside = b.width > 200 && b.left >= a.right - 10 && b.top < a.bottom;
    }
    const where = beside ? "side" : "overlay";
    const parent = beside ? side : p;
    if (panel.host.parentElement !== parent) {
      if (beside) parent.prepend(panel.host);
      else parent.append(panel.host);
    }
    if (panel.host.dataset.place !== where) {
      panel.host.dataset.place = where;
      panelKey = "";
    }
    if (caption.host.parentElement !== p) p.append(caption.host);
  }

  // ---------- 载入字幕 ----------

  function requestCaptions() {
    status = "loading";
    sentences = [];
    occurrences = [];
    selected = [];
    entries = {};
    captionIndex = -1;
    pausedAt = null;
    detail = null;
    document.dispatchEvent(new CustomEvent(REQUEST, { detail: JSON.stringify({ videoId }) }));
    render(true);
  }

  document.addEventListener(RESPONSE, async (event) => {
    let result;
    try {
      result = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!result || result.videoId !== videoId) return;
    if (result.error) {
      status = has(MESSAGES, result.error) ? result.error : "network";
      render(true);
      return;
    }
    const forVideo = videoId;
    const nextSentences = Core.buildSentences(Core.parseJson3(result.data));
    const nextOccurrences = Core.indexOccurrences(nextSentences);
    let nextEntries;
    try {
      nextEntries = await send({ type: "lookup", words: [...new Set(nextOccurrences.map((o) => o.norm))] });
    } catch {
      if (forVideo === videoId && status !== "updated") {
        status = "dict";
        render(true);
      }
      return;
    }
    if (forVideo !== videoId) return;
    sentences = nextSentences;
    occurrences = nextOccurrences;
    entries = nextEntries;
    status = "ready";
    reselect();
  });

  function reselect() {
    selected = Core.selectOccurrences(occurrences, entries, { settings, known, book });
    render(true);
  }

  // ---------- 侧栏 ----------

  function contextOf(sentence, time) {
    return { sentence: sentence.text, title: videoTitle(), videoId, time };
  }

  function wordCard({ item, active }) {
    const { entry } = item;
    const saved = has(book, entry.word);
    const gloss = Core.shortGloss(saved ? book[entry.word].meaning : entry.meaning);
    return h("div", { className: `word${active ? " is-active" : ""}` },
      h("div", { className: "main" },
        h("span", { className: "name" }, entry.word),
        entry.phonetic ? h("span", { className: "phonetic" }, `/${entry.phonetic}/`) : null,
        h("div", { className: "gloss" },
          gloss.pos ? h("span", { className: "pos" }, gloss.pos) : null, gloss.text)),
      h("button", {
        className: `sq-btn${saved ? " is-on" : ""}`, type: "button",
        title: saved ? "已在生词表，点击移出" : "加入生词表",
        onclick: () => saved
          ? act({ type: "removeWords", words: [entry.word] })
          : act({ type: "addWord", entry, context: contextOf(sentences[item.sentence], item.start) }),
      }, saved ? "已存" : "＋"),
      h("button", {
        className: "sq-btn", type: "button", title: saved ? "我认识了：移出生词表，以后不再提示" : "我认识，以后不再提示",
        onclick: () => act({ type: "setKnown", word: entry.word, known: true }),
      }, "认识"));
  }

  function renderPanel(force) {
    const overlay = panel.host.dataset.place === "overlay";
    const v = video();
    const ad = adShowing();
    let visible = [];
    if (settings.enabled && status === "ready" && v && !ad) {
      visible = Core.visibleAt(selected, v.currentTime, settings);
      if (overlay) visible = visible.filter((x) => x.active).slice(0, OVERLAY_ITEMS);
    }
    const key = JSON.stringify([overlay, ad, visible.map((x) => [x.item.start, x.item.entry.word, x.active])]);
    if (!force && key === panelKey) return;
    panelKey = key;

    panel.host.hidden = overlay && (!settings.enabled || (status === "ready" && !visible.length) || status === "loading");
    let content;
    if (visible.length) content = visible.map(wordCard);
    else {
      const text = status !== "ready" ? MESSAGES[status]
        : selected.length ? `这个视频有 ${new Set(selected.map((s) => s.entry.word)).size} 个生词，说到时会出现在这里。`
          : "按现在的词汇量，这个视频没有生词。可以把下面的水平调低。";
      const canRetry = !["ready", "loading", "no-english", "updated"].includes(status);
      content = [h("div", { className: "message", role: "status" }, text,
        canRetry ? h("div", {}, h("button", { className: "btn btn--primary", type: "button", onclick: requestCaptions }, "重试")) : null)];
    }

    // 拖动滑块时不能重建它，否则拖动会中断，所以外框只建一次
    if (!panel.list) buildPanel();
    panel.frame.classList.toggle("is-on", settings.enabled);
    panel.list.hidden = panel.foot.hidden = !settings.enabled;
    panel.list.replaceChildren(...content);
    panel.toggle.textContent = settings.enabled ? "开" : "关";
    panel.toggle.classList.toggle("is-on", settings.enabled);
    panel.theme.textContent = settings.theme === "day" ? "夜间" : "日间";
    panel.standard.value = settings.standard;
    const { key: settingKey, options } = Core.CONTROLS[settings.standard];
    panel.level.hidden = panel.levelText.hidden = Boolean(options);
    panel.grade.hidden = !options;
    if (options && panel.grade.dataset.standard !== settings.standard) {
      panel.grade.dataset.standard = settings.standard;
      panel.grade.replaceChildren(...options.map(([value, text]) => h("option", { value: String(value) }, text)));
    }
    if (options) panel.grade.value = String(settings[settingKey]);
    if (!panel.dragging) {
      panel.level.value = settings.level;
      panel.levelText.textContent = settings.level;
    }
  }

  function buildPanel() {
    const set = (changes) => act({ type: "setSettings", settings: changes });
    panel.list = h("div", { className: "list" });
    panel.toggle = h("button", { className: "sq-btn", type: "button", title: "开启或关闭生词提示", onclick: () => set({ enabled: !settings.enabled }) });
    panel.theme = h("button", { className: "sq-btn", type: "button", title: "切换配色", onclick: () => set({ theme: settings.theme === "day" ? "night" : "day" }) });
    panel.levelText = h("b");
    panel.level = h("input", {
      type: "range", min: "1000", max: "15000", step: "500",
      oninput: (e) => {
        panel.dragging = true;
        panel.levelText.textContent = e.target.value;
      },
      onchange: (e) => {
        panel.dragging = false;
        set({ level: Number(e.target.value) });
        e.target.blur();
      },
    });
    panel.level.setAttribute("aria-label", "我的词汇量");
    panel.standard = h("select", { title: "按哪种标准判断生词", onchange: (e) => set({ standard: e.target.value }) },
      ...Object.entries(Core.CONTROLS).map(([value, c]) => h("option", { value }, c.label)));
    panel.grade = h("select", {
      title: "我的水平",
      onchange: (e) => {
        const { key } = Core.CONTROLS[settings.standard];
        set({ [key]: key === "ielts" ? Number(e.target.value) : e.target.value });
      },
    });
    panel.foot = h("div", { className: "foot", title: "水平越高，提示的词越少" },
      "我的", panel.standard, panel.level, panel.levelText, panel.grade,
      h("button", { className: "sq-btn", type: "button", onclick: () => act({ type: "openBook", settings: true }) }, "设置"));
    panel.frame = h("div", { className: "panel" },
      h("div", { className: "head" },
        h("span", { className: "title" }, "Video Vocab"),
        h("button", { className: "sq-btn", type: "button", onclick: () => act({ type: "openBook" }) }, "生词表"),
        panel.theme, panel.toggle),
      panel.list, panel.foot);
    panel.body.append(panel.frame);
  }

  // ---------- 暂停字幕 ----------

  function pick(sentenceIndex, from, to) {
    const sentence = sentences[sentenceIndex];
    const chunks = sentence.chunks.slice(Math.min(from, to), Math.max(from, to) + 1);
    const context = contextOf(sentence, chunks[0].start);
    if (chunks.length === 1) {
      const token = Core.tokensOf(chunks[0].text)[0];
      const norm = token && Core.normalise(token.text);
      if (!norm) return;
      const entry = has(entries, norm) ? entries[norm] : { word: norm, phonetic: "", meaning: "" };
      save(entry, context);
    } else {
      const text = chunks.map((c) => c.text).join(" ");
      send({ type: "phrase", text }).then((entry) => entry.word && save(entry, context), () => {});
    }
  }

  function save(entry, context) {
    detail = entry;
    if (has(book, entry.word)) render(true);
    else act({ type: "addWord", entry, context });
  }

  function sentenceView(index, previous) {
    const sentence = sentences[index];
    const spans = sentence.chunks.map((chunk, i) => {
      const token = Core.tokensOf(chunk.text)[0];
      const norm = token ? Core.normalise(token.text) : "";
      const entry = has(entries, norm) ? entries[norm] : null;
      const word = entry ? entry.word : norm;
      const saved = word && has(book, word);
      const hint = entry && !entry.quiet && Core.isUnfamiliar(entry, settings) && !has(known, word);
      const span = h("span", { className: `token${saved ? " is-saved" : hint ? " is-hint" : ""}` }, chunk.text);
      span.addEventListener("pointerdown", (e) => {
        if (e.button) return;
        drag = { index, from: i, to: i, spans };
      });
      span.addEventListener("pointerenter", () => {
        if (!drag || drag.index !== index) return;
        drag.to = i;
        const lo = Math.min(drag.from, i);
        const hi = Math.max(drag.from, i);
        spans.forEach((s, n) => s.classList.toggle("is-selecting", hi > lo && n >= lo && n <= hi));
      });
      return span;
    });
    return h("div", { className: `sentence${previous ? " previous" : ""}`, lang: "en" },
      ...spans.flatMap((s, i) => (i ? [" ", s] : [s])));
  }

  caption.body.addEventListener("pointerup", () => {
    if (!drag) return;
    const { index, from, to } = drag;
    drag = null;
    pick(index, from, to);
  });
  window.addEventListener("pointerup", () => {
    if (!drag) return;
    drag.spans.forEach((s) => s.classList.remove("is-selecting"));
    drag = null;
  });

  function move(step) {
    captionIndex = Math.min(sentences.length - 1, Math.max(0, captionIndex + step));
    detail = null;
    render(true);
  }

  function replay() {
    const v = video();
    if (!v || !sentences[captionIndex]) return;
    v.currentTime = Math.max(0, sentences[captionIndex].start - 0.2);
    v.play();
  }

  function detailView() {
    if (!detail) return h("div", { className: "detail" }, h("span", { className: "gloss" }, "点单词加入生词表，按住拖动可以选短语。"));
    const { word } = detail;
    const saved = has(book, word);
    const meaning = saved ? book[word].meaning : detail.meaning;
    return h("div", { className: "detail" },
      h("span", { className: "name" }, word),
      detail.phonetic ? h("span", { className: "phonetic" }, `/${detail.phonetic}/`) : null,
      h("span", { className: "gloss" }, meaning || "词典里没有释义，可以在生词表里补上。"),
      saved
        ? h("button", { className: "sq-btn", type: "button", onclick: () => act({ type: "removeWords", words: [word] }) }, "移出生词表")
        : null,
      has(known, word) ? h("span", { className: "badge badge--success" }, "认识")
        : h("button", {
          className: "sq-btn", type: "button", title: "移出生词表，以后不再提示",
          onclick: () => act({ type: "setKnown", word, known: true }),
        }, "认识"));
  }

  function renderCaption(force) {
    const v = video();
    const show = settings.enabled && status === "ready" && v && v.paused && !v.ended && !v.seeking && !adShowing() && sentences.length > 0;
    if (!show) {
      if (!v || !v.paused) {
        pausedAt = null;
        detail = null;
      }
      caption.host.hidden = true;
      captionKey = "";
      return;
    }
    if (pausedAt !== v.currentTime) {
      pausedAt = v.currentTime;
      captionIndex = Core.sentenceIndexAt(sentences, v.currentTime);
      detail = null;
    }
    if (captionIndex < 0) {
      caption.host.hidden = true;
      return;
    }
    const key = `${pausedAt}|${captionIndex}`;
    if (!force && key === captionKey) return;
    captionKey = key;
    drag = null;
    caption.host.hidden = false;
    caption.body.replaceChildren(h("div", { className: "caption" },
      h("div", { className: "lines" },
        h("button", { className: "sq-btn", type: "button", title: "上一句", disabled: captionIndex === 0, onclick: () => move(-1) }, "‹"),
        h("div", {},
          captionIndex > 0 ? sentenceView(captionIndex - 1, true) : null,
          sentenceView(captionIndex, false)),
        h("div", { style: "display:flex;gap:6px" },
          h("button", { className: "sq-btn", type: "button", title: "下一句", disabled: captionIndex === sentences.length - 1, onclick: () => move(1) }, "›"),
          h("button", { className: "sq-btn", type: "button", title: "从这句开始重播", onclick: replay }, "重播"))),
      detailView()));
  }

  // ---------- 主循环 ----------

  function render(force = false) {
    if (!videoId) return;
    renderPanel(force);
    renderCaption(force);
    document.documentElement.classList.toggle("video-vocab-hide-captions",
      settings.enabled && (status === "ready" || status === "loading"));
  }

  function teardown() {
    panel.host.remove();
    caption.host.remove();
    document.documentElement.classList.remove("video-vocab-hide-captions");
  }

  function tick() {
    const id = currentVideoId();
    if (id !== videoId) {
      videoId = id;
      if (id) requestCaptions();
      else teardown();
    }
    if (!videoId) return;
    place();
    render();
  }

  function applyTheme() {
    for (const { host } of [panel, caption]) host.dataset.theme = settings.theme;
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.settings) settings = { ...Core.DEFAULT_SETTINGS, ...changes.settings.newValue };
    if (changes.book) book = changes.book.newValue || {};
    if (changes.known) known = changes.known.newValue || {};
    applyTheme();
    reselect();
  });

  chrome.storage.local.get({ settings: {}, book: {}, known: {} }).then((stored) => {
    settings = { ...Core.DEFAULT_SETTINGS, ...stored.settings };
    book = stored.book;
    known = stored.known;
    applyTheme();
    document.head.append(h("style", {}, ".video-vocab-hide-captions .ytp-caption-window-container { display: none !important; }"));
    for (const type of ["pause", "play", "seeked"]) {
      document.addEventListener(type, () => render(), true); // 媒体事件不冒泡，用捕获
    }
    document.addEventListener("yt-navigate-finish", tick);
    document.addEventListener("fullscreenchange", tick);
    setInterval(tick, 200);
    tick();
  });
})();
