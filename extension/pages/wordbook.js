(() => {
  "use strict";

  const Core = globalThis.VVCore;
  const Dicts = globalThis.VVDicts;
  const $ = (id) => document.getElementById(id);
  const SETTING_IDS = ["lead", "linger", "maxItems"];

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

  function sourceView(c) {
    const label = `${c.title} ${Core.formatTime(c.time)}`;
    const href = Core.sourceUrl(c);
    return href ? h("a", { href, target: "_blank", rel: "noreferrer" }, label) : h("div", { className: "source" }, label);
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
        sourceView(c)))),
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

  const save = (changes) => act({ type: "setSettings", settings: changes });

  function renderGrade() {
    const { key, options } = Core.CONTROLS[settings.standard];
    if (options) {
      $("grade").replaceChildren("我的水平", ...options.map(([value, text]) => {
        const on = settings[key] === value;
        const button = h("button", { type: "button", className: `sq-btn${on ? " is-on" : ""}` }, text);
        button.setAttribute("aria-pressed", on);
        button.addEventListener("click", () => save({ [key]: value }));
        return button;
      }));
    } else if (!$("level")) {
      const output = h("output", {}, String(settings.level));
      const slider = h("input", { type: "range", id: "level", min: "1000", max: "15000", step: "500" });
      slider.value = settings.level;
      slider.setAttribute("aria-label", "我的词汇量");
      slider.addEventListener("input", () => {
        output.textContent = slider.value;
        preview({ ...settings, level: Number(slider.value) });
      });
      slider.addEventListener("change", () => save({ level: Number(slider.value) }));
      $("grade").replaceChildren("我大约认识", slider, output, "个词");
    } else if (document.activeElement !== $("level")) {
      $("level").value = settings.level;
      $("level").nextElementSibling.textContent = settings.level;
    }
  }

  // ---------- 词典：拖动排序、启用、默认展开 ----------

  let dragged = null;

  function renderDicts() {
    if (dragged) return;
    const list = Dicts.dictList(settings.dicts);
    const focused = document.activeElement?.dataset.key;
    $("dicts").replaceChildren(...list.map((dict, index) => dictRow(list, dict, index)));
    if (focused) $("dicts").querySelector(`[data-key="${focused}"]`)?.focus(); // 重建后焦点留在原处
  }

  function dictRow(list, dict, index) {
    const { name } = Dicts.DICTS[dict.id];
    const change = (changes) => save({ dicts: list.map((d) => (d === dict ? { ...d, ...changes } : d)) });
    const handle = h("button", { type: "button", className: "handle", title: "拖动排序，也可以按上下方向键" }, "⠿");
    handle.dataset.key = `${dict.id}-handle`;
    handle.setAttribute("aria-label", `移动${name}，现在排第 ${index + 1}`);
    handle.addEventListener("keydown", (e) => {
      const to = index + ({ ArrowUp: -1, ArrowDown: 1 }[e.key] || 0);
      if (to === index || !list[to]) return;
      e.preventDefault();
      const next = list.filter((d) => d !== dict);
      next.splice(to, 0, dict);
      save({ dicts: next });
    });
    const check = (key, text, disabled) => {
      const input = h("input", { type: "checkbox", checked: dict[key], disabled });
      input.dataset.key = `${dict.id}-${key}`;
      input.addEventListener("change", () => change({ [key]: input.checked }));
      return h("label", { className: "check" }, input, ` ${text}`);
    };
    const li = h("li", { className: dict.enabled ? "" : "is-off" },
      handle, h("b", {}, name), check("enabled", "启用", false), check("open", "默认展开", !dict.enabled));
    li.dataset.id = dict.id;
    // 用指针事件而不是 HTML 拖放，触屏也能用
    handle.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      handle.setPointerCapture(e.pointerId);
      dragged = li;
      li.classList.add("is-dragging");
    });
    handle.addEventListener("pointermove", (e) => {
      if (dragged !== li) return;
      // 只移动旁边的行：移动正在拖的这一行会让浏览器中断拖动
      const middle = (el) => { const box = el.getBoundingClientRect(); return box.top + box.height / 2; };
      const { previousElementSibling: above, nextElementSibling: below } = li;
      if (above && e.clientY < middle(above)) li.after(above);
      else if (below && e.clientY > middle(below)) li.before(below);
    });
    const finish = (e) => {
      if (dragged !== li) return;
      dragged = null;
      const order = [...$("dicts").children].map((x) => x.dataset.id);
      li.classList.remove("is-dragging");
      if (e.type === "pointercancel" || order.every((id, i) => id === list[i].id)) renderDicts();
      else save({ dicts: order.map((id) => list.find((d) => d.id === id)) });
    };
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("lostpointercapture", finish);
    return li;
  }

  let previewKey = "";
  async function preview(forSettings) {
    const key = JSON.stringify(["standard", "level", "cefr", "ielts", "exam"].map((k) => forSettings[k]));
    if (key === previewKey) return;
    previewKey = key;
    const result = await act({ type: "preview", settings: forSettings });
    if (!result || key !== previewKey) return; // 拖动时只显示最后一次的结果
    for (const side of ["known", "unknown"]) {
      $(`preview-${side}`).replaceChildren(...result[side].flatMap((e, i) => [
        ...(i ? [", "] : []), h("span", { title: e.meaning }, e.word)]));
    }
  }

  function renderView() {
    const showSettings = location.hash === "#settings";
    $("view-settings").hidden = !showSettings;
    $("view-words").hidden = showSettings;
    for (const link of document.querySelectorAll("nav a")) {
      if ((link.hash === "#settings") === showSettings) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (showSettings) preview(settings);
  }

  function renderSettings() {
    document.querySelector(`input[name="standard"][value="${settings.standard}"]`).checked = true;
    renderGrade();
    renderView();
    renderDicts();
    $("pauseOnExpand").checked = settings.pauseOnExpand;
    for (const id of SETTING_IDS) {
      if (document.activeElement === $(id)) continue;
      $(id).value = settings[id];
      $(id).nextElementSibling.textContent = settings[id];
    }
  }

  function download(text, filename) {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    h("a", { href: url, download: filename }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function saveBackup() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const filename = `video-vocab-backup-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.json`;
    download(JSON.stringify(Core.makeBackup({ book, known, settings }, now)), filename);
    $("backup-note").textContent = `已保存到 ${filename}。`;
  }

  async function loadBackup(file) {
    try {
      const { words, known: marked } = await send({ type: "importBackup", data: JSON.parse(await file.text()) });
      $("backup-note").textContent = `已导入 ${words} 个生词、${marked} 个“认识”的词。原来就有的词合并了例句。`;
    } catch (error) {
      $("backup-note").textContent = `导入没有成功：${error instanceof SyntaxError ? "文件内容不完整" : error.message}`;
    }
  }

  async function exportWords() {
    const result = Core.buildHeronExport(exportTargets());
    const skipped = result.skipped.length ? `${result.skipped.map((w) => w.word).join("、")} 缺释义，没有导出。` : "";
    if (!result.exported.length) {
      notify(skipped);
      return;
    }
    const text = JSON.stringify(result.payload, null, 2);
    if (new Blob([text]).size > Core.MAX_EXPORT_BYTES) {
      notify("文件超过 HeronLab 的 10 MB 上限，请勾选一部分词分批导出。");
      return;
    }
    download(text, result.filename);
    checked.clear();
    await act({ type: "markExported", words: result.exported });
    notify(`已导出 ${result.exported.length} 个词到 ${result.filename}。在 HeronLab 的 quiz 里打开“导入 / 草案”，选择这个文件。${skipped}`);
  }

  $("export").addEventListener("click", exportWords);
  $("backup-save").addEventListener("click", saveBackup);
  $("backup-load").addEventListener("click", () => $("backup-file").click());
  $("backup-file").addEventListener("change", (e) => {
    const [file] = e.target.files;
    e.target.value = "";
    if (file) loadBackup(file);
  });
  $("remove").addEventListener("click", () => {
    if (confirm(`从生词表删除 ${checked.size} 个词？删除后不能恢复。`)) act({ type: "removeWords", words: [...checked] });
  });
  $("theme").addEventListener("click", () => act({ type: "setSettings", settings: { theme: settings.theme === "day" ? "night" : "day" } }));
  $("search").addEventListener("input", renderRows);
  $("filter").addEventListener("change", renderRows);
  $("rows").addEventListener("focusout", (e) => {
    if (e.target.tagName === "TEXTAREA") setTimeout(render, 150);
  });
  for (const radio of document.querySelectorAll('input[name="standard"]')) {
    radio.addEventListener("change", () => save({ standard: radio.value }));
  }
  $("pauseOnExpand").addEventListener("change", (e) => save({ pauseOnExpand: e.target.checked }));
  window.addEventListener("hashchange", renderView);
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
