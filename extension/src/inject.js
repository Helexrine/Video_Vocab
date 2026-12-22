// 运行在 YouTube 页面自身的环境里，只负责拿到英文字幕。
//
// 字幕接口需要播放器生成的 pot 令牌，直接请求会得到空内容。所以这里旁听播放器自己的
// 字幕请求，把其中的令牌参数补到英文字幕轨的地址上，再请求一次。
(() => {
  "use strict";

  const REQUEST = "video-vocab:request";
  const RESPONSE = "video-vocab:response";
  // 这些参数描述字幕轨本身，由目标字幕轨决定，不能从别的请求里抄
  const TRACK_PARAMS = new Set(["lang", "kind", "name", "tlang", "variant", "fmt"]);
  const captured = new Map(); // videoId -> URL

  function record(raw) {
    try {
      const url = new URL(String(raw), location.origin);
      if (url.hostname !== "www.youtube.com" || url.pathname !== "/api/timedtext") return;
      const id = url.searchParams.get("v");
      if (id && url.searchParams.get("pot")) captured.set(id, url);
    } catch {
      // 不是合法地址，与字幕无关
    }
  }

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    record(url);
    return open.apply(this, arguments);
  };
  const originalFetch = window.fetch;
  window.fetch = function (input) {
    record(input && typeof input === "object" && "url" in input ? input.url : input);
    return originalFetch.apply(this, arguments);
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const player = () => document.querySelector("#movie_player");

  function tracksFor(videoId) {
    const p = player();
    const response = p && p.getPlayerResponse && p.getPlayerResponse();
    if (!response || !response.videoDetails || response.videoDetails.videoId !== videoId) return null;
    const list = response.captions && response.captions.playerCaptionsTracklistRenderer;
    return (list && list.captionTracks) || [];
  }

  /** 人工字幕优先；都没有再用自动字幕。 */
  function pickEnglish(tracks) {
    const english = tracks.filter((t) => /^en(?:-|$)/i.test(t.languageCode));
    return english.find((t) => t.kind !== "asr") || english[0] || null;
  }

  let current = 0;

  async function load(videoId, request) {
    const stale = () => request !== current;
    let tracks = null;
    for (let i = 0; i < 60 && !(tracks = tracksFor(videoId)); i++) {
      await sleep(250);
      if (stale()) return null;
    }
    if (!tracks) return { error: "player" };
    const track = pickEnglish(tracks);
    if (!track) return { error: "no-english" };

    if (!captured.has(videoId)) await triggerCaptions(videoId, track, stale);
    if (stale()) return null;
    const source = captured.get(videoId);
    if (!source) return { error: "token" };

    const url = new URL(track.baseUrl, location.origin);
    for (const [key, value] of source.searchParams) {
      if (!TRACK_PARAMS.has(key) && !url.searchParams.has(key)) url.searchParams.set(key, value);
    }
    url.searchParams.set("fmt", "json3");
    try {
      const response = await originalFetch.call(window, url);
      const text = await response.text();
      if (!response.ok || !text) {
        captured.delete(videoId); // 令牌失效，重试时重新获取
        return { error: "empty" };
      }
      return { data: JSON.parse(text), auto: track.kind === "asr" };
    } catch {
      return { error: "network" };
    }
  }

  /** 让播放器自己请求一次字幕；如果用户原本没开字幕，拿到后再关掉。 */
  async function triggerCaptions(videoId, track, stale) {
    let turnedOn = false;
    // 广告期间播放器处理的是广告的字幕，要等正片开始
    for (let i = 0; i < 1200 && !captured.has(videoId) && !stale(); i++) {
      const p = player();
      if (p && !p.classList.contains("ad-showing") && p.setOption && i % 12 === 0) {
        const wasOn = p.isSubtitlesOn && p.isSubtitlesOn();
        if (!wasOn || i >= 12) {
          if (!wasOn) turnedOn = true;
          if (p.loadModule) p.loadModule("captions");
          p.setOption("captions", "track", { languageCode: track.languageCode, kind: track.kind || "" });
        }
      }
      await sleep(250);
    }
    const p = player();
    if (turnedOn && p && p.setOption) p.setOption("captions", "track", {});
  }

  document.addEventListener(REQUEST, async (event) => {
    let videoId;
    try {
      videoId = JSON.parse(event.detail).videoId;
    } catch {
      return;
    }
    const request = ++current;
    const result = await load(videoId, request);
    if (result && request === current) {
      document.dispatchEvent(new CustomEvent(RESPONSE, { detail: JSON.stringify({ videoId, ...result }) }));
    }
  });
})();
