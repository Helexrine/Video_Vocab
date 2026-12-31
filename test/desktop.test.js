const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../desktop/web/subtitles.js");

test("SRT：双语只留英文，去掉格式、音效和说话人，容忍句中空行", () => {
  const cues = S.parseFile("a.srt", [
    "1", "00:00:01,000 --> 00:00:03,500", "<i>He was reluctant.</i>", "他不愿意。", "",
    "2", "00:01:04,000 --> 00:01:06,000", "(SIGHS)", "- JOHN: It's {\\an8}late.", "", "- Go on.", "",
    "3", "00:01:07,000 --> 00:01:08,000", "[door slams]", "",
    "4", "00:01:09,000 --> 00:01:10,000", "（音乐）",
  ].join("\r\n"));
  assert.deepEqual(cues.map((c) => c.text), ["He was reluctant.", "- It's late.\n- Go on.", "[door slams]"]);
  assert.deepEqual(cues.map((c) => c.zh), ["他不愿意。", undefined, undefined]);
  assert.deepEqual([cues[0].start, cues[0].end, cues[1].start], [1, 3.5, 64]);
});

test("ASS：按 Format 取字段，跳过绘图，合并逐帧重复", () => {
  const cues = S.parseFile("a.ass", `[Script Info]
[V4+ Styles]
Format: Name, Fontname
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\fad(1,1)}Well, hello\\N你好
Dialogue: 0,0:00:03.00,0:00:03.04,Sign,,0,0,0,,Station
Dialogue: 0,0:00:03.04,0:00:03.08,Sign,,0,0,0,,Station
Dialogue: 0,0:00:04.00,0:00:05.00,Draw,,0,0,0,,{\\p1}m 0 0 l 10 10
`);
  assert.deepEqual(cues, [{ start: 1, end: 2, text: "Well, hello", zh: "你好" }, { start: 3, end: 3.08, text: "Station" }]);
});

test("双语 ASS 把中英文写成两条时，中文也能对上；一句跨两条字幕时合在一起", () => {
  const cues = S.parseTrack("S_TEXT/ASS", [
    [1000, 3000, "0,0,CN,,0,0,0,,我想说"], [1000, 3000, "1,0,EN,,0,0,0,,What I want"],
    [3000, 5000, "2,0,EN,,0,0,0,,to say."], [3050, 5000, "3,0,CN,,0,0,0,,的话。"],
  ]);
  assert.deepEqual(cues.map((c) => [c.text, c.zh]), [["What I want", "我想说"], ["to say.", "的话。"]]);
  const sentences = [{ start: 1, end: 5 }, { start: 5, end: 7 }];
  S.attach(sentences, cues);
  assert.deepEqual(sentences.map((s) => s.zh), ["我想说 的话。", undefined]);
});

test("内封 ASS 轨去掉前面的字段，正文里的逗号保留", () => {
  assert.equal(S.parseTrack("S_TEXT/ASS", [[1000, 2000, "0,0,Default,,0,0,0,,Yes, sir.\\N是"]])[0].text, "Yes, sir.");
  assert.equal(S.parseTrack("S_TEXT/UTF8", [[1000, 2000, "Yes, sir."]])[0].text, "Yes, sir.");
});

test("挑字幕：排除其他语言，完整的优先于强制字幕和听障字幕", () => {
  const cues = (text, n) => Array.from({ length: n }, (_, i) => ({ start: i, end: i + 1, text }));
  const files = [
    { name: "m.fr.srt", cues: cues("Je ne sais pas ce que tu veux dire", 9) },
    { name: "m.en.forced.srt", cues: cues("this is what you have", 2) },
    { name: "m.en.sdh.srt", cues: cues("this is what you have", 9) },
    { name: "m.en.srt", cues: cues("this is what you have", 8) },
  ];
  assert.deepEqual(S.rankFiles(files).map((f) => f.name), ["m.en.srt", "m.en.sdh.srt", "m.en.forced.srt"]);
  const track = (number, language, name = "", text = true) => ({ number, language, name, text });
  assert.deepEqual(S.rankTracks([track(1, "chi"), track(2, "fre"), track(3, "eng", "Forced"), track(4, "en-US"), track(5, "eng", "", false)]).map((t) => t.number), [4, 3, 1]);
});

test("片名", () => {
  assert.equal(S.cleanTitle("The.Movie.2020.1080p.BluRay.x264"), "The Movie 2020");
  assert.equal(S.cleanTitle("Show.S01E02.Name.720p"), "Show S01E02");
  assert.equal(S.cleanTitle("[Group] Some Film (1999) [BD]"), "Some Film 1999");
  assert.equal(S.cleanTitle("老友记"), "老友记");
});
