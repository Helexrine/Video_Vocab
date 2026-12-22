"""由公开词表生成扩展用的精简词典。

用法：
  pip install wordfreq==3.1.1
  python tools/build_dict.py <数据目录> <输出目录>

数据目录里需要（下载地址见 extension/data/NOTICE.md）：
  ecdict.csv  lemma.en.txt
  cefrj-vocabulary-profile-1.5.csv  octanove-vocabulary-profile-c1c2-1.0.csv
  female.txt  male.txt

输出 dict.json：
  words   {词头: [难度, 音标, 释义, CEFR 等级 1-6（负数为估计值）, 考试大纲位掩码, 1 表示不自动提示]}
  forms   {变形: 词头}
  phrases {短语动词: 释义}

难度的含义是“认识多少个词族的人会认识它”：只给独立的词排名，unusable、playground
这类能从已知部分推出意思的词跟着词根走，不单独占名额。
"""
import csv
import json
import re
import sys
from bisect import bisect_right
from collections import defaultdict
from pathlib import Path

from wordfreq import get_frequency_dict

WORD = re.compile(r"^[a-z]+(?:-[a-z]+)*$")
PARTICLES = set(
    "up down in out on off over away back around about along through by into onto "
    "for with to at of after across apart aside forward together against".split()
)
INFLECTION_GLOSS = re.compile(r"的(过去式|过去分词|现在分词|复数|第三人称|比较级|最高级|名词复数)")
NAME_ONLY = re.compile(r"人名|姓氏|男子名|女子名|\(姓\)|（姓）")
# 英文释义形如 "a city in northeastern France"、"English poet (1788-1824)" 的是专名
NAME_DEFINITION = re.compile(
    r"^n\.? .*\b(?:city|town|county|river|port|state|village|island|capital|province|region|republic|country|borough)\b"
    r"[^\n]*\b(?:in|of|on)\b[^\n]*[A-Z]|^n\.? [^\n]*\(\s*(?:born|\d{3,4}\s*-)")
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
        "definition": r["definition"].replace("\\n", "\n"),
        "gloss": clean_gloss(r["translation"]),
        "corpus": min(corpus) if corpus else 0,
        "learn": bool(r["tag"] or r["collins"]),
        "tags": set(r["tag"].split()),
        "attested": bool(corpus or r["tag"] or r["collins"] or r["oxford"] or r["definition"]),
    }


EXAMS = ["zk", "gk", "cet4", "cet6", "ky", "toefl", "ielts", "gre"]
CEFR = ["A1", "A2", "B1", "B2", "C1", "C2"]

# 考试大纲收录的词，难度不超过这个数：背过六级词汇的人会认识 staircase，哪怕它不常见
EXAM_CEILING = {"zk": 1800, "gk": 3500, "cet4": 4800, "cet6": 6500, "ky": 6500}

# (前缀或后缀, 去掉之后再补上的字母)
PREFIXES = ["un", "non", "non-", "re", "re-", "dis", "in", "im", "il", "ir", "mis", "over", "under", "pre", "pre-",
            "self-", "co-", "anti", "anti-", "super", "multi", "inter", "ultra", "semi-", "ex-", "out", "mid", "mid-"]
SUFFIXES = [("ability", ["able", "", "e"]), ("ibility", ["ible"]), ("able", ["", "e"]), ("ible", ["", "e"]),
            ("ally", ["al", ""]), ("ily", ["y"]), ("ly", ["", "le"]), ("iness", ["y"]), ("ness", [""]),
            ("less", [""]), ("ful", [""]), ("fulness", ["ful"]), ("ment", [""]), ("ship", [""]), ("hood", [""]),
            ("ization", ["ize", ""]), ("isation", ["ise", ""]), ("ation", ["e", "", "ate"]), ("ition", ["e", ""]),
            ("tion", ["t", "te"]), ("sion", ["d", "de", "s", "se"]), ("ion", ["", "e"]), ("ity", ["", "e"]),
            ("ier", ["y"]), ("er", ["", "e"]), ("or", ["", "e"]), ("ist", ["", "e", "y"]), ("ism", ["", "e"]),
            ("ize", ["", "y"]), ("ise", ["", "y"]), ("ical", ["y", "ic"]), ("al", ["", "e"]), ("ic", ["", "e", "y"]),
            ("ish", ["", "e"]), ("ous", ["", "e", "y"]), ("ive", ["", "e", "ion"]), ("y", ["", "e"]),
            ("ing", ["", "e"]), ("ed", ["", "e"]), ("en", ["", "e"]), ("ance", ["", "e"]), ("ence", ["", "e"]),
            ("like", [""]), ("wise", [""]), ("ward", [""]), ("wards", [""])]
PLAIN_AFFIXES = {"un", "non", "non-", "re", "re-", "over", "ly", "ally", "ily", "ness", "iness", "able", "ability",
                 "er", "or", "ment", "ing", "ed", "en", "ier"}
# 比较释义时忽略的字：几乎每条释义都有，不说明意思相近
COMMON_CHARS = set("的地得之一不无非未了者人物性使有可能以及或等在是于与其为被把所某种这那个大小多少上下中出入来去做作成")


def cjk(text):
    return {c for c in text if "\u4e00" <= c <= "\u9fff"} - COMMON_CHARS


def score_gloss(row):
    """所有释义行（含专业释义），用于判断两个词意思是否相近。"""
    return cjk(re.sub(r"\[网络\].*", "", row["raw"].replace("\\n", "\n")))


def main(data_dir, out_dir):
    csv.field_size_limit(10**9)
    data = Path(data_dir)
    counts = {w: f for w, f in get_frequency_dict("en", wordlist="large").items() if WORD.match(w)}

    rows, form_to_lemma, inflected, phrase_rows, capitalised = {}, {}, {}, {}, []
    for r in csv.DictReader(open(data / "ecdict.csv", encoding="utf-8")):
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
            elif part[:2] in ("s:", "p:", "d:", "i:", "3:") and WORD.match(part[2:]):
                inflected.setdefault(part[2:], word)
    for form, lemma in inflected.items():
        form_to_lemma.setdefault(form, lemma)
    for r in capitalised:
        row = make_row(r)
        if r["word"].lower() not in rows and row["gloss"] and (row["corpus"] or row["learn"]):
            rows[r["word"].lower()] = row
    for line in open(data / "lemma.en.txt", encoding="utf-8"):
        if line.startswith(";") or "->" not in line:
            continue
        head, forms = line.strip().split(" -> ")
        head = head.split("/")[0]
        for form in forms.split(","):
            if WORD.match(form) and WORD.match(head):
                form_to_lemma.setdefault(form, head)

    levels = {}
    for name in ("cefrj-vocabulary-profile-1.5.csv", "octanove-vocabulary-profile-c1c2-1.0.csv"):
        for r in csv.DictReader(open(data / name, encoding="utf-8")):
            if r["CEFR"] not in CEFR:
                continue
            level = CEFR.index(r["CEFR"]) + 1
            # 同一个词有多个词性时取最低的等级；color/colour 这类写法各算一个
            for word in r["headword"].lower().split("/"):
                if WORD.match(word):
                    levels[word] = min(level, levels.get(word, 9))

    names = {l.strip().lower() for f in ("female.txt", "male.txt") for l in open(data / f, encoding="latin-1")}

    def headword(form):
        lemma = form_to_lemma.get(form)
        if not lemma or lemma == form or lemma not in rows or not rows[lemma]["gloss"]:
            return form
        own = rows.get(form)
        # riveting、interesting 这类有独立词义的变形保留为单独词头
        if own and own["learn"] and own["gloss"] and not INFLECTION_GLOSS.search(own["raw"]):
            return form
        return lemma

    totals = defaultdict(float)
    for form, f in counts.items():
        if form in rows or form in form_to_lemma:
            totals[headword(form)] += f
    heads = {w for w in set(totals) | {w for w, r in rows.items() if r["attested"] and headword(w) == w}
             if w in rows and rows[w]["gloss"]}
    glosses = {}

    def similar(a, b):
        for w in (a, b):
            if w not in glosses:
                glosses[w] = score_gloss(rows[w])
        return bool(glosses[a] & glosses[b])

    def parts_of(word):
        """能推出 word 意思的已知部分：[词根] 或 [前半, 后半]；推不出就返回空。"""
        # 高阶考试或 C1 以上词表单独收录的词（listless），说明学习者不会从词根自然认出来
        # 除非用的是 -ly、-ness、un- 这类不改变意思的词缀
        advanced = levels.get(word, 0) >= 5 or (rows[word]["tags"] and not rows[word]["tags"] & {"zk", "gk", "cet4"})
        candidates = []
        if word.startswith("un") and len(word) > 5:  # 反义词的释义常常换一种说法（unhappiness 苦恼），不比较释义
            positive = headword(word[2:])
            if word[2:] in rows and positive in heads and totals.get(positive, 0) > totals.get(word, 0):
                return [positive]
        for prefix in PREFIXES:
            if advanced and prefix not in PLAIN_AFFIXES:
                continue
            if word.startswith(prefix) and len(word) - len(prefix) >= 3:
                candidates.append(word[len(prefix):])
        for suffix, endings in SUFFIXES:
            if advanced and suffix not in PLAIN_AFFIXES:
                continue
            if word.endswith(suffix) and len(word) - len(suffix) >= 2:
                stem = word[: -len(suffix)]
                candidates += [stem + e for e in endings]
                if len(stem) > 3 and stem[-1] == stem[-2]:
                    candidates.append(stem[:-1])
        candidates = [headword(c) for c in candidates if c in rows and len(c) >= 3]
        good = [c for c in candidates if c in heads and c != word and totals.get(c, 0) > totals.get(word, 0) and similar(c, word)]
        if good:
            return [max(good, key=lambda c: totals[c])]
        if advanced:
            return []
        if "-" in word:
            halves = word.split("-")
            return [headword(h) for h in halves] if all(headword(h) in heads for h in halves) else []
        for i in range(3, len(word) - 2):
            a, b = headword(word[:i]), headword(word[i:])
            if a in heads and b in heads and min(totals.get(a, 0), totals.get(b, 0)) > max(2e-5, totals.get(word, 0)):
                if similar(a, word) or similar(b, word):
                    return [a, b]
        return []

    parts = {w: parts_of(w) for w in heads}

    def quiet(word):
        """不自动提示的词：人名、品牌和没有可靠出处的词条。用户自己挑的不受影响。"""
        row = rows[word]
        if row["tags"] or word in levels:
            return False
        if word in names or len(word) < 3 or not row["attested"] or row["gloss"].startswith("abbr."):
            return True
        return bool(NAME_DEFINITION.search(row["definition"]))

    roots = sorted((w for w in heads if not parts[w] and not quiet(w)), key=lambda w: (-totals.get(w, 0), w))
    difficulty = {w: i + 1 for i, w in enumerate(roots)}
    root_freqs = [-totals.get(w, 0) for w in roots]

    def own_difficulty(word):
        d = difficulty.get(word)
        if d is None:  # 不占名额的词，按词频看它相当于第几名
            d = bisect_right(root_freqs, -totals.get(word, 0)) + 1
        ceilings = [EXAM_CEILING[t] for t in rows[word]["tags"] if t in EXAM_CEILING]
        return min([d, *ceilings])

    final = {}

    def resolve(word, depth=0):
        if word in final:
            return final[word]
        d = own_difficulty(word)
        if parts[word] and depth < 4:
            # 看得懂词根也要多花点力气，比词根略难
            derived = round(max(resolve(p, depth + 1) for p in parts[word]) * 1.3) + 200
            if len(parts[word]) > 1 and "-" not in word:  # 合成词的意思常有引申（headroom），打的折扣小一些
                derived = max(derived, d // 2)
            d = min(d, derived)
        final[word] = d
        return d

    for w in sorted(heads):
        resolve(w)

    # 词表没有收录的词，等级按难度估计：分界取相邻两级已收录词的难度中位数的中点
    medians = []
    for level in range(1, 7):
        known = sorted(final[w] for w in heads if levels.get(w) == level)
        medians.append(known[len(known) // 2])
    bounds = [(a + b) / 2 for a, b in zip(medians, medians[1:])]
    # 词表明确列为 B2 以下的词，难度不超过那一级的上限
    for w in heads:
        if levels.get(w, 9) <= 4:
            final[w] = min(final[w], round(bounds[levels[w] - 1]))
    print("CEFR 各级难度中位数", medians, "估计分界", bounds)

    def level_of(word):
        if word in levels:
            return levels[word]
        known = [levels[p] for p in parts[word] if p in levels]
        if parts[word] and len(known) == len(parts[word]):
            return -min(6, max(known) + (len(known) == 1 and final[word] > bounds[min(4, max(known) - 1)]))
        return -(bisect_right(bounds, final[word]) + 1)

    words = {}
    for w in sorted(heads):
        mask = sum(1 << i for i, t in enumerate(EXAMS) if t in rows[w]["tags"])
        row = [final[w], rows[w]["phonetic"], rows[w]["gloss"], level_of(w), mask]
        words[w] = row + [1] if quiet(w) else row
    # 太冷僻又没有出处的词条只会增大体积
    words = {w: r for w, r in words.items() if totals.get(w, 0) or rows[w]["corpus"] or rows[w]["learn"]}

    forms = {}
    for form in set(form_to_lemma) | set(counts):
        head = headword(form)
        if head != form and head in words:
            forms[form] = head

    phrases = {}
    for phrase, raw in phrase_rows.items():
        tokens = phrase.split(" ")
        if not 2 <= len(tokens) <= 4 or not all(WORD.match(p) for p in tokens):
            continue
        if tokens[-1] not in PARTICLES and tokens[1] not in PARTICLES:
            continue
        if any(final.get(headword(p), 10**9) > 6000 for p in tokens) or raw.startswith("["):
            continue
        gloss = clean_gloss(raw)
        if gloss:
            phrases[phrase] = gloss

    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    target = out / "dict.json"
    target.write_text(json.dumps({"words": words, "forms": dict(sorted(forms.items())), "phrases": dict(sorted(phrases.items()))},
                                 ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"words={len(words)} forms={len(forms)} phrases={len(phrases)} roots={len(roots)} "
          f"size={target.stat().st_size/1e6:.1f}MB")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(*sys.argv[1:])
