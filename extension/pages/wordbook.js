(() => {
  "use strict";

  const Core = globalThis.VVCore;
  const $ = (id) => document.getElementById(id);
  const SETTING_IDS = ["level", "lead", "linger", "maxItems"];

  let book = {};
  let known = {};
  let settings = { ...Core.DEFAULT_SETTINGS };
  const checked = new Set();

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    Object.assign(el, props);
    el.append(...children.filter((c) => c !== null && c !== undefined));
    return el;
  }

  async function send(message) {
    const response = await chrome.runtime.sendMessage(message);
    if (!response || !response.ok) throw new Error(response ? response.error : "扩展没有响应");
    return response.result;
  }

  function notify(text) {
    $("notice").hidden = !text;
    $("notice").textContent = text;
  }

  const act = (message) => send(message).catch((error) => notify(`操作没有成功：${error.message}`));

  const matchesFilter = {
    all: () => true,
    new: (w) => !w.exportedAt,
    exported: (w) => Boolean(w.exportedAt),
    empty: (w) => !w.meaning.trim(),
  };

  function visibleWords() {
    const query = $("search").value.trim().toLowerCase();
    return Object.values(book)
      .filter(matchesFilter[$("filter").value] || (() => false))
      .filter((w) => !query || [w.word, w.meaning, ...w.contexts.map((c) => c.sentence)].join("\n").toLowerCase().includes(query))
      .sort((a, b) => b.addedAt - a.addedAt);
  }

  /** 勾选了就导出勾选的，否则导出全部未导出的。 */
  function exportTargets() {
    if (checked.size) return Object.values(book).filter((w) => checked.has(w.word));
    return Object.values(book).filter((w) => !w.exportedAt);
  }

  function renderToolbar() {
    const count = exportTargets().length;
    $("export").textContent = checked.size ? `导出勾选的 ${count} 个词` : `导出 ${count} 个新词`;
    $("export").disabled = !count;
    $("remove").hidden = !checked.size;
    $("remove").textContent = `删除 ${checked.size} 个`;
  }

  function row(w) {
    const meaning = h("textarea", { value: w.meaning, rows: Math.max(1, w.meaning.split("\n").length), placeholder: "补上释义后才能导出" });
    meaning.setAttribute("aria-label", `${w.word} 的释义`);
    meaning.addEventListener("change", () => act({ type: "setMeaning", word: w.word, meaning: meaning.value.trim() }));
    const check = h("input", { type: "checkbox", checked: checked.has(w.word) });
    check.setAttribute("aria-label", `选择 ${w.word}`);
    check.addEventListener("change", () => {
      if (check.checked) checked.add(w.word);
      else checked.delete(w.word);
      renderToolbar();
    });
    const state = !w.meaning.trim() ? ["badge badge--warning", "缺释义"]
      : w.exportedAt ? ["badge badge--success", "已导出"] : ["badge", "新词"];
    return h("tr", {},
      h("td", {}, check),
      h("td", {}, h("div", { className: "name" }, w.word),
        w.phonetic ? h("div", { className: "phonetic" }, `/${w.phonetic}/`) : null),
      h("td", {}, meaning),
      h("td", {}, ...w.contexts.map((c) => h("div", { className: "context" },
        h("div", { lang: "en" }, c.sentence),
        h("a", { href: Core.videoUrl(c.videoId, c.time), target: "_blank", rel: "noreferrer" }, `${c.title} ${Core.formatTime(c.time)}`)))),
      h("td", {}, h("span", { className: state[0] }, state[1])));
  }

  function renderKnown() {
    const query = $("search").value.trim().toLowerCase();
    const words = Object.keys(known).filter((w) => w.includes(query)).sort();
    if (!words.length) return h("div", { className: "empty" }, "还没有标为“认识”的词。");
    return h("div", { className: "known-list" }, ...words.map((word) => {
      const undo = h("button", { type: "button", className: "sq-btn" }, "恢复提示");
      undo.addEventListener("click", () => act({ type: "setKnown", word, known: false }));
      return h("div", { className: "known-item" }, word, undo);
    }));
  }

  function render() {
    document.documentElement.dataset.theme = settings.theme;
    $("theme").textContent = settings.theme === "day" ? "切换到夜间" : "切换到日间";
    for (const word of checked) if (!Object.hasOwn(book, word)) checked.delete(word);
    renderToolbar();
    if (document.activeElement?.tagName !== "TEXTAREA") renderRows();
  }

  function renderRows() {
    if ($("filter").value === "known") {
      $("rows").replaceChildren(renderKnown());
      return;
    }
    const words = visibleWords();
    if (!words.length) {
      $("rows").replaceChildren(h("div", { className: "empty" },
        Object.keys(book).length ? "没有符合条件的词。" : "生词表是空的。看 YouTube 时点“＋”，或暂停后点字幕里的单词，就会存到这里。"));
      return;
    }
    const all = h("input", { type: "checkbox", checked: words.every((w) => checked.has(w.word)) });
    all.setAttribute("aria-label", "全选");
    all.addEventListener("change", () => {
      for (const w of words) {
        if (all.checked) checked.add(w.word);
        else checked.delete(w.word);
      }
      render();
    });
    $("rows").replaceChildren(h("table", {},
      h("thead", {}, h("tr", {},
        h("th", { className: "c-check" }, all), h("th", { className: "c-word" }, "单词"),
        h("th", { className: "c-meaning" }, "释义（可以修改）"), h("th", {}, "例句与出处"), h("th", { className: "c-state" }, "状态"))),
      h("tbody", {}, ...words.map(row))));
  }

  function renderSettings() {
    for (const id of SETTING_IDS) {
      if (document.activeElement === $(id)) continue;
      $(id).value = settings[id];
      $(id).nextElementSibling.textContent = settings[id];
    }
  }

  async function exportWords() {
    const result = Core.buildHeronExport(exportTargets());
    const skipped = result.skipped.length ? `${result.skipped.map((w) => w.word).join("、")} 缺释义，没有导出。` : "";
    if (!result.exported.length) {
      notify(skipped);
      return;
    }
    const blob = new Blob([JSON.stringify(result.payload, null, 2)], { type: "application/json" });
    if (blob.size > Core.MAX_EXPORT_BYTES) {
      notify("文件超过 HeronLab 的 10 MB 上限，请勾选一部分词分批导出。");
      return;
    }
    const url = URL.createObjectURL(blob);
    h("a", { href: url, download: result.filename }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    checked.clear();
    await act({ type: "markExported", words: result.exported });
    notify(`已导出 ${result.exported.length} 个词到 ${result.filename}。在 HeronLab 的 quiz 里打开“导入 / 草案”，选择这个文件。${skipped}`);
  }

  $("export").addEventListener("click", exportWords);
  $("remove").addEventListener("click", () => {
    if (confirm(`从生词表删除 ${checked.size} 个词？删除后不能恢复。`)) act({ type: "removeWords", words: [...checked] });
  });
  $("theme").addEventListener("click", () => act({ type: "setSettings", settings: { theme: settings.theme === "day" ? "night" : "day" } }));
  $("search").addEventListener("input", renderRows);
  $("filter").addEventListener("change", renderRows);
  $("rows").addEventListener("focusout", (e) => {
    if (e.target.tagName === "TEXTAREA") setTimeout(render, 150);
  });
  for (const id of SETTING_IDS) {
    $(id).addEventListener("input", () => { $(id).nextElementSibling.textContent = $(id).value; });
    $(id).addEventListener("change", () => act({ type: "setSettings", settings: { [id]: Number($(id).value) } }));
  }

  async function reload() {
    const stored = await chrome.storage.local.get({ book: {}, known: {}, settings: {} });
    book = stored.book;
    known = stored.known;
    settings = { ...Core.DEFAULT_SETTINGS, ...stored.settings };
    render();
    renderSettings();
  }
  chrome.storage.onChanged.addListener((changes, area) => { if (area === "local") reload(); });
  reload();
})();
