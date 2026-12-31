// 桌面版侧栏的界面测试：在 Chromium 里打开真的页面，用假的程序端代替 PotPlayer 和文件。
//   node test/desktop.e2e.js [截图目录]
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SHOTS = process.argv[2];
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const SRT = [
  [2, 5, "Welcome back to the workshop."],
  [6, 9, "Fashions are ephemeral, but good tools last."],
  [10, 14, "My neighbour Nancy gave up on procrastinating years ago.\n我的邻居早就不拖延了。"],
  [15, 19, "She keeps a meticulous record of every serendipity."],
].map(([a, b, t], i) => `${i + 1}\n00:00:${String(a).padStart(2, "0")},000 --> 00:00:${String(b).padStart(2, "0")},000\n${t}\n`).join("\n");
const CAMBRIDGE = `<div class="dictionary"><div class="entry-body__el"><div class="di-title">ephemeral</div><div class="pos-header"><span class="posgram"><span class="pos">adjective</span></span></div>
<div class="def-block"><div class="def">lasting for only a short time:</div><div class="def-body"><span class="trans">短暂的</span></div></div></div></div>`;

(async () => {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" }).end(fs.readFileSync(file));
  }).listen(0);
  const origin = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 420, height: 860 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.addInitScript(() => {
      const listeners = [];
      window.sent = [];
      window.host = (data) => listeners.forEach((f) => f({ data: structuredClone(data) }));
      window.chrome = { webview: { addEventListener: (_, f) => listeners.push(f), postMessage: (m) => window.sent.push(m), postMessageWithAdditionalObjects: (m, files) => window.sent.push({ ...m, count: files.length }) } };
    });
    await page.goto(`${origin}/desktop/web/sidebar.html`);
    const host = (m) => page.evaluate((x) => window.host(x), m);
    const sent = (type) => page.evaluate((t) => window.sent.filter((m) => m.type === t), type);
    const at = (position, status = 2) => host({ type: "state", connected: true, position: position * 1000, status, total: 60000, fullscreen: false });
    const names = () => page.locator("#words .name").allTextContents();
    const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

    assert.equal((await sent("ready")).length, 1);
    await host({ type: "store", data: null });
    await page.getByText("打开 PotPlayer 播放影片").waitFor();

    // 载入影片：外挂字幕优先于内封
    await at(0);
    await host({ type: "movie", path: "D:\\Movie.2020.1080p.mkv", title: "Movie.2020.1080p" });
    await host({ type: "subtitles", files: [{ name: "Movie.en.srt", path: "D:\\Movie.en.srt", text: SRT }], tracks: [{ number: 3, codec: "S_TEXT/UTF8", language: "eng", name: "", text: true }] });
    await page.getByText("个生词，说到时会出现在这里").waitFor();
    assert.equal(await page.locator("#title").textContent(), "Movie 2020");
    await at(18);
    assert.deepEqual((await names()).slice(0, 2), ["serendipity", "meticulous"]);
    assert.ok((await names()).includes("ephemeral"));
    await shot("playing");

    // 暂停：字幕、点词、短语、跳转
    await at(11, 1);
    assert.equal(await page.locator(".is-current p").textContent(), "My neighbour Nancy gave up on procrastinating years ago.");
    assert.equal(await page.locator(".is-current .zh").textContent(), "我的邻居早就不拖延了。");
    await page.locator(".is-current .token", { hasText: "neighbour" }).click();
    await page.locator("#detail .name", { hasText: "neighbour" }).waitFor();
    const a = await page.locator(".is-current .token", { hasText: "gave" }).boundingBox();
    const b = await page.locator(".is-current .token", { hasText: /^up$/ }).boundingBox();
    await page.mouse.move(a.x + 5, a.y + 5);
    await page.mouse.down();
    await page.mouse.move(b.x + 5, b.y + 5, { steps: 4 });
    await page.mouse.up();
    await page.locator("#detail .name", { hasText: "give up" }).waitFor();
    await shot("paused");
    const stored = JSON.parse((await sent("save")).at(-1).data);
    assert.deepEqual(Object.keys(stored.book).sort(), ["give up", "neighbour"]);
    assert.deepEqual(stored.book.neighbour.contexts[0].title, "Movie 2020");
    const overlay = (await sent("overlay")).at(-1);
    assert.ok(overlay.caption.some((l) => l.text.startsWith("My neighbour")));
    await page.locator(".line", { hasText: "Fashions" }).locator(".at").click();
    assert.equal((await sent("seek")).at(-1).ms, 5800);

    // 展开词典：先暂停，读完收起后继续
    await at(7);
    assert.ok(await page.locator("#transcript").isHidden());
    await page.locator(".word", { hasText: "ephemeral" }).locator(".main").click();
    assert.equal((await sent("pause")).length, 1);
    await at(7, 1);
    assert.ok(await page.locator("#transcript").isHidden());
    const [request] = await sent("fetch");
    await host({ type: "fetched", id: request.id, url: request.url, status: 200, text: CAMBRIDGE });
    await page.getByText("lasting for only a short time").waitFor();
    await shot("dictionary");
    const plays = (await sent("play")).length;
    await page.locator(".word.is-open .main").click();
    assert.equal((await sent("play")).length, plays + 1);

    // 认识、快捷键、叠加提示开关
    await at(7);
    await page.locator(".word", { hasText: "ephemeral" }).getByText("认识").click();
    await page.waitForFunction(() => ![...document.querySelectorAll("#words .name")].some((n) => n.textContent === "ephemeral"));
    await page.keyboard.press("Space");
    assert.equal((await sent("pause")).length, 2);
    await at(16);
    assert.ok((await sent("overlay")).at(-1).words.length > 0);
    await host({ type: "toggleHints" });
    await page.waitForFunction(() => window.sent.filter((m) => m.type === "overlay").at(-1).words.length === 0);

    // 内封字幕：第一份不是英文就换下一份
    await host({ type: "movie", path: "D:\\b.mkv", title: "b" });
    const track = (number, language) => ({ number, codec: "S_TEXT/UTF8", language, name: "", text: true });
    await host({ type: "subtitles", files: [], tracks: [track(3, "eng"), track(4, "chi")] });
    await host({ type: "progress", number: 3, percent: 40 });
    await page.getByText("40%").waitFor();
    await host({ type: "track", number: 3, cues: [[1000, 2000, "Je ne sais pas ce que tu veux dire"]] });
    assert.deepEqual((await sent("track")).map((m) => m.number), [3, 4]);
    await host({ type: "track", number: 4, cues: [[15000, 19000, "She keeps a meticulous record of it.\n她记得很仔细。"]] });
    await page.locator("#words .name", { hasText: "meticulous" }).waitFor();
    await host({ type: "movie", path: "D:\\c.mkv", title: "c" });
    await host({ type: "subtitles", files: [], tracks: [{ ...track(3, "eng"), codec: "S_HDMV/PGS", text: false }] });
    await page.getByText("图片字幕").waitFor();

    // 拖入字幕，下次打开同一部影片时还用它；文件不在了就重新自动找
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(["x"], "x.srt"));
      dispatchEvent(new DragEvent("drop", { dataTransfer: data }));
    });
    assert.equal((await sent("dropped"))[0].count, 1);
    await host({ type: "chosen", name: "x.srt", path: "D:\\x.srt", text: SRT });
    await at(16);
    await page.locator("#words .name", { hasText: "meticulous" }).waitFor();
    for (const answer of [{ name: "x.srt", path: "D:\\x.srt", text: SRT }, { error: "文件不在了" }]) {
      await host({ type: "movie", path: "D:\\c.mkv", title: "c" });
      await host({ type: "subtitles", files: [], tracks: [] });
      assert.equal((await sent("loadSubtitle")).at(-1).path, "D:\\x.srt");
      await host({ type: "chosen", ...answer });
      if (answer.error) await page.getByText("没有找到英文字幕").waitFor();
      else await page.locator("#words .name", { hasText: "meticulous" }).waitFor();
    }

    // 生词表窗口：和侧栏共用数据，能导入扩展的备份
    const book = await context.newPage();
    book.on("pageerror", (e) => errors.push(String(e)));
    await book.setViewportSize({ width: 1100, height: 800 });
    await book.addInitScript({ path: path.join(ROOT, "desktop/web/shim.js") });
    await book.goto(`${origin}/extension/pages/wordbook.html#settings`);
    await book.locator("#preview-unknown span").first().waitFor();
    if (SHOTS) await book.screenshot({ path: path.join(SHOTS, "settings.png") });
    const word = { word: "reluctant", phonetic: "", meaning: "adj. 不情愿的", contexts: [], addedAt: 1, exportedAt: 0 };
    await book.locator("#backup-file").setInputFiles({
      name: "b.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ type: "video-vocab-backup", version: 1, book: { reluctant: word }, known: { workshop: 5 }, settings: {} })),
    });
    await book.getByText("已导入 1 个生词、1 个“认识”的词").waitFor();
    await book.locator('nav a[href="#words"]').click();
    await book.locator("tbody tr", { hasText: "reluctant" }).waitFor();
    await book.getByText("Movie 2020 00:10").first().waitFor();
    if (SHOTS) await book.screenshot({ path: path.join(SHOTS, "wordbook.png") });
    const [download] = await Promise.all([book.waitForEvent("download"), book.locator("#export").click()]);
    assert.equal(JSON.parse(fs.readFileSync(await download.path(), "utf8")).items.length, 3);

    // 外观
    await page.locator("#style").selectOption("night");
    await page.waitForFunction(() => document.documentElement.dataset.style === "blue");
    await book.waitForFunction(() => document.documentElement.dataset.style === "blue");
    await at(16);
    await host({ type: "movie", path: "D:\\Movie.mkv", title: "Movie" });
    await host({ type: "subtitles", files: [{ name: "Movie.en.srt", text: SRT }], tracks: [] });
    await page.locator("#words .name").first().waitFor();
    await shot("blue");
    assert.deepEqual(errors, []);
    assert.deepEqual(await sent("log"), []);
    console.log("桌面版界面测试通过");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
