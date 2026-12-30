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
ytd-watch-flexy{display:flex;gap:24px;padding:24px}#primary{flex:1;min-width:0}#secondary{width:380px}
#movie_player{position:relative;aspect-ratio:16/9;background:linear-gradient(160deg,#52606d,#1f2933)}
video{position:absolute;width:100%;height:100%}.bar{position:absolute;bottom:0;left:0;right:0;height:59px;background:#0008}
.rel{height:90px;background:#222;margin-bottom:8px}
[fullscreen]{display:block;padding:0}[fullscreen] :is(#primary,#secondary){display:none}
[fullscreen] #full-bleed-container{height:100vh}[fullscreen] #movie_player{height:100%;aspect-ratio:auto}
[theater]{display:block}[theater] #secondary{width:380px;margin-left:auto}
</style></head><body><ytd-watch-flexy><div id="full-bleed-container"></div><div id="primary"><div id="movie_player" class="html5-video-player ad-showing">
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
// 和真站一样：全屏的是整个网页，播放器移到通栏容器；画面尺寸写死在 style 里，只在 resize 时重算
const flexy=document.querySelector('ytd-watch-flexy'),bleed=document.querySelector('#full-bleed-container'),home=p.parentElement;
const layout=()=>{v.style.width=p.clientWidth+'px';v.style.height=p.clientHeight+'px'};
addEventListener('resize',layout);
document.addEventListener('keydown',e=>{if(e.key==='f')document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()});
document.addEventListener('fullscreenchange',()=>setTimeout(()=>{const on=!!document.fullscreenElement;flexy.toggleAttribute('fullscreen',on);
 if(on)bleed.append(p);else home.prepend(p);layout()},50));
q('advert');setTimeout(()=>p.classList.remove('ad-showing'),1500);
</script></body></html>`;

// 模拟词典页：标签结构照真站，内容是自拟的
const cambridge = (word, zh) => `<html><body><script>window.bad=1</script><div class="pr dictionary"><div class="pr entry-body__el">
<div class="pos-header dpos-h"><div class="di-title"><span class="hw">${word}</span></div><div class="posgram"><span class="pos">adjective</span></div>
<span class="uk"><span class="pron">/<span class="ipa">test.uk</span>/</span></span><span class="us"><span class="pron">/<span class="ipa">test.us</span>/</span></span></div>
<div class="pos-body">${[1, 2, 3, 4, 5, 6].map((n) => `<div class="pr dsense"><h3><span class="guideword">(<span>GUIDE${n}</span>)</span></h3><div class="def-block">
<div class="ddef_h"><span class="def-info"><span class="epp-xref">C1</span></span><div class="def">sense ${n} of <a>${word}</a> , made up :</div></div>
<div class="def-body">${zh ? '<span class="trans">自拟释义</span>' : ""}${[1, 2, 3].map((k) => `<div class="examp"><span class="eg">Example ${k}.</span>${zh ? '<span class="trans">自拟例句</span>' : ""}</div>`).join("")}</div></div></div>`).join("")}</div>
</div></div><div class="pr dictionary"><div class="entry-body__el"><div class="def-block"><div class="def">other dictionary</div></div></div></div></body></html>`;
const collins = (word) => `<html><body><div class="dictionary Cob_Adv_Brit dictentry"><div class="cB cB-def"><h2 class="h2_entry">${word}</h2>
<div class="mini_h2">(<span class="pron">test</span>)</div><div class="content definitions">
<div class="hom"><span class="gramGrp"><span class="pos">adjective</span><a class="Symbollbcefrb">B2</a></span><div class="sense"><div class="def">Made-up meaning of ${word}.</div>
<div class="cit type-example"><span class="quote">Made-up quote.</span></div></div>
<div class="re sense type-drv"><span class="form"><span class="orth">${word}ly</span><span class="gramGrp"><span class="pos">adverb</span></span></span><div class="cit type-example"><span class="quote">Derived quote.</span></div></div></div>
<div class="hom"><div class="sense inline"><span class="xr">See other</span></div></div></div></div></div>
<div class="dictionary Collins_Eng_Dict dictentry"><div class="hom"><div class="sense"><div class="def">second dictionary</div></div></div></div></body></html>`;

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "video-vocab-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: { width: 1360, height: 820 }, acceptDownloads: true,
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  const wav = silentWav(40);
  const requests = [];
  const lookups = [];
  let collinsBlocked = true;
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === "chrome-extension:") return route.continue();
    if (url.hostname === "dictionary.cambridge.org") {
      lookups.push(url.pathname);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: cambridge(url.pathname.split("/").pop(), url.pathname.includes("chinese")) });
    }
    if (url.hostname === "www.collinsdictionary.com") {
      lookups.push(url.pathname);
      return collinsBlocked ? route.fulfill({ status: 403, body: "" })
        : route.fulfill({ contentType: "text/html; charset=utf-8", body: collins(url.pathname.split("/").pop()) });
    }
    // 真站要求 Trusted Types，解析词典网页不能违反
    if (url.pathname === "/watch") return route.fulfill({ contentType: "text/html", body: PAGE, headers: { "content-security-policy": "require-trusted-types-for 'script'" } });
    if (url.pathname === "/silent.wav") return route.fulfill({ contentType: "audio/wav", body: wav, headers: { "accept-ranges": "bytes" } });
    if (url.pathname === "/api/timedtext") {
      requests.push(url);
      return route.fulfill({ contentType: "application/json", body: url.searchParams.get("pot") ? JSON3 : "" });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  const errors = [];
  context.on("weberror", (e) => errors.push(String(e.error())));

  context.setDefaultTimeout(10000);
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

  // 词典展开：暂停视频，默认只读剑桥英汉，收起后继续播放
  const card = (word) => page.locator("#video-vocab-panel .word", { has: page.locator(".name", { hasText: new RegExp(`^${word}$`) }) });
  const paused = () => page.evaluate(() => document.querySelector("video").paused);
  const play = () => page.evaluate(() => { const v = document.querySelector("video"); v.muted = true; return v.play(); });
  const dict = (name) => page.locator("#video-vocab-panel .dict", { has: page.locator(".dict-toggle", { hasText: name }) });
  assert.deepEqual(lookups, []);
  await play();
  await card("ephemeral").locator(".tri-btn").click();
  await dict("剑桥英汉").locator(".section").waitFor();
  assert.equal(await paused(), true);
  assert.deepEqual(lookups, ["/dictionary/english-chinese-simplified/ephemeral"]);
  assert.deepEqual(await page.locator("#video-vocab-panel .dict-toggle").allTextContents(), ["剑桥英汉", "剑桥英英", "柯林斯"]);
  assert.equal(await dict("剑桥英汉").locator("a").getAttribute("href"), "https://dictionary.cambridge.org/dictionary/english-chinese-simplified/ephemeral");
  const first = dict("剑桥英汉").locator("li").first();
  assert.equal(await first.locator(".definition").textContent(), "sense 1 of ephemeral, made up");
  assert.equal(await first.locator(".translation").textContent(), "自拟释义");
  assert.equal(await first.locator(".label").textContent(), "GUIDE1");
  assert.equal(await first.locator(".example").count(), 2);
  assert.ok(!(await dict("剑桥英汉").textContent()).includes("other dictionary"));
  const cardTop = await card("ephemeral").boundingBox();
  const listTop = await page.locator("#video-vocab-panel .list").boundingBox();
  assert.ok(Math.abs(cardTop.y - listTop.y - 10) < 2); // 自动滚到顶部
  await shot(page, "dict-side");
  // 读不了时给出说明和重试，恢复后能读到
  await dict("柯林斯").locator(".dict-toggle").click();
  await dict("柯林斯").locator(".note", { hasText: "拒绝了读取" }).waitFor();
  collinsBlocked = false;
  await dict("柯林斯").getByRole("button", { name: "重试" }).click();
  await dict("柯林斯").locator(".section").waitFor();
  assert.equal(await dict("柯林斯").locator("li").count(), 2);
  assert.match(await dict("柯林斯").textContent(), /B2adjectiveMade-up meaning of ephemeral\..*ephemerallyadverb/);
  // 展开的词不会被时间推进顶掉，滚动位置也不变
  await seek(35);
  const list = page.locator("#video-vocab-panel .list");
  await list.evaluate((el) => { el.scrollTop = 300; });
  await seek(3);
  assert.deepEqual(await words(), ["ephemeral"]);
  await seek(17.5);
  await dict("剑桥英汉").locator(".section").waitFor();
  await list.evaluate((el) => { el.scrollTop = 0; });
  await card("ephemeral").locator(".tri-btn").click();
  assert.equal(await paused(), false);
  assert.equal(await page.locator("#video-vocab-panel .dicts").count(), 0);
  // 再次展开用读过的内容；本来就暂停的，收起后不会自己播放
  await page.evaluate(() => document.querySelector("video").pause());
  await seek(17.5);
  await card("ephemeral").locator(".tri-btn").click();
  await dict("剑桥英汉").locator(".section").waitFor();
  assert.equal(lookups.filter((p) => p.includes("chinese")).length, 1);
  await card("ephemeral").locator(".tri-btn").click();
  assert.equal(await paused(), true);

  // 拖动底边调整高度，存下来
  const height = () => list.evaluate((el) => Math.round(el.getBoundingClientRect().height));
  assert.equal(await height(), 344);
  const grip = await page.locator("#video-vocab-panel .grip").boundingBox();
  await page.mouse.move(grip.x + 100, grip.y + 6);
  await page.mouse.down();
  await page.mouse.move(grip.x + 100, grip.y + 156, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  assert.equal(await height(), 494);
  await page.locator("#video-vocab-panel .grip").focus();
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(400);
  assert.equal(await height(), 425);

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
  await card("procrastinate").hover();
  await card("procrastinate").locator(".tri-btn").click();
  await dict("剑桥英汉").locator(".section").waitFor();
  await page.waitForTimeout(300);
  const box = await list.boundingBox();
  assert.ok(box.y + box.height <= (await caption.boundingBox()).y); // 不和暂停字幕重叠
  await shot(page, "theater-dict");
  await card("procrastinate").locator(".tri-btn").click();
  await page.evaluate(() => document.querySelector("ytd-watch-flexy").removeAttribute("theater"));
  await page.locator('#video-vocab-panel[data-place="side"]').waitFor();

  // 全屏：侧栏单独占一栏，画面收窄而不是被盖住
  const panel = page.locator("#video-vocab-panel");
  const box2 = (selector) => page.locator(selector).boundingBox();
  const screen = page.viewportSize().width;
  const videoWidth = async (width) => {
    await page.waitForFunction((w) => Math.abs(document.querySelector("video").getBoundingClientRect().width - w) < 1, width);
    assert.equal((await box2("#movie_player")).width, width);
  };
  await page.keyboard.press("f");
  await page.locator('#video-vocab-panel[data-place="dock"]').waitFor();
  await videoWidth(screen - 360);
  assert.equal((await box2("#video-vocab-panel")).x, screen - 360);
  assert.equal((await box2("#video-vocab-panel")).height, page.viewportSize().height);
  const card2 = await caption.boundingBox();
  assert.ok(card2.x >= 0 && card2.x + card2.width <= screen - 360); // 字幕卡留在画面里
  assert.ok((await words()).includes("ephemeral")); // 和平时的侧栏一样保留说过的词
  assert.equal(await caption.getByRole("button", { name: /生词提示/ }).count(), 0);
  await shot(page, "fullscreen-dock");
  await card("procrastinate").locator(".tri-btn").click();
  await dict("剑桥英汉").locator(".section").waitFor();
  await shot(page, "fullscreen-dock-dict");
  await card("procrastinate").locator(".tri-btn").click();

  // 拖动左边缘调宽度
  await page.mouse.move(screen - 356, 300);
  await page.mouse.down();
  await page.mouse.move(screen - 456, 300, { steps: 5 });
  await page.mouse.up();
  await videoWidth(screen - 460);

  // 字幕卡的 × 只收起这一次，X 键可以来回切换
  await caption.getByRole("button", { name: "收起字幕卡" }).click();
  await caption.waitFor({ state: "hidden" });
  await page.waitForTimeout(500);
  assert.equal(await caption.isVisible(), false);
  assert.equal(await paused(), true);
  await page.keyboard.press("x");
  await caption.waitFor();
  await page.keyboard.press("x");
  await caption.waitFor({ state: "hidden" });
  await page.evaluate(() => document.querySelector("video").play());
  await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelector("video").pause());
  await caption.waitFor();

  // 收起侧栏：恢复满屏，生词改为叠在画面上，可以关掉，再从字幕卡打开
  await seek(12);
  await panel.getByRole("button", { name: "收起 ›" }).click();
  await page.locator('#video-vocab-panel[data-place="overlay"]').waitFor();
  await videoWidth(screen);
  await card("procrastinate").waitFor();
  await shot(page, "fullscreen-collapsed");
  await panel.getByRole("button", { name: "关闭生词提示" }).click();
  await panel.waitFor({ state: "hidden" });
  await page.evaluate(() => document.querySelector("video").play());
  await page.waitForTimeout(500);
  assert.equal(await panel.isVisible(), false); // 继续播放也不再出现
  await page.evaluate(() => document.querySelector("video").pause());
  await seek(12);
  assert.equal(await panel.isVisible(), false); // 暂停本身不会重新打开
  await caption.getByRole("button", { name: "生词提示：关" }).click();
  await card("procrastinate").waitFor();
  await page.evaluate(() => document.querySelector("video").play());
  await page.waitForTimeout(500);
  assert.equal(await panel.isVisible(), true); // 打开后继续播放也一直提示
  await page.evaluate(() => document.querySelector("video").pause());
  await seek(12);

  // 展开按钮跟着播放器控制条隐藏；展开后宽度还是拖动过的
  const handle = page.locator("#video-vocab-handle .handle");
  await page.evaluate(() => document.querySelector("#movie_player").classList.add("ytp-autohide"));
  assert.equal(await handle.isVisible(), false);
  await page.evaluate(() => document.querySelector("#movie_player").classList.remove("ytp-autohide"));
  await handle.click();
  await videoWidth(screen - 460);
  assert.equal(await page.evaluate(() => window.playerClicks), 0);

  // 退出全屏回到原来的侧栏
  await page.keyboard.press("f");
  await page.locator('#video-vocab-panel[data-place="side"]').waitFor();
  await page.waitForFunction(() => {
    const width = (s) => document.querySelector(s).getBoundingClientRect().width;
    return !document.documentElement.classList.contains("video-vocab-docked") && Math.abs(width("video") - width("#movie_player")) < 1;
  });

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
  // 词典设置：停用、默认展开、拖动排序、键盘排序
  const dictRow = (name) => bookPage.locator("#dicts li", { hasText: name });
  const order = () => bookPage.locator("#dicts b").allTextContents();
  await dictRow("剑桥英汉").getByLabel("启用").uncheck();
  await bookPage.locator("#dicts li.is-off", { hasText: "剑桥英汉" }).waitFor();
  assert.equal(await dictRow("剑桥英汉").getByLabel("默认展开").isDisabled(), true);
  await dictRow("柯林斯").getByLabel("默认展开").check();
  await dictRow("柯林斯").locator(".handle").scrollIntoViewIfNeeded();
  const grab = await dictRow("柯林斯").locator(".handle").boundingBox();
  const target = await dictRow("剑桥英汉").locator(".handle").boundingBox();
  await bookPage.mouse.move(grab.x + 8, grab.y + 8);
  await bookPage.mouse.down();
  await bookPage.mouse.move(target.x + 8, target.y - 4, { steps: 12 });
  await bookPage.mouse.up();
  await bookPage.waitForTimeout(300);
  assert.deepEqual(await order(), ["柯林斯", "剑桥英汉", "剑桥英英"]);
  await dictRow("剑桥英英").locator(".handle").focus();
  await bookPage.keyboard.press("ArrowUp");
  await bookPage.waitForTimeout(300);
  assert.deepEqual(await order(), ["柯林斯", "剑桥英英", "剑桥英汉"]);
  await bookPage.locator("#pauseOnExpand").uncheck();
  await bookPage.waitForTimeout(300);
  await bookPage.locator("#dicts").scrollIntoViewIfNeeded();
  await shot(bookPage, "settings-dicts");
  // 侧栏按新设置显示，展开时不再暂停
  await page.bringToFront(); // 后台标签页的动画帧会被限速，点击会等不到
  await page.evaluate(() => { history.pushState({}, "", "/watch?v=demo1"); document.dispatchEvent(new Event("yt-navigate-finish")); });
  await page.locator("#video-vocab-panel .foot select").first().selectOption("size");
  await page.locator("#video-vocab-panel .message", { hasText: "个生词" }).waitFor();
  await seek(7.5);
  await play();
  await card("ephemeral").locator(".tri-btn").click();
  await dict("柯林斯").locator(".section").waitFor();
  assert.deepEqual(await page.locator("#video-vocab-panel .dict-toggle").allTextContents(), ["柯林斯", "剑桥英英"]);
  assert.equal(await paused(), false);
  await seek(35);
  assert.ok((await words()).includes("ephemeral"));
  await page.evaluate(() => document.querySelector("video").pause());
  await bookPage.locator(".standard", { hasText: "考试词表" }).first().click();
  await bookPage.waitForTimeout(300);
  await bookPage.reload();
  assert.deepEqual(await order().then(async (o) => (o.length ? o : (await bookPage.locator("#dicts li").first().waitFor(), order()))), ["柯林斯", "剑桥英英", "剑桥英汉"]);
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
