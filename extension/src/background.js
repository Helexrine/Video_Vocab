// 查词典，并统一写入生词数据。所有写入都排队执行，多个标签页同时操作不会互相覆盖。
importScripts("core.js", "dicts.js");

const { lookupWord, lookupPhrase, previewWords, mergeBackup, MAX_CONTEXTS, DEFAULT_SETTINGS } = self.VVCore;

let dictPromise = null;
function loadDict() {
  dictPromise ||= fetch(chrome.runtime.getURL("data/dict.json"))
    .then((r) => r.json())
    .catch((error) => {
      dictPromise = null;
      throw error;
    });
  return dictPromise;
}

let queue = Promise.resolve();
function mutate(change) {
  const run = queue.then(async () => {
    const stored = await chrome.storage.local.get({ book: {}, known: {}, settings: {} });
    const patch = change(stored);
    if (patch) await chrome.storage.local.set(patch);
    return true;
  });
  queue = run.catch(() => {});
  return run;
}

const handlers = {
  async lookup({ words }) {
    const dict = await loadDict();
    const entries = {};
    for (const word of words) {
      const entry = lookupWord(dict, word);
      if (entry) entries[word] = entry;
    }
    return entries;
  },

  async phrase({ text }) {
    return lookupPhrase(await loadDict(), text);
  },

  // 网址由词典 id 和单词拼出，页面不能让扩展去读任意地址
  dictPage({ id, word }) {
    return self.VVDicts.fetchPage(id, String(word));
  },

  async preview({ settings }) {
    return previewWords(await loadDict(), settings);
  },

  addWord({ entry, context }) {
    return mutate(({ book, known }) => {
      const existing = Object.hasOwn(book, entry.word) ? book[entry.word] : null;
      const word = existing || {
        word: entry.word,
        phonetic: entry.phonetic,
        meaning: entry.meaning,
        contexts: [],
        addedAt: Date.now(),
        exportedAt: 0,
      };
      if (!word.contexts.some((c) => c.sentence === context.sentence && c.videoId === context.videoId)) {
        word.contexts = [...word.contexts, context].slice(-MAX_CONTEXTS);
      }
      book[entry.word] = word;
      delete known[entry.word];
      return { book, known };
    });
  },

  removeWords({ words }) {
    return mutate(({ book }) => {
      for (const word of words) delete book[word];
      return { book };
    });
  },

  setMeaning({ word, meaning }) {
    return mutate(({ book }) => {
      if (!Object.hasOwn(book, word)) return null;
      book[word].meaning = meaning;
      return { book };
    });
  },

  markExported({ words }) {
    return mutate(({ book }) => {
      const now = Date.now();
      for (const word of words) if (Object.hasOwn(book, word)) book[word].exportedAt = now;
      return { book };
    });
  },

  // 一个词要么在生词表，要么在“认识”名单，不会同时在两边
  setKnown({ word, known: isKnown }) {
    return mutate(({ book, known }) => {
      if (isKnown) {
        known[word] = Date.now();
        delete book[word];
      } else delete known[word];
      return { book, known };
    });
  },

  setSettings({ settings: changes }) {
    return mutate(({ settings }) => {
      const allowed = Object.fromEntries(Object.entries(changes).filter(([k]) => k in DEFAULT_SETTINGS));
      return { settings: { ...settings, ...allowed } };
    });
  },

  async importBackup({ data }) {
    let counts;
    await mutate((stored) => {
      const { counts: merged, ...patch } = mergeBackup(stored, data);
      counts = merged;
      return patch;
    });
    return counts;
  },

  async openBook({ settings = false } = {}) {
    const url = chrome.runtime.getURL(`pages/wordbook.html${settings ? "#settings" : ""}`);
    await chrome.tabs.create({ url });
    return true;
  },
};

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const handler = Object.hasOwn(handlers, message.type) && handlers[message.type];
  if (sender.id !== chrome.runtime.id || !handler) return false;
  Promise.resolve(handler(message)).then(
    (result) => respond({ ok: true, result }),
    (error) => respond({ ok: false, error: String((error && error.message) || error) })
  );
  return true;
});

chrome.action.onClicked.addListener(() => handlers.openBook());
