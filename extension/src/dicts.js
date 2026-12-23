// 在线词典：每本一个独立模块，负责拼网址和把网页读成统一的结构。
// 只在用户展开时读取。解析结果全是纯文本，不会把词典网页的 HTML 放进 YouTube。
(function (root) {
  "use strict";

  const slug = (word) => encodeURIComponent(word.trim().toLowerCase().replace(/[\s'’/]+/g, "-"));
  const clean = (text) => text.replace(/\s+/g, " ").replace(/\s+([,.;:!?)\]])/g, "$1").replace(/([([])\s+/g, "$1").trim();
  const textOf = (el, selector) => {
    const found = selector ? el.querySelector(selector) : el;
    return found ? clean(found.textContent) : "";
  };

  // ---------- 剑桥：英汉和英英的网页结构相同 ----------

  function cambridgeSense(block) {
    return {
      level: textOf(block, ".def-info .epp-xref"),
      grammar: textOf(block, ".def-info .gram"),
      label: textOf(block.closest(".phrase-block") || block, ".phrase-title")
        || textOf(block.closest(".dsense") || block, ".guideword").replace(/^\(|\)$/g, ""),
      definition: textOf(block, ".def").replace(/:$/, ""),
      translation: textOf(block, ".def-body > .trans"),
      examples: [...block.querySelectorAll(".examp")].map((e) => ({ text: textOf(e, ".eg"), translation: textOf(e, ".trans") })),
    };
  }

  function parseCambridge(doc) {
    // 英英页面依次有英式、美式、商务几本词典，只取第一本，其余看原网页
    const scope = doc.querySelector(".dictionary") || doc;
    const entries = [...scope.querySelectorAll(".entry-body__el")];
    if (entries.length) {
      return entries.map((entry) => ({
        title: textOf(entry, ".di-title"),
        pos: [...new Set([...entry.querySelectorAll(".pos-header .posgram .pos")].map((e) => textOf(e)))].join(", ")
          || textOf(entry, ".pos-header .pos"),
        phonetics: ["uk", "us"].map((region) => ({ region, text: textOf(entry, `.pos-header .${region} .ipa`) })).filter((p) => p.text),
        senses: [...entry.querySelectorAll(".def-block")].map(cambridgeSense),
      }));
    }
    // 惯用语页面没有词条外壳，标题和释义依次排列
    const sections = [];
    for (const el of scope.querySelectorAll(".di-title, .def-block")) {
      if (el.matches(".di-title")) sections.push({ title: textOf(el), pos: "", phonetics: [], senses: [] });
      else if (sections.length) sections[sections.length - 1].senses.push(cambridgeSense(el));
    }
    return sections;
  }

  // ---------- 柯林斯 ----------

  function collinsSenses(hom) {
    const pos = textOf(hom, ".pos");
    return [...hom.querySelectorAll(".sense")].map((sense) => {
      const own = (selector) => [...sense.querySelectorAll(selector)].filter((e) => e.parentElement.closest(".sense") === sense);
      const first = (selector) => (own(selector)[0] ? textOf(own(selector)[0]) : "");
      const derived = sense.matches(".type-drv, .type-phr"); // 派生词和短语，有自己的词形和词性
      return {
        level: derived ? "" : textOf(hom, ".gramGrp .Symbollbcefrb"),
        grammar: derived ? first(".pos") : pos,
        label: derived ? first(".orth") : "",
        definition: first(".def"),
        translation: "",
        examples: own(".type-example").map((e) => ({ text: textOf(e, ".quote") || textOf(e), translation: "" })),
      };
    });
  }

  function parseCollins(doc) {
    // 优先 COBUILD 学习词典，没有时用柯林斯英语词典
    const dictionary = doc.querySelector(".dictionary.Cob_Adv_Brit") || doc.querySelector(".dictionary.Collins_Eng_Dict")
      || doc.querySelector(".dictionary.dictentry");
    if (!dictionary) return [];
    const entries = [...dictionary.querySelectorAll(".cB-def")]; // lead 这类词有几个条目，发音不同
    return (entries.length ? entries : [dictionary]).map((entry) => ({
      title: entries.length > 1 ? textOf(entry, ".h2_entry") : "",
      pos: "",
      phonetics: [{ region: "", text: textOf(entry, ".mini_h2.pron, .mini_h2 .pron") }].filter((p) => p.text),
      senses: [...entry.querySelectorAll(".hom")].flatMap(collinsSenses),
    }));
  }

  // ---------- 词典列表，顺序就是默认顺序 ----------

  const DICTS = {
    "cambridge-zh": {
      name: "剑桥英汉",
      url: (word) => `https://dictionary.cambridge.org/dictionary/english-chinese-simplified/${slug(word)}`,
      missing: /\/dictionary\/english-chinese-simplified\/?$|\/spellcheck\//, // 没有这个词时会跳转到这里
      parse: parseCambridge,
    },
    "cambridge-en": {
      name: "剑桥英英",
      url: (word) => `https://dictionary.cambridge.org/dictionary/english/${slug(word)}`,
      missing: /\/dictionary\/english\/?$|\/spellcheck\//,
      parse: parseCambridge,
    },
    collins: {
      name: "柯林斯",
      url: (word) => `https://www.collinsdictionary.com/dictionary/english/${slug(word)}`,
      missing: /\/spellcheck\//,
      parse: parseCollins,
    },
  };

  /** 用户的词典设置。去掉不再支持的，补上以后新增的（排在最后，默认不展开）。 */
  function dictList(saved) {
    const list = (Array.isArray(saved) ? saved : [])
      .filter((d, i, all) => d && Object.hasOwn(DICTS, d.id) && all.findIndex((x) => x && x.id === d.id) === i)
      .map(({ id, enabled, open }) => ({ id, enabled: Boolean(enabled), open: Boolean(open) }));
    for (const id of Object.keys(DICTS)) if (!list.some((d) => d.id === id)) list.push({ id, enabled: true, open: false });
    return list;
  }

  /** 读取网页，只在 service worker 里用。不带 cookie。 */
  async function fetchPage(id, word) {
    if (!Object.hasOwn(DICTS, id) || !slug(word)) throw new Error("bad request");
    const dict = DICTS[id];
    const address = dict.url(word);
    const response = await fetch(address, { credentials: "omit", signal: AbortSignal.timeout(15000) });
    const final = new URL(response.url || address);
    if (response.status === 404 || dict.missing.test(final.pathname)) return { missing: true };
    if (!response.ok || final.host !== new URL(address).host) return { blocked: true };
    return { html: await response.text() };
  }

  /** 网页 -> [{title, pos, phonetics, senses}]，读不出内容时返回空数组。 */
  function parsePage(id, html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const el of doc.querySelectorAll("script, style, noscript")) el.remove();
    return DICTS[id].parse(doc)
      .map((s) => ({ ...s, senses: s.senses.filter((x) => x.definition || x.translation || x.examples.length) }))
      .filter((s) => s.senses.length);
  }

  const api = { DICTS, dictList, fetchPage, parsePage };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.VVDicts = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
