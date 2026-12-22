// 端到端测试：把扩展装进真的 Chromium，在模拟的 YouTube 播放页上走一遍完整流程。
// 模拟页复现了真站的关键行为：没有 pot 的字幕请求返回空内容；片头广告有自己的字幕请求。
//   npm i playwright && node test/e2e.js [截图目录]
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const EXTENSION = path.resolve(__dirname, "../extension");
const SHOTS = process.argv[2];

/** 一段静音 WAV，用来提供可以拖动进度的真实媒体元素。 */
function silentWav(seconds) {
  const rate = 8000;
  const data = Buffer.alloc(rate * seconds, 128);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34);
  head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const CUES = [
  [2, 3, "Welcome back to the workshop."],
  [6, 3, "Fashions are ephemeral, but good tools last."],
  [10, 4, "My neighbour Nancy gave up on procrastinating years ago."],
  [15, 4, "She keeps a meticulous record of every serendipity."],
  [20, 3, "That house is really old."],
];
const JSON3 = JSON.stringify({ events: CUES.map(([s, d, t]) => ({ tStartMs: s * 1000, dDurationMs: d * 1000, segs: [{ utf8: t }] })) });

const PAGE = `<!DOCTYPE html><html dark><head><title>Workshop talk - YouTube</title><style>
html{font-size:10px}body{margin:0;background:#0f0f0f;color:#fff;font-family:Arial}
ytd-watch-flexy{display:flex;gap:24px;padding:24px}#primary{flex:1}#secondary{width:380px}
#movie_player{position:relative;aspect-ratio:16/9;background:linear-gradient(160deg,#52606d,#1f2933)}
video{width:100%;height:100%}.bar{position:absolute;bottom:0;left:0;right:0;height:59px;background:#0008}
.rel{height:90px;background:#222;margin-bottom:8px}
[theater]{display:block}[theater] #secondary{width:380px;margin-left:auto}
</style></head><body><ytd-watch-flexy><div id="primary"><div id="movie_player" class="html5-video-player ad-showing">
<video src="/silent.wav"></video><div class="ytp-caption-window-container">native</div><div class="bar"></div></div>
<ytd-watch-metadata><h1>Workshop talk [part 1]</h1></ytd-watch-metadata></div>
<div id="secondary"><div id="secondary-inner"><div class="rel"></div><div class="rel"></div><div class="rel"></div></div></div></ytd-watch-flexy>
<script>
const p=document.querySelector('#movie_player'),v=p.querySelector('video');window.playerClicks=0;window.log=[];
p.addEventListener('click',()=>window.playerClicks++);
let track={};const q=id=>{const x=new XMLHttpRequest();x.open('GET','/api/timedtext?v='+id+'&lang=zh&sig=other&potc=1&pot=TOKEN&fmt=json3&c=WEB');x.send()};
const vid=()=>new URLSearchParams(location.search).get('v');
p.getPlayerResponse=()=>({videoDetails:{videoId:vid()},captions:{playerCaptionsTracklistRenderer:{captionTracks:
 vid()==='noenglish'?[{baseUrl:'/api/timedtext?v=noenglish&lang=de',languageCode:'de'}]:[
 {baseUrl:'/api/timedtext?v='+vid()+'&sig=asr&lang=en&kind=asr',languageCode:'en',kind:'asr'},{baseUrl:'/api/timedtext?v='+vid()+'&sig=manual&lang=en',languageCode:'en'}]}}});
p.isSubtitlesOn=()=>!!track.languageCode;p.loadModule=()=>{};p.getOption=()=>track;
p.setOption=(m,k,t)=>{track=t;window.log.push(t.languageCode||'off');if(t.languageCode)q(vid())};
q('advert');setTimeout(()=>p.classList.remove('ad-showing'),1500);
</script></body></html>`;

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "video-vocab-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: { width: 1360, height: 820 }, acceptDownloads: true,
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  const wav = silentWav(40);
  const requests = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === "chrome-extension:") return route.continue();
    if (url.pathname === "/watch") return route.fulfill({ contentType: "text/html", body: PAGE });
    if (url.pathname === "/silent.wav") return route.fulfill({ contentType: "audio/wav", body: wav, headers: { "accept-ranges": "bytes" } });
    if (url.pathname === "/api/timedtext") {
      requests.push(url);
      return route.fulfill({ contentType: "application/json", body: url.searchParams.get("pot") ? JSON3 : "" });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  const errors = [];
  context.on("weberror", (e) => errors.push(String(e.error())));

  const page = await context.newPage();
  const shot = async (target, name) => SHOTS && target.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const seek = (t) => page.evaluate((time) => new Promise((done) => {
    const v = document.querySelector("video");
    v.addEventListener("seeked", () => setTimeout(done, 350), { once: true });
    v.currentTime = time;
  }), t);
  const words = () => page.locator("#video-vocab-panel .word .name").allTextContents();
  const active = () => page.locator("#video-vocab-panel .word.is-active .name").allTextContents();
  const caption = page.locator("#video-vocab-caption .caption");
  const token = (text) => page.locator("#video-vocab-caption .token", { hasText: text }).last();

  // 广告结束后才取字幕，选人工字幕轨，令牌来自正片的请求
  await page.goto("https://www.youtube.com/watch?v=demo1");
  await page.locator("#video-vocab-panel .message", { hasText: "个生词" }).waitFor({ timeout: 15000 });
  const own = requests.filter((u) => u.searchParams.get("sig") === "manual");
  assert.equal(own.length, 1);
  assert.equal(own[0].searchParams.get("pot"), "TOKEN");
  assert.equal(own[0].searchParams.get("lang"), "en");
  await page.waitForFunction(() => window.log.at(-1) === "off"); // 恢复成原来的关闭状态
  assert.equal(await page.locator("#secondary-inner > :first-child").getAttribute("id"), "video-vocab-panel");
  assert.equal(await page.locator(".ytp-caption-window-container").isVisible(), false);

  // 侧边生词：提前出现，之后变暗
  await seek(7.5);
  assert.deepEqual(await active(), ["ephemeral"]);
  await seek(17.5);
  assert.deepEqual(await words(), ["serendipity", "meticulous", "procrastinate", "ephemeral"]);
  assert.ok(!(await active()).includes("ephemeral"));
  await page.locator("#video-vocab-panel .word", { hasText: "meticulous" }).getByRole("button", { name: "＋" }).click();
  await page.locator("#video-vocab-panel .word", { hasText: "meticulous" }).getByRole("button", { name: "已存" }).waitFor();
  await page.locator("#video-vocab-panel .word", { hasText: "serendipity" }).getByRole("button", { name: "认识" }).click();
  await page.waitForFunction(() => !document.querySelector("#video-vocab-panel").shadowRoot.textContent.includes("serendipity"));

  // 暂停字幕：播放时没有，暂停时出现，点词和拖选短语
  await page.evaluate(() => { const v = document.querySelector("video"); v.muted = true; return v.play(); });
  await page.waitForTimeout(500);
  assert.equal(await caption.isVisible(), false);
  await page.evaluate(() => document.querySelector("video").pause());
  await seek(12);
  await caption.waitFor();
  assert.match(await caption.textContent(), /Nancy gave up on procrastinating/);
  assert.match(await caption.textContent(), /Fashions are ephemeral/);
  await token("neighbour").click();
  await page.locator("#video-vocab-caption .token.is-saved", { hasText: "neighbour" }).waitFor();
  const from = await token("gave").boundingBox();
  const to = await token("up").boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.locator("#video-vocab-caption .detail .name", { hasText: "give up" }).waitFor();
  await token("Nancy").click();
  await page.locator("#video-vocab-caption .detail", { hasText: /nancy/i }).waitFor();
  assert.equal(await page.evaluate(() => window.playerClicks), 0); // 点字幕不会触发播放
  await shot(page, "paused-night");

  // 挑出的常用词以后也会提示
  assert.ok((await words()).includes("neighbour"));

  // 影院模式叠在画面上，只留正在提示的词
  await page.evaluate(() => document.querySelector("ytd-watch-flexy").setAttribute("theater", ""));
  await page.locator('#video-vocab-panel[data-place="overlay"]').waitFor();
  assert.ok(!(await words()).includes("ephemeral"));
  await shot(page, "theater");
  await page.evaluate(() => document.querySelector("ytd-watch-flexy").removeAttribute("theater"));
  await page.locator('#video-vocab-panel[data-place="side"]').waitFor();

  await page.locator("#video-vocab-panel").getByRole("button", { name: "日间" }).click();
  await page.locator('#video-vocab-panel[data-theme="day"]').waitFor();
  await page.waitForTimeout(300);
  await shot(page, "paused-day");

  // 关闭后恢复原生字幕
  await page.locator("#video-vocab-panel").getByRole("button", { name: "开", exact: true }).click();
  await page.waitForFunction(() => !document.documentElement.classList.contains("video-vocab-hide-captions"));
  assert.equal(await caption.isVisible(), false);
  await page.locator("#video-vocab-panel").getByRole("button", { name: "关", exact: true }).click();
  await caption.waitFor();

  // 侧栏里切换标准：四级水平会比 C1 提示更多
  const total = async () => Number((await page.locator("#video-vocab-panel .message").textContent()).match(/\d+/)[0]);
  await seek(0.2);
  const foot = page.locator("#video-vocab-panel .foot");
  await foot.locator("select").first().selectOption("cefr");
  await foot.locator("select").nth(1).selectOption("C1");
  await page.waitForTimeout(300);
  const few = await total();
  await foot.locator("select").nth(1).selectOption("A1");
  await page.waitForTimeout(300);
  assert.ok((await total()) > few);
  await foot.locator("select").first().selectOption("size");

  // 站内跳转到没有英文字幕的视频
  await page.evaluate(() => { history.pushState({}, "", "/watch?v=noenglish"); document.dispatchEvent(new Event("yt-navigate-finish")); });
  await page.locator("#video-vocab-panel .message", { hasText: "没有英文字幕" }).waitFor();

  // 生词表
  const opened = context.waitForEvent("page");
  await page.locator("#video-vocab-panel").getByRole("button", { name: "生词表" }).click();
  const bookPage = await opened;
  await bookPage.setViewportSize({ width: 1200, height: 900 });
  const row = (word) => bookPage.locator("tbody tr").filter({ has: bookPage.locator(".name", { hasText: new RegExp(`^${word}$`) }) });
  await row("give up").waitFor();
  assert.equal(await bookPage.locator("tbody tr").count(), 4);
  await row("nancy").getByRole("textbox").fill("");
  await row("nancy").getByRole("textbox").blur();
  await row("nancy").locator(".badge", { hasText: "缺释义" }).waitFor();
  await row("meticulous").getByRole("textbox").fill("adj. 一丝不苟的");
  await row("meticulous").getByRole("textbox").blur();
  await bookPage.waitForTimeout(400);
  await shot(bookPage, "wordbook-day");

  const downloading = bookPage.waitForEvent("download");
  await bookPage.getByRole("button", { name: "导出 4 个新词" }).click();
  const download = await downloading;
  const file = path.join(SHOTS || profile, "export.json");
  await download.saveAs(file);
  const payload = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(payload.items.map((i) => i.answer_canonical).sort(), ["give up", "meticulous", "neighbour"]);
  assert.equal(payload.items.find((i) => i.answer_canonical === "meticulous").prompt, "一丝不苟的");
  assert.match(payload.cards[0].body_md, /watch\?v=demo1&t=\d+s/);
  await bookPage.locator("#notice", { hasText: "nancy 缺释义" }).waitFor();
  await bookPage.getByRole("button", { name: "导出 1 个新词" }).waitFor();

  await bookPage.locator("#filter").selectOption("known");
  await bookPage.locator(".known-item", { hasText: "serendipity" }).getByRole("button").click();
  await bookPage.locator(".empty").waitFor();
  await bookPage.locator("#filter").selectOption("all");
  await bookPage.locator("#theme").click();
  await bookPage.waitForTimeout(300);
  await shot(bookPage, "wordbook-night");
  await bookPage.locator("nav a", { hasText: "设置" }).click();
  const unknown = bookPage.locator("#preview-unknown");
  const seen = new Set();
  for (const [name, grade] of [["词汇量", null], ["CEFR 等级", "B2"], ["雅思分数", "7.0"], ["考试词表", "六级"]]) {
    await bookPage.locator(".standard", { hasText: name }).first().click();
    if (grade) await bookPage.locator("#grade button", { hasText: new RegExp(`^${grade}$`) }).click();
    await bookPage.waitForTimeout(500);
    seen.add(await unknown.textContent());
    await shot(bookPage, `settings-${seen.size}`);
  }
  assert.equal(seen.size, 4);
  assert.ok(![...seen].some((text) => /iphone|unusable/.test(text)));
  await bookPage.reload();
  await bookPage.locator('#grade button[aria-pressed="true"]', { hasText: "六级" }).waitFor();
  await bookPage.setViewportSize({ width: 420, height: 900 });
  assert.equal(await bookPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot(bookPage, "settings-narrow");
  await bookPage.locator("nav a", { hasText: "生词表" }).click();
  await shot(bookPage, "wordbook-narrow");
  assert.equal(await bookPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  assert.deepEqual(errors, []);
  await context.close();
  fs.rmSync(profile, { recursive: true, force: true });
  console.log("端到端测试通过");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
