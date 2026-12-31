// 播放页界面：侧边生词，暂停时的完整字幕与挑词。
(() => {
  "use strict";

  const Core = globalThis.VVCore;
  const REQUEST = "video-vocab:request";
  const RESPONSE = "video-vocab:response";
  const Dicts = globalThis.VVDicts;
  const OVERLAY_ITEMS = 4;
  const WORD_HEIGHT = 69; // 一个词连同间距的大致高度
  const PANEL_HEIGHT = { min: 140, max: 1200 };
  const DOCK_WIDTH = { min: 280, max: 800 };
  const EXAMPLES = 2; // 每个义项最多显示几条例句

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
  let dismissed = false; // 这次暂停已经收起了字幕卡
  let drag = null;
  let expanded = null; // 展开词典的词：{ item, element, resume }，resume 表示收起后要继续播放
  const dictPages = new Map(); // 本页读过的词条，避免重复请求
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

  const set = (changes) => act({ type: "setSettings", settings: changes });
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

  // 用常驻的样式表：<link> 在元素换位置时会重新加载，侧栏会闪一下无样式的内容
  const sheets = ["src/theme.css", "src/panel.css"].map((file) => {
    const sheet = new CSSStyleSheet();
    fetch(chrome.runtime.getURL(file)).then((r) => r.text()).then((css) => sheet.replaceSync(css))
      .catch((error) => console.warn("[Video Vocab]", error));
    return sheet;
  });

  function createHost(role) {
    const host = document.createElement("div");
    host.dataset.role = role;
    host.id = `video-vocab-${role}`;
    const root = host.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = sheets;
    const body = h("div");
    root.append(body);
    // 播放器会把冒泡上来的点击当成“播放 / 暂停”
    for (const type of ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend", "contextmenu"]) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }
    // 不抢焦点，点完按钮后空格仍然是播放 / 暂停
    body.addEventListener("mousedown", (e) => {
      if (!e.target.closest("input, select, .dict-body")) e.preventDefault();
    });
    return { host, body };
  }

  const panel = createHost("panel");
  const caption = createHost("caption");
  const handle = createHost("handle"); // 全屏侧栏收起后，画面右边缘的展开按钮
  caption.host.hidden = true;
  handle.host.hidden = true;
  handle.body.append(h("button", {
    className: "handle", type: "button", title: "展开侧栏", onclick: () => set({ dockOpen: true }),
  }, "‹ 生词"));

  // ---------- 全屏侧栏 ----------

  let dockWidth = 0; // 侧栏现在占的宽度，0 表示没有占用

  /** 全屏的是整个网页，且播放器在通栏容器里，才能把它收窄。 */
  function canDock() {
    const full = document.fullscreenElement;
    return Boolean(settings.enabled && full?.contains(document.body)
      && document.querySelector("ytd-watch-flexy #full-bleed-container")?.contains(player()));
  }

  /** 从画面右边分出一栏。YouTube 只在窗口 resize 时重排画面和控制条，所以要通知它。 */
  function setDock(width) {
    width = width && Math.round(Math.min(width, innerWidth / 2));
    if (width === dockWidth) return;
    dockWidth = width;
    const page = document.documentElement;
    page.style.setProperty("--video-vocab-dock", `${width}px`);
    page.classList.toggle("video-vocab-docked", width > 0);
    window.dispatchEvent(new Event("resize"));
  }

  function closeDock() {
    if (expanded) collapse();
    set({ dockOpen: false });
  }

  /** 全屏时单独占一栏；否则视频右侧有空间就放在旁边，影院模式、窄窗口或侧栏收起时叠在画面上。 */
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
    const dockable = canDock();
    const docked = dockable && settings.dockOpen;
    const where = docked ? "dock" : beside ? "side" : "overlay";
    const parent = docked ? document.body : beside ? side : p;
    if (panel.host.parentElement !== parent) {
      if (beside) parent.prepend(panel.host);
      else parent.append(panel.host);
    }
    if (panel.host.dataset.place !== where) {
      panel.host.dataset.place = where;
      panelKey = "";
    }
    if (!docked) setDock(0);
    else if (!panel.resizing) setDock(settings.dockWidth);
    if (caption.host.parentElement !== p) p.append(caption.host, handle.host);
    handle.host.hidden = !dockable || docked;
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
    dismissed = false;
    expanded = null;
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
    if (expanded && (!settings.enabled || has(known, expanded.item.entry.word))) collapse();
    selected = Core.selectOccurrences(occurrences, entries, { settings, known, book });
    render(true);
  }

  // ---------- 侧栏 ----------

  function contextOf(sentence, time) {
    return { sentence: sentence.text, title: videoTitle(), videoId, time };
  }

  // ---------- 词典 ----------

  function collapse() {
    const { resume } = expanded;
    expanded = null;
    if (resume && video()?.paused) video().play();
  }

  function toggleWord(item) {
    const same = expanded?.item.entry.word === item.entry.word;
    if (same) collapse();
    else {
      const v = video();
      let resume = Boolean(expanded?.resume);
      if (settings.pauseOnExpand && v && !v.paused) {
        v.pause();
        resume = true;
      }
      expanded = { item, resume, element: dictsView(item.entry.word) };
    }
    render(true);
    reveal();
  }

  /** 把展开的词滚到列表顶部，尽量多露出词典内容。 */
  function reveal() {
    const card = panel.list.querySelector(".is-open");
    if (card) panel.list.scrollTop += card.getBoundingClientRect().top - panel.list.getBoundingClientRect().top - 10;
  }

  function readDict(id, word) {
    const key = `${id}|${word}`;
    if (!dictPages.has(key)) {
      const reading = send({ type: "dictPage", id, word }).then((page) => {
        if (page.missing) return { note: "这本词典没有收录这个词。" };
        if (page.blocked) return { note: "词典网站拒绝了读取，请点“原网页”查看。", retry: true };
        const sections = Dicts.parsePage(id, page.html);
        return sections.length ? { sections } : { note: "没能从网页里读出词条，可能是网页改版了，请点“原网页”查看。", retry: true };
      }).catch(() => ({ note: "读取失败，请检查网络后重试。", retry: true }));
      dictPages.set(key, reading);
      reading.then((result) => result.retry && dictPages.delete(key));
    }
    return dictPages.get(key);
  }

  function senseView(s) {
    return h("li", {},
      s.level ? h("span", { className: "level" }, s.level) : null,
      s.label ? h("b", { className: "label" }, s.label) : null,
      s.grammar ? h("span", { className: "grammar" }, s.grammar) : null,
      s.translation ? h("div", { className: "translation" }, s.translation) : null,
      s.definition ? h("div", { className: "definition", lang: "en" }, s.definition) : null,
      ...s.examples.slice(0, EXAMPLES).map((e) => h("div", { className: "example" },
        h("span", { lang: "en" }, e.text), e.translation ? h("div", {}, e.translation) : null)));
  }

  function sectionView(section, word) {
    const title = section.title.toLowerCase() === word.toLowerCase() ? "" : section.title;
    return h("div", { className: "section" },
      h("div", { className: "section-head" },
        title ? h("b", { lang: "en" }, title) : null,
        section.pos ? h("span", { className: "pos" }, section.pos) : null,
        ...section.phonetics.map((p) => h("span", { className: "phonetic" }, `${p.region.toUpperCase()} /${p.text}/`.trim()))),
      h("ol", {}, ...section.senses.map(senseView)));
  }

  function dictView({ id, open }, word) {
    const { name, url } = Dicts.DICTS[id];
    const body = h("div", { className: "dict-body", hidden: true });
    const toggle = h("button", { className: "dict-toggle", type: "button", onclick: () => show(body.hidden) },
      h("span", { className: "tri" }), name);
    let loaded = false;
    async function load() {
      loaded = true;
      body.replaceChildren(h("div", { className: "note", role: "status" }, "正在读取…"));
      const { sections, note, retry } = await readDict(id, word);
      if (sections) {
        body.replaceChildren(...sections.map((s) => sectionView(s, word)));
        // 读到内容后列表才够长，第一次读完再滚一次；之后不再打扰用户
        if (expanded && !expanded.revealed && expanded.element.contains(body)) {
          expanded.revealed = true;
          reveal();
        }
      } else {
        body.replaceChildren(h("div", { className: "note", role: "status" }, note,
          retry ? h("button", { className: "sq-btn", type: "button", onclick: load }, "重试") : null));
      }
    }
    function show(visible) {
      body.hidden = !visible;
      toggle.setAttribute("aria-expanded", visible);
      if (visible && !loaded) load();
    }
    show(open);
    return h("div", { className: "dict" },
      h("div", { className: "dict-head" }, toggle,
        h("a", { href: url(word), target: "_blank", rel: "noreferrer", title: `在${name}网站查看` }, "原网页 ↗")),
      body);
  }

  function dictsView(word) {
    const list = Dicts.dictList(settings.dicts).filter((d) => d.enabled);
    return h("div", { className: "dicts" }, ...(list.length ? list.map((d) => dictView(d, word))
      : [h("div", { className: "note" }, "没有启用词典，可以在设置里打开。")]));
  }

  // ---------- 词语卡片 ----------

  function wordCard({ item, active }) {
    const { entry } = item;
    const saved = has(book, entry.word);
    const gloss = Core.shortGloss(saved ? book[entry.word].meaning : entry.meaning);
    const open = expanded?.item.entry.word === entry.word;
    return h("div", { className: `word${active ? " is-active" : ""}${open ? " is-open" : ""}` },
      h("button", {
        className: "tri-btn", type: "button", "aria-expanded": String(open), "aria-label": `${entry.word} 的词典解释`,
        title: open ? "收起词典" : "展开词典", onclick: () => toggleWord(item),
      }, h("span", { className: "tri" })),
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
      }, "认识"),
      open ? expanded.element : null);
  }

  /** 展开的词一直留在侧栏，不会被新词顶掉。 */
  function withExpanded(visible) {
    if (!expanded || visible.some((x) => x.item.entry.word === expanded.item.entry.word)) return visible;
    return [...visible, { item: expanded.item, active: false }];
  }

  function renderPanel(force) {
    const overlay = panel.host.dataset.place === "overlay";
    const docked = panel.host.dataset.place === "dock";
    const v = video();
    const ad = adShowing();
    let visible = [];
    if (settings.enabled && status === "ready" && v && !ad) {
      const maxItems = overlay ? settings.maxItems : Math.max(settings.maxItems,
        Math.floor((docked && panel.list ? panel.list.clientHeight : settings.panelHeight) / WORD_HEIGHT));
      visible = Core.visibleAt(selected, v.currentTime, { ...settings, maxItems });
      if (overlay) visible = visible.filter((x) => x.active).slice(0, OVERLAY_ITEMS);
      visible = withExpanded(visible);
    }
    const key = JSON.stringify([panel.host.dataset.place, ad, visible.map((x) => [x.item.start, x.item.entry.word, x.active])]);
    if (!force && key === panelKey) return;
    panelKey = key;

    panel.host.hidden = overlay && (!settings.enabled || !settings.overlayHints || (status === "ready" && !visible.length) || status === "loading");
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
    if (!panel.resizing) panel.list.style.setProperty("--list-height", `${settings.panelHeight}px`);
    panel.grip.hidden = !settings.enabled || docked;
    panel.sideGrip.hidden = panel.close.hidden = !docked;
    panel.toggle.hidden = docked;
    panel.mute.hidden = !overlay;
    // 上方插入新词时，正在看的词典内容留在原来的位置
    const top = () => panel.list.querySelector(".is-open")?.getBoundingClientRect().top;
    const before = top();
    const scrolled = panel.list.scrollTop;
    panel.list.replaceChildren(...content);
    panel.list.scrollTop = scrolled;
    if (before !== undefined && top() !== undefined) panel.list.scrollTop += top() - before;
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
    panel.list = h("div", { className: "list" });
    panel.toggle = h("button", { className: "sq-btn", type: "button", title: "开启或关闭生词提示", onclick: () => set({ enabled: !settings.enabled }) });
    panel.theme = h("button", { className: "sq-btn", type: "button", title: "切换配色", onclick: () => set({ theme: settings.theme === "day" ? "night" : "day" }) });
    panel.close = h("button", { className: "sq-btn", type: "button", title: "收起侧栏，视频恢复满屏", onclick: closeDock }, "收起 ›");
    panel.mute = h("button", {
      className: "sq-btn mute", type: "button", title: "关闭画面上的生词提示，暂停时可以在字幕卡上重新打开", "aria-label": "关闭生词提示",
      onclick: () => setOverlayHints(false),
    }, "×");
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
        panel.theme, panel.toggle, panel.close),
      panel.list, panel.foot, buildGrips());
    panel.body.append(panel.mute, panel.frame, panel.sideGrip);
  }

  function setOverlayHints(on) {
    if (!on && expanded && panel.host.dataset.place === "overlay") collapse();
    set({ overlayHints: on });
  }

  /** 侧栏底边调高度，全屏侧栏的左边缘调宽度。返回底边。 */
  function buildGrips() {
    panel.grip = resizer({
      className: "grip", label: "侧栏高度", title: "上下拖动调整侧栏高度", orientation: "horizontal",
      setting: "panelHeight", limits: () => PANEL_HEIGHT, step: WORD_HEIGHT, keys: ["ArrowUp", "ArrowDown"],
      position: (e) => e.pageY,
      apply: (height) => panel.list.style.setProperty("--list-height", `${height}px`),
    });
    panel.sideGrip = resizer({
      className: "side-grip", label: "侧栏宽度", title: "左右拖动调整侧栏宽度", orientation: "vertical",
      setting: "dockWidth", limits: () => ({ min: DOCK_WIDTH.min, max: Math.min(DOCK_WIDTH.max, innerWidth / 2) }),
      step: 20, keys: ["ArrowRight", "ArrowLeft"],
      position: (e) => -e.clientX, // 往左拖是变宽
      apply: setDock,
    });
    return panel.grip;
  }

  /** 可以拖动的边，也可以用方向键。keys 依次是减小、增大。 */
  function resizer({ className, label, title, orientation, setting, limits, step, keys, position, apply }) {
    const clamp = (size) => Math.round(Math.max(limits().min, Math.min(limits().max, size)));
    const save = (size) => set({ [setting]: size });
    let start = null;
    let size = 0;
    const finish = (e) => {
      if (!start) return;
      if (e.type === "pointercancel") size = settings[setting];
      start = null;
      grip.classList.remove("is-dragging");
      apply(size);
      // 存好之后才交还给 render，否则会先闪回旧的大小
      save(size).finally(() => { panel.resizing = false; });
    };
    const grip = h("div", {
      className, role: "separator", tabIndex: 0, title,
      "aria-orientation": orientation, "aria-label": label,
      onpointerdown: (e) => {
        if (e.button) return;
        grip.setPointerCapture(e.pointerId);
        grip.classList.add("is-dragging");
        panel.resizing = true;
        size = clamp(settings[setting]);
        start = { at: position(e), size };
      },
      onpointermove: (e) => {
        if (!start) return;
        size = clamp(start.size + position(e) - start.at);
        apply(size);
      },
      onpointerup: finish,
      onpointercancel: finish,
      onkeydown: (e) => {
        const direction = keys.indexOf(e.key);
        if (direction < 0) return;
        e.preventDefault();
        e.stopPropagation(); // YouTube 用方向键调音量和进度
        save(clamp(clamp(settings[setting]) + (direction ? step : -step)));
      },
    });
    return grip;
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

  function dismiss(value) {
    dismissed = value;
    render(true);
  }

  /** X 收起字幕卡，再按一次重新显示。看物理按键，中文输入法下也有效。 */
  function onKey(e) {
    if (e.code !== "KeyX" || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return;
    if (e.composedPath()[0].closest?.("input:not([type=range]), textarea, select, [contenteditable]:not([contenteditable=false])")) return;
    if (caption.host.hidden && !dismissed) return;
    dismiss(!dismissed);
  }

  function renderCaption(force) {
    const v = video();
    const show = settings.enabled && status === "ready" && v && v.paused && !v.ended && !v.seeking && !adShowing() && sentences.length > 0;
    if (!show) {
      if (!v || !v.paused) {
        pausedAt = null;
        detail = null;
        dismissed = false;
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
    if (captionIndex < 0 || dismissed) {
      captionKey = "";
      caption.host.hidden = true;
      return;
    }
    const key = `${pausedAt}|${captionIndex}|${panel.host.dataset.place}`;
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
        h("div", { className: "tools" },
          panel.host.dataset.place === "overlay" ? h("button", {
            className: `sq-btn${settings.overlayHints ? " is-on" : ""}`, type: "button", "aria-pressed": String(settings.overlayHints),
            title: "播放时是否在画面右上角提示生词", onclick: () => setOverlayHints(!settings.overlayHints),
          }, `生词提示：${settings.overlayHints ? "开" : "关"}`) : null,
          h("button", { className: "sq-btn", type: "button", title: "收起字幕卡（X），视频保持暂停", "aria-label": "收起字幕卡", onclick: () => dismiss(true) }, "×"),
          h("i"),
          h("button", { className: "sq-btn", type: "button", title: "下一句", disabled: captionIndex === sentences.length - 1, onclick: () => move(1) }, "›"),
          h("button", { className: "sq-btn", type: "button", title: "从这句开始重播", onclick: replay }, "重播"))),
      detailView()));
  }

  // ---------- 主循环 ----------

  function render(force = false) {
    if (!videoId) return;
    renderPanel(force);
    renderCaption(force);
    fitOverlay();
    document.documentElement.classList.toggle("video-vocab-hide-captions",
      settings.enabled && (status === "ready" || status === "loading"));
  }

  /** 叠在画面上时，词语列表最低到暂停字幕或播放控制条的上方。 */
  function fitOverlay() {
    if (panel.host.dataset.place !== "overlay" || panel.host.hidden) return;
    const bottom = caption.host.hidden ? player().getBoundingClientRect().bottom - 76
      : caption.body.getBoundingClientRect().top;
    const height = Math.max(120, Math.round(bottom - panel.list.getBoundingClientRect().top - 14));
    panel.list.style.setProperty("--overlay-height", `${height}px`);
  }

  function teardown() {
    setDock(0);
    for (const { host } of [panel, caption, handle]) host.remove();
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
    for (const { host } of [panel, caption, handle]) host.dataset.theme = settings.theme;
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.settings) {
      const dicts = JSON.stringify(settings.dicts);
      settings = { ...Core.DEFAULT_SETTINGS, ...changes.settings.newValue };
      if (expanded && JSON.stringify(settings.dicts) !== dicts) expanded.element = dictsView(expanded.item.entry.word);
    }
    if (changes.book) book = changes.book.newValue || {};
    if (changes.known) known = changes.known.newValue || {};
    applyTheme();
    if (videoId) place();
    reselect();
  });

  chrome.storage.local.get({ settings: {}, book: {}, known: {} }).then((stored) => {
    settings = { ...Core.DEFAULT_SETTINGS, ...stored.settings };
    book = stored.book;
    known = stored.known;
    applyTheme();
    document.head.append(h("style", {}, `
      .video-vocab-hide-captions .ytp-caption-window-container { display: none !important; }
      .video-vocab-docked ytd-watch-flexy #full-bleed-container { width: calc(100% - var(--video-vocab-dock)) !important; }
    `));
    document.addEventListener("keydown", onKey);
    for (const type of ["pause", "play", "seeked"]) {
      document.addEventListener(type, () => render(), true); // 媒体事件不冒泡，用捕获
    }
    document.addEventListener("play", (e) => {
      if (expanded && e.target === video()) expanded.resume = false; // 用户自己继续播放了，之后不再替他控制
    }, true);
    document.addEventListener("yt-navigate-finish", tick);
    document.addEventListener("fullscreenchange", tick);
    setInterval(tick, 200);
    tick();
  });
})();
