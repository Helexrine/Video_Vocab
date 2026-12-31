// 让扩展的代码原样跑在桌面版里：用 PotPlayer 侧栏程序代替扩展的 chrome 接口。
// 侧栏页持有数据并负责写入；生词表窗口通过 BroadcastChannel 向它要数据。
(() => {
  "use strict";

  const main = location.pathname.endsWith("/sidebar.html");
  const channel = new BroadcastChannel("video-vocab");
  const changed = new Set();
  const event = (set) => ({ addListener: (f) => set.add(f), removeListener: (f) => set.delete(f) });
  const emit = (changes) => { for (const f of [...changed]) f(changes, "local"); };
  const pick = (all, defaults) => structuredClone(Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, all[k] ?? v])));
  const api = {
    runtime: { id: "video-vocab-desktop", getURL: (path) => `/extension/${path}` },
    storage: { local: {}, onChanged: event(changed) },
  };

  if (main) {
    const webview = window.chrome.webview;
    const handlers = new Map();
    const messages = new Set();
    const host = globalThis.VVHost = {
      post: (message) => webview.postMessage(message),
      postFiles: (message, files) => webview.postMessageWithAdditionalObjects(message, files),
      on: (type, f) => handlers.set(type, f),
    };
    webview.addEventListener("message", (e) => handlers.get(e.data.type)?.(e.data));

    // ---------- 存储 ----------
    let data;
    const loaded = new Promise((resolve) => {
      host.on("store", (m) => { data = m.data ? JSON.parse(m.data) : {}; resolve(); });
    });
    api.storage.local.get = async (defaults) => { await loaded; return pick(data, defaults); };
    api.storage.local.set = async (patch) => {
      await loaded;
      Object.assign(data, structuredClone(patch));
      host.post({ type: "save", data: JSON.stringify(data) });
      const changes = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, { newValue: structuredClone(v) }]));
      emit(changes);
      channel.postMessage({ changes });
    };

    // ---------- 消息 ----------
    api.runtime.onMessage = event(messages);
    api.runtime.sendMessage = (message) => new Promise((resolve) => {
      for (const f of messages) if (f(message, { id: api.runtime.id }, resolve)) return;
      resolve({ ok: false, error: "没有处理程序" });
    });
    channel.onmessage = async ({ data: m }) => {
      if (!m.ask) return;
      const answer = m.message ? await api.runtime.sendMessage(m.message) : await api.storage.local.get(m.get);
      channel.postMessage({ reply: m.ask, answer });
    };
    api.action = { onClicked: event(new Set()) };
    api.tabs = { create: async ({ url }) => host.post({ type: "book", settings: url.endsWith("#settings") }) };
    globalThis.importScripts = () => {}; // sidebar.html 已经按顺序载入

    // ---------- 词典网页由程序代读，网页自己读会被跨域限制挡住 ----------
    const waiting = new Map();
    let last = 0;
    host.on("fetched", (m) => { waiting.get(m.id)?.(m); waiting.delete(m.id); });
    const original = window.fetch.bind(window);
    window.fetch = async (address, options) => {
      if (!/^https:\/\/(dictionary\.cambridge\.org|www\.collinsdictionary\.com)\//.test(String(address))) return original(address, options);
      const id = ++last;
      const m = await new Promise((resolve) => {
        waiting.set(id, resolve);
        host.post({ type: "fetch", id, url: String(address), agent: navigator.userAgent });
      });
      if (m.error) throw new Error(m.error);
      return { url: m.url, status: m.status, ok: m.status >= 200 && m.status < 300, text: async () => m.text };
    };
  } else {
    const waiting = new Map();
    const ask = (request) => new Promise((resolve) => {
      const id = crypto.randomUUID();
      waiting.set(id, resolve);
      channel.postMessage({ ...request, ask: id });
    });
    channel.onmessage = ({ data: m }) => {
      if (m.changes) emit(m.changes);
      else if (m.reply && waiting.has(m.reply)) { waiting.get(m.reply)(m.answer); waiting.delete(m.reply); }
    };
    api.runtime.sendMessage = (message) => ask({ message });
    api.storage.local.get = (get) => ask({ get });
  }

  window.chrome = Object.assign(window.chrome || {}, api);

  // ---------- 外观：简约（默认）或扩展原来的深蓝 ----------
  const applyStyle = (ui) => {
    const page = document.documentElement;
    page.dataset.style = ui.style || "plain";
    // 简约风格的强调色可以自己选，默认色在 plain.css
    if (page.dataset.style === "plain" && ui.accent) page.style.setProperty("--color-accent", ui.accent);
    else page.style.removeProperty("--color-accent");
  };
  addEventListener("DOMContentLoaded", async () => {
    if (!main) document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/desktop/web/plain.css" }));
    api.storage.onChanged.addListener((c) => c.ui && applyStyle(c.ui.newValue));
    applyStyle((await api.storage.local.get({ ui: {} })).ui);
  });
})();
