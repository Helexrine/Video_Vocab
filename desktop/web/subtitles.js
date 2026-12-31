// 字幕文件和 MKV 内封字幕的解析，以及从几份字幕里挑出英文的那份。纯逻辑，node 测试共用。
(function (root) {
  "use strict";

  const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/;
  const COMMON = new Set("the you i to a and it is of that in what we me this he for my your on have do no be not are was with but they she his her".split(" "));

  const seconds = (h, m, s, f) => Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + Number(`0.${f || 0}`);

  /** 去掉格式标记，把双语字幕分成英文和中文。挑词只用英文，中文留给暂停时对照。 */
  function split(raw) {
    if (/\{[^}]*\\p[1-9]/.test(raw)) return { text: "", zh: "" }; // ASS 里画图形的指令
    const lines = raw
      .replace(/\{[^}]*\}/g, "")
      .replace(/<[^>]*>/g, "")
      .replace(/\\N|\\n/g, "\n").replace(/\\h/g, " ")
      .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const text = lines
      .filter((line) => !CJK.test(line))
      .map((line) => line.replace(/\([^)]*\)/g, " ").replace(/^(-?\s*)[A-Z][A-Z .'#0-9]+:\s*/, "$1").trim()) // (叹气)、JOHN:
      .filter((line) => /\p{L}|\d/u.test(line))
      .join("\n");
    return { text, zh: lines.filter((line) => CJK.test(line)).join(" ") };
  }

  const overlap = (a, b) => Math.min(a.end, b.end) - Math.max(a.start, b.start);
  /** list 里和 item 重叠最久的一项。 */
  function closest(list, item) {
    let best = null;
    for (const x of list) if (overlap(x, item) > (best ? overlap(best, item) : 0.05)) best = x;
    return best;
  }

  /** 排序、清理，合并逐帧重复的特效字幕。 */
  function tidy(cues) {
    const out = [];
    const recent = new Map();
    const chinese = []; // 有的双语 ASS 把中文和英文写成两条
    for (const c of [...cues].sort((a, b) => a.start - b.start)) {
      const { text, zh } = split(c.text);
      if (!(c.end > c.start)) continue;
      if (!text) {
        if (zh) chinese.push({ start: c.start, end: c.end, zh });
        continue;
      }
      const same = recent.get(text);
      if (same && c.start <= same.end + 0.1) {
        same.end = Math.max(same.end, c.end);
        continue;
      }
      const cue = { start: c.start, end: c.end, text, ...(zh && { zh }) };
      recent.set(text, cue);
      out.push(cue);
    }
    attach(out, chinese);
    return out;
  }

  /** 把中文放到对应的英文上：每条中文只给重叠最久的那一项，不会重复。 */
  function attach(targets, chinese) {
    let from = 0;
    for (const c of chinese) {
      while (from < targets.length && targets[from].end < c.start - 30) from++; // 只看附近的
      const near = [];
      for (let i = from; i < targets.length && targets[i].start < c.end; i++) near.push(targets[i]);
      const target = closest(near, c);
      if (target && !(target.zh || "").includes(c.zh)) target.zh = target.zh ? `${target.zh} ${c.zh}` : c.zh;
    }
  }

  const ARROW = /(?:(\d+):)?(\d+):(\d+)[.,](\d+)\s*-->\s*(?:(\d+):)?(\d+):(\d+)[.,](\d+)/;

  function parseSrt(text) { // WebVTT 的结构相同
    const lines = text.split("\n");
    const cues = [];
    let current = null;
    lines.forEach((line, i) => {
      const m = line.match(ARROW);
      if (m) {
        current = { start: seconds(m[1], m[2], m[3], m[4]), end: seconds(m[5], m[6], m[7], m[8]), text: "" };
        cues.push(current);
      } else if (!line.trim()) {
        // 有的字幕句子中间有空行，后面不是新的一条就继续
        if (current && (ARROW.test(lines[i + 1] || "") || ARROW.test(lines[i + 2] || ""))) current = null;
      } else if (current) current.text += `${line}\n`;
    });
    return cues;
  }

  function parseAss(text) {
    let fields = null;
    const cues = [];
    let events = false;
    for (const line of text.split("\n")) {
      if (/^\s*\[/.test(line)) events = /^\s*\[events\]/i.test(line);
      if (!events) continue;
      if (/^Format:/i.test(line)) fields = line.slice(7).split(",").map((f) => f.trim().toLowerCase());
      if (!/^Dialogue:/i.test(line) || !fields) continue;
      const parts = line.slice(9).split(",");
      const get = (name) => (parts[fields.indexOf(name)] || "").trim();
      const time = (value) => {
        const m = value.match(/(\d+):(\d+):(\d+)[.:](\d+)/);
        return m ? seconds(m[1], m[2], m[3], m[4]) : NaN;
      };
      cues.push({ start: time(get("start")), end: time(get("end")), text: parts.slice(fields.indexOf("text")).join(",") });
    }
    return cues;
  }

  function parseFile(name, text) {
    const normal = text.replace(/\r\n?/g, "\n");
    return tidy(/\.(ass|ssa)$/i.test(name) || /^\s*\[Script Info\]/i.test(normal) ? parseAss(normal) : parseSrt(normal));
  }

  /** rows: [[开始毫秒, 结束毫秒, 原文]] */
  function parseTrack(codec, rows) {
    const ass = /ASS|SSA/.test(codec); // 每条前面有 8 个逗号分隔的字段
    return tidy(rows.map(([start, end, text]) => ({
      start: start / 1000, end: end / 1000, text: ass ? text.split(",").slice(8).join(",") : text.replace(/\r/g, ""),
    })));
  }

  /** 是不是英文：看常用虚词的比例。其他拉丁字母语言会低很多。 */
  function isEnglish(cues) {
    let common = 0;
    let total = 0;
    for (const c of cues) {
      for (const w of c.text.toLowerCase().match(/[\p{L}']+/gu) || []) {
        total++;
        if (COMMON.has(w)) common++;
      }
    }
    return total >= 5 && common / total > 0.15;
  }

  const penalty = (label) => (/forced|sign|song|comment|导评|评论/i.test(label) ? 2 : 0) + (/sdh|\bcc\b|hearing/i.test(label) ? 1 : 0);

  /** 英文字幕文件，最合适的在前。 */
  function rankFiles(files) {
    return files.filter((f) => isEnglish(f.cues))
      .sort((a, b) => penalty(a.name) - penalty(b.name) || b.cues.length - a.cues.length);
  }

  /** 值得一试的内封文字轨，标了英文的在前。 */
  function rankTracks(tracks) {
    const language = (t) => (/^en/i.test(t.language) ? 0 : /^(und|chi|zho|zh)/i.test(t.language) ? 1 : 2); // 中文轨常常是双语
    return tracks.filter((t) => t.text && language(t) < 2)
      .sort((a, b) => language(a) - language(b) || penalty(a.name) - penalty(b.name));
  }

  /** 从文件名里取片名：The.Movie.2020.1080p.BluRay -> The Movie 2020 */
  function cleanTitle(name) {
    const spaced = name.replace(/[._]+/g, " ").replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
    const m = spaced.match(/^(.+?\b(?:s\d+ ?e\d+|(?:19|20)\d\d))\b/i) || spaced.match(/^(.+?)\s(?:\d{3,4}p|4k|bluray|web-?dl|webrip|hdtv)\b/i);
    return (m ? m[1].replace(/\((?=\d+$)/, "") : spaced) || name;
  }

  const api = { attach, parseFile, parseTrack, isEnglish, rankFiles, rankTracks, cleanTitle };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.VVSubtitles = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
