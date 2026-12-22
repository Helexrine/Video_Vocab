"""由 ECDICT 与 FrequencyWords 生成扩展用的精简词典。

用法：
  python tools/build_dict.py <ecdict.csv> <lemma.en.txt> <en_50k.txt> <输出目录>

输出 dict.json：
  words   {词头: [排名, 音标, 释义, 是否考试词汇（可省略）]}   排名越大越少见，综合影视字幕和书面语词频
  forms   {变形: 词头}
  phrases {短语动词: 释义}
"""
import csv
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

WORD = re.compile(r"^[a-z]+(?:-[a-z]+)*$")
PARTICLES = set(
    "up down in out on off over away back around about along through by into onto "
    "for with to at of after across apart aside forward together against".split()
)
INFLECTION_GLOSS = re.compile(r"的(过去式|过去分词|现在分词|复数|第三人称|比较级|最高级|名词复数)")
NAME_ONLY = re.compile(r"人名|姓氏|男子名|女子名|\(姓\)|（姓）")
MAX_GLOSS_LINES = 3
MAX_LINE_CHARS = 48


def clean_gloss(raw):
    lines = [l.strip() for l in raw.replace("\\r", "").replace("\\n", "\n").split("\n") if l.strip()]
    plain = [l for l in lines if not l.startswith("[")]
    # 没有通用释义时才退回到 [医]、[计] 这类专业释义，[网络] 释义质量不稳定，不用
    lines = plain or [l for l in lines if not l.startswith("[网络]")]
    lines = [l for l in lines if not NAME_ONLY.search(l)]
    out = []
    for line in lines[:MAX_GLOSS_LINES]:
        line = re.sub(r"^a\. ", "adj. ", line)
        line = re.sub(r"^ad\. ", "adv. ", line)
        line = re.sub(r"\s+", " ", line).replace(", ", "，").replace(",", "，").replace("；", "，").replace(";", "，")
        if len(line) > MAX_LINE_CHARS:
            cut = line[:MAX_LINE_CHARS]
            line = cut[: cut.rfind("，")] if "，" in cut else cut
        out.append(line)
    return "\n".join(out)


def make_row(r):
    corpus = [int(r[k]) for k in ("frq", "bnc") if r[k] and int(r[k]) > 0]
    return {
        "phonetic": r["phonetic"].replace("\u04d9", "\u0259"),  # 源数据混用了西里尔字母
        "raw": r["translation"],
        "gloss": clean_gloss(r["translation"]),
        "corpus": min(corpus) if corpus else 0,
        "learn": bool(r["tag"] or r["collins"]),
        "tag": bool(r["tag"]),
    }


def main(ecdict, lemma_file, freq_file, out_dir):
    csv.field_size_limit(10**9)
    counts = {}
    for line in open(freq_file, encoding="utf-8"):
        word, n = line.split()
        counts[word] = int(n)

    rows, form_to_lemma, phrase_rows, capitalised = {}, {}, {}, []
    for r in csv.DictReader(open(ecdict, encoding="utf-8")):
        word = r["word"]
        if " " in word:
            phrase_rows[word] = r["translation"]
            continue
        if not WORD.match(word):
            # Epiphany 这类只有大写词条的普通词：字幕里以小写出现时也要查得到
            if word[:1].isupper() and WORD.match(word.lower()) and word.lower() in counts:
                capitalised.append(r)
            continue
        rows[word] = make_row(r)
        for part in r["exchange"].split("/"):
            if part.startswith("0:"):
                form_to_lemma[word] = part[2:]
    for r in capitalised:
        row = make_row(r)
        if r["word"].lower() not in rows and row["gloss"] and (row["corpus"] or row["learn"]):
            rows[r["word"].lower()] = row
    for line in open(lemma_file, encoding="utf-8"):
        if line.startswith(";") or "->" not in line:
            continue
        head, forms = line.strip().split(" -> ")
        head = head.split("/")[0]
        for form in forms.split(","):
            if WORD.match(form) and WORD.match(head):
                form_to_lemma.setdefault(form, head)

    def headword(form):
        lemma = form_to_lemma.get(form)
        if not lemma or lemma == form or lemma not in rows or not rows[lemma]["gloss"]:
            return form
        own = rows.get(form)
        # riveting、interesting 这类有独立词义的变形保留为单独词头
        if own and own["learn"] and own["gloss"] and not INFLECTION_GLOSS.search(own["raw"]):
            return form
        return lemma

    totals = defaultdict(int)
    for form, n in counts.items():
        if form in rows or form in form_to_lemma:
            head = headword(form)
            totals[head] += n
            if head == form and form in form_to_lemma:
                # 独立词头也不应比原形少见太多：认识 interest 的人认识 interesting
                totals[head] += counts.get(form_to_lemma[form], 0) // 4
    subtitle = {w: i + 1 for i, w in enumerate(sorted(totals, key=lambda w: (-totals[w], w)))}

    def base_of(word):
        """similarly -> similar，happiness -> happy：会派生的人不需要被提示。"""
        stems = []
        if word.endswith("ly"):
            stems = [word[:-2], word[:-2] + "le", word[:-3] + "y", word[:-4] if word.endswith("ally") else ""]
        elif word.endswith("ness"):
            stems = [word[:-4], word[:-5] + "y"]
        return next((s for s in stems if len(s) > 2 and s in subtitle and s in rows), None)

    def score(word):
        # 影视口语里少见、但书面语常见的词（representation）对学过英语的人不算生词，
        # 所以口语排名和书面语排名取几何平均
        written = rows.get(word, {}).get("corpus", 0)
        return (subtitle[word] * written) ** 0.5 if written else float(subtitle[word])

    scores = {w: score(w) for w in subtitle}
    for w in subtitle:
        base = base_of(w)
        if base:
            scores[w] = min(scores[w], score(base) * 1.5)
    rank = {w: i + 1 for i, w in enumerate(sorted(scores, key=lambda w: (scores[w], w)))}

    extra = [w for w, r in rows.items() if w not in rank and headword(w) == w
             and (r["corpus"] or r["learn"])]
    extra.sort(key=lambda w: (not rows[w]["tag"], rows[w]["corpus"] or 10**9, w))
    base = len(rank)
    rank.update({w: base + i + 1 for i, w in enumerate(extra)})

    words = {w: [n, rows[w]["phonetic"], rows[w]["gloss"]] + ([1] if rows[w]["tag"] else [])
             for w, n in rank.items() if w in rows and rows[w]["gloss"]}
    forms = {}
    for form in set(form_to_lemma) | set(counts):
        head = headword(form)
        if head != form and head in words:
            forms[form] = head

    phrases = {}
    for phrase, raw in phrase_rows.items():
        parts = phrase.split(" ")
        if not 2 <= len(parts) <= 4 or not all(WORD.match(p) for p in parts):
            continue
        if parts[-1] not in PARTICLES and parts[1] not in PARTICLES:
            continue
        if any(rank.get(headword(p), 10**9) > 6000 for p in parts):
            continue
        if raw.startswith("["):
            continue
        gloss = clean_gloss(raw)
        if gloss:
            phrases[phrase] = gloss

    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    payload = {"words": dict(sorted(words.items())), "forms": dict(sorted(forms.items())),
               "phrases": dict(sorted(phrases.items()))}
    target = out / "dict.json"
    target.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"words={len(words)} forms={len(forms)} phrases={len(phrases)} "
          f"subtitle_ranked={base} size={target.stat().st_size/1e6:.1f}MB")


if __name__ == "__main__":
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    main(*sys.argv[1:])
