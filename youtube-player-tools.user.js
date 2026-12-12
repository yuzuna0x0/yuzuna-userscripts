// ==UserScript==
// @name         YouTube Player Tools
// @namespace    https://github.com/yuzuna0x0
// @version      1.0.3
// @description  동영상 프레임 캡처, 화질 고정, 썸네일 다운로드, 배속 조절
// @author       yuzuna0x0
// @homepageURL  https://github.com/yuzuna0x0/yuzuna-userscripts
// @match        https://www.youtube.com/*
// @noframes
// @run-at       document-idle
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      i.ytimg.com
// @updateURL    https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/youtube-player-tools.user.js
// @downloadURL  https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/youtube-player-tools.user.js
// ==/UserScript==

(() => {
  "use strict";

  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
  const qualities = [
    ["highres", "4320p"], ["hd2880", "2880p"], ["hd2160", "2160p"],
    ["hd1440", "1440p"], ["hd1080", "1080p"], ["hd720", "720p"],
    ["large", "480p"], ["medium", "360p"], ["small", "240p"], ["tiny", "144p"]
  ];
  const qualityModes = [["auto", "화질 자동"], ["max", "최대 화질"]];
  const qualityLabels = new Map([...qualityModes, ...qualities]);
  const speedKey = "yt/videoPlaySpeed";
  const qualityKey = "yt/videoQuality";
  const savedSpeed = Number(GM_getValue(speedKey, 1));
  const savedQuality = GM_getValue(qualityKey, "auto");
  let speed = speeds.includes(savedSpeed) ? savedSpeed : 1;
  let quality = qualityLabels.has(savedQuality) ? savedQuality : "auto";
  let qualityTimer;
  let activeVideo;
  let toolbar;
  let framePending = false;
  let closeOpenMenu;

  function getVideoId() {
    const url = new URL(location.href);
    if (url.pathname === "/watch") {
      const id = url.searchParams.get("v");
      return /^[\w-]{11}$/.test(id ?? "") ? id : null;
    }
    return url.pathname.match(/^\/live\/([\w-]{11})\/?$/)?.[1] ?? null;
  }

  function filenamePart(value, maxLength) {
    return value.replace(/[\x00-\x1f<>:"/\\|?*]/g, "_").trim()
      .slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "").replace(/[. ]+$/, "");
  }

  function uploadDate(value) {
    return typeof value === "string"
      ? value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/)?.slice(1).join("")
      : undefined;
  }

  async function videoMetadata(videoId, needsDate) {
    let playerResponse;
    try {
      playerResponse = unsafeWindow.document.getElementById("movie_player")?.getPlayerResponse?.();
    } catch (error) {
      console.warn("YouTube Player Tools: 플레이어 정보를 읽을 수 없습니다.", error);
    }
    let title;
    let channel;
    let uploaded;
    let published;
    for (const response of [playerResponse, unsafeWindow.ytInitialPlayerResponse]) {
      const details = response?.videoDetails;
      if (details?.videoId !== videoId) {
        continue;
      }
      const microformat = response.microformat?.playerMicroformatRenderer;
      title ||= details.title;
      channel ||= details.author || microformat?.ownerChannelName;
      uploaded ||= uploadDate(microformat?.uploadDate);
      published ||= uploadDate(microformat?.publishDate);
    }
    if (!(title && channel && (!needsDate || uploaded))) {
      try {
        const page = await fetch("/watch?v=" + videoId, { signal: AbortSignal.timeout(5000) });
        if (page.ok) {
          const html = new DOMParser().parseFromString(await page.text(), "text/html");
          const content = selector => html.querySelector(selector)?.getAttribute("content");
          title ||= content('meta[property="og:title"]') || content('meta[itemprop="name"]');
          channel ||= html.querySelector('[itemprop="author"] [itemprop="name"]')?.getAttribute("content");
          uploaded ||= uploadDate(content('meta[itemprop="uploadDate"]'));
          published ||= uploadDate(content('meta[itemprop="datePublished"]'));
        }
      } catch (error) {
        console.warn("YouTube Player Tools: 영상 정보를 가져올 수 없습니다.", error);
      }
    }
    if ((!title || !channel) && getVideoId() === videoId) {
      const watch = document.querySelector('ytd-watch-flexy[video-id="' + videoId + '"]');
      title ||= watch?.querySelector("ytd-watch-metadata h1")?.textContent?.trim()
        || document.title.replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube$/, "");
      channel ||= watch?.querySelector("ytd-watch-metadata ytd-channel-name a")?.textContent?.trim();
    }
    return [
      filenamePart(title || "", 105) || "YouTube",
      filenamePart(channel || "", 65) || "채널미상",
      uploaded || published || "업로드날짜미상"
    ];
  }

  function playbackTime(seconds) {
    const total = Math.floor(seconds);
    return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
      .map(value => String(value).padStart(2, "0")).join("-");
  }

  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function drawableToPng(image, width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("이미지를 만들 수 없습니다.");
    }
    context.drawImage(image, 0, 0);
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (!blob) {
          reject(new Error("PNG 파일을 만들 수 없습니다."));
          return;
        }
        resolve(blob);
      }, "image/png");
    });
  }

  async function captureFrame() {
    const video = activeVideo;
    const videoId = getVideoId();
    if (!videoId || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      throw new Error("영상이 준비된 뒤 다시 시도해 주세요.");
    }
    const time = playbackTime(video.currentTime);
    const [png, [title, channel]] = await Promise.all([
      drawableToPng(video, video.videoWidth, video.videoHeight),
      videoMetadata(videoId, false)
    ]);
    saveBlob(png, [title, channel, time].join("_") + "(" + videoId + ").png");
  }

  function fetchThumbnail(url) {
    return new Promise((resolve, reject) => {
      const fail = () => reject(new Error("썸네일을 가져올 수 없습니다."));
      GM_xmlhttpRequest({
        method: "GET",
        url,
        responseType: "blob",
        timeout: 10000,
        onload: response => {
          if (response.status === 200 && response.response?.size) {
            resolve(response.response);
          } else {
            fail();
          }
        },
        onerror: fail,
        ontimeout: fail
      });
    });
  }

  async function downloadThumbnail() {
    const videoId = getVideoId();
    if (!videoId) {
      throw new Error("동영상 ID를 찾을 수 없습니다.");
    }
    const metadata = await videoMetadata(videoId, true);
    for (const variant of ["maxresdefault", "sddefault", "hqdefault", "mqdefault"]) {
      let png;
      try {
        const image = await fetchThumbnail("https://i.ytimg.com/vi/" + videoId + "/" + variant + ".jpg");
        const bitmap = await createImageBitmap(image);
        try {
          png = await drawableToPng(bitmap, bitmap.width, bitmap.height);
        } finally {
          bitmap.close();
        }
      } catch {
        continue;
      }
      saveBlob(png, metadata.join("_") + "(" + videoId + ").png");
      return;
    }
    throw new Error("다운로드할 썸네일이 없습니다.");
  }

  function applySpeed() {
    if (activeVideo && activeVideo.playbackRate !== speed) {
      activeVideo.playbackRate = speed;
    }
  }

  function getCurrentPlayer(videoId) {
    const player = unsafeWindow.document.getElementById("movie_player");
    const playerVideoId = player?.getVideoData?.()?.video_id;
    return player && (!playerVideoId || playerVideoId === videoId) ? player : null;
  }

  function getPlayerQualities(player) {
    const data = player?.getAvailableQualityData?.();
    const listed = Array.isArray(data)
      ? data.filter(entry => qualities.some(([code]) => code === entry?.quality))
      : [];
    const levels = listed.length
      ? listed.filter(entry => entry.isPlayable !== false).map(entry => entry.quality)
      : player?.getAvailableQualityLevels?.() ?? [];
    return { listed, available: new Set(levels) };
  }

  function getQualityOptions() {
    const videoId = getVideoId();
    try {
      const player = videoId && getCurrentPlayer(videoId);
      if (!player) {
        return qualityModes;
      }
      const { listed, available } = getPlayerQualities(player);
      const fps = new Map();
      function recordFps(target, code, label, value) {
        const rate = Math.round(Number(value) || Number(label?.match?.(/p\s*(\d+)/i)?.[1]) || 0);
        if (rate >= 60 && rate > (target.get(code) ?? 0)) {
          target.set(code, rate);
        }
      }
      for (const entry of listed) {
        if (entry.isPlayable !== false) {
          recordFps(fps, entry.quality, entry.qualityLabel, entry.fps);
        }
      }
      let playerResponse;
      try {
        playerResponse = player.getPlayerResponse?.();
      } catch (error) {
        console.warn("YouTube Player Tools: 프레임 정보를 읽을 수 없습니다.", error);
      }
      const formatFps = new Map();
      for (const response of [playerResponse, unsafeWindow.ytInitialPlayerResponse]) {
        if (response?.videoDetails?.videoId !== videoId) {
          continue;
        }
        const { adaptiveFormats = [], formats = [] } = response.streamingData ?? {};
        for (const format of [...adaptiveFormats, ...formats]) {
          const code = qualities.find(([, label]) => format.qualityLabel?.startsWith(label))?.[0]
            ?? format.quality;
          if (available.has(code)) {
            recordFps(formatFps, code, format.qualityLabel, format.fps);
          }
        }
      }
      return [
        ...qualityModes,
        ...qualities.filter(([code]) => available.has(code))
          .map(([code, label]) => [code, label + (fps.get(code) ?? formatFps.get(code) ?? "")])
      ];
    } catch (error) {
      console.warn("YouTube Player Tools: 화질 목록을 읽을 수 없습니다.", error);
      return qualityModes;
    }
  }

  function applyQuality(videoId, reset) {
    const player = getCurrentPlayer(videoId);
    if (!player) {
      return false;
    }
    if (quality === "auto") {
      if (reset && typeof player.setPlaybackQualityRange === "function") {
        player.setPlaybackQualityRange("tiny", "highres");
      }
      return true;
    }
    const { available } = getPlayerQualities(player);
    const start = quality === "max" ? 0 : qualities.findIndex(([code]) => code === quality);
    const target = qualities.slice(start).find(([code]) => available.has(code))?.[0];
    if (!target) {
      return false;
    }
    const canLock = typeof player.setPlaybackQualityRange === "function";
    const canSelect = typeof player.setPlaybackQuality === "function";
    if (canLock) {
      player.setPlaybackQualityRange(target, target);
    }
    if (canSelect) {
      player.setPlaybackQuality(target);
    }
    return canLock || canSelect;
  }

  function scheduleQuality(reset = false) {
    clearTimeout(qualityTimer);
    const videoId = getVideoId();
    if (!videoId || (quality === "auto" && !reset)) {
      return;
    }
    let attempts = 0;
    function retry() {
      if (getVideoId() !== videoId) {
        return;
      }
      attempts += 1;
      try {
        if (applyQuality(videoId, reset)) {
          return;
        }
      } catch (error) {
        if (attempts === 20) {
          console.warn("YouTube Player Tools: 화질을 적용할 수 없습니다.", error);
        }
      }
      if (attempts < 20) {
        qualityTimer = setTimeout(retry, 500);
      }
    }
    retry();
  }

  function handleVideoReady() {
    applySpeed();
    scheduleQuality();
  }

  function makeMenu(id, label, getOptions, selected, onSelect) {
    const group = document.createElement("div");
    group.className = "ytpt-menu-group";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-controls", id);
    const panel = document.createElement("div");
    panel.id = id;
    panel.className = "ytpt-menu-panel";
    panel.setAttribute("popover", "manual");
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", label);
    let closeTimer;

    function updateLabel(text) {
      trigger.textContent = text + " ▾";
      trigger.setAttribute("aria-label", label + ": " + text);
    }

    function position() {
      const rect = trigger.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 8;
      const above = rect.top - 8;
      const opensBelow = below >= 96 || below >= above;
      panel.style.maxHeight = Math.max(24, Math.min(320, opensBelow ? below : above)) + "px";
      const { width, height } = panel.getBoundingClientRect();
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + "px";
      panel.style.top = (opensBelow ? rect.bottom : Math.max(8, rect.top - height)) + "px";
    }

    function close() {
      clearTimeout(closeTimer);
      if (closeOpenMenu !== close) {
        return;
      }
      closeOpenMenu = undefined;
      panel.hidePopover();
      trigger.setAttribute("aria-expanded", "false");
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
    }

    function open() {
      clearTimeout(closeTimer);
      if (closeOpenMenu === close) {
        return;
      }
      closeOpenMenu?.();
      if (typeof getOptions === "function") {
        renderOptions(getOptions());
      }
      panel.showPopover();
      closeOpenMenu = close;
      trigger.setAttribute("aria-expanded", "true");
      position();
      window.addEventListener("resize", position);
      window.addEventListener("scroll", position, { passive: true });
    }

    function closeAfterLeaving() {
      clearTimeout(closeTimer);
      closeTimer = setTimeout(close, 180);
    }

    function renderOptions(options) {
      panel.replaceChildren();
      const selectedText = options.find(([value]) => value === selected)?.[1];
      updateLabel(selectedText ?? qualityLabels.get(selected) ?? label);
      for (const [value, text] of options) {
        const option = document.createElement("button");
        option.type = "button";
        option.textContent = text;
        option.setAttribute("aria-pressed", String(value === selected));
        option.addEventListener("click", () => {
          panel.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
          option.setAttribute("aria-pressed", "true");
          selected = value;
          updateLabel(text);
          onSelect(value);
          close();
          trigger.focus({ preventScroll: true });
        });
        panel.append(option);
      }
    }
    renderOptions(typeof getOptions === "function" ? getOptions() : getOptions);
    trigger.addEventListener("pointerenter", event => {
      if (event.pointerType !== "touch") {
        open();
      }
    });
    trigger.addEventListener("pointerleave", closeAfterLeaving);
    panel.addEventListener("pointerenter", () => clearTimeout(closeTimer));
    panel.addEventListener("pointerleave", closeAfterLeaving);
    trigger.addEventListener("click", event => {
      open();
      if (event.detail === 0) {
        (panel.querySelector('[aria-pressed="true"]') ?? panel.firstElementChild)?.focus({ preventScroll: true });
      }
    });
    group.addEventListener("focusout", event => {
      if (!group.contains(event.relatedTarget)) {
        close();
      }
    });
    group.addEventListener("keydown", event => {
      if (event.key === "Escape" && closeOpenMenu === close) {
        event.preventDefault();
        close();
        trigger.focus({ preventScroll: true });
      } else if (event.key === "ArrowDown" && event.target === trigger) {
        event.preventDefault();
        open();
        (panel.querySelector('[aria-pressed="true"]') ?? panel.firstElementChild)?.focus({ preventScroll: true });
      }
    });
    group.append(trigger, panel);
    return group;
  }

  function makeAction(label, title, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = title;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await action();
      } catch (error) {
        window.alert(error.message);
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  function createToolbar() {
    const element = document.createElement("div");
    element.id = "ytpt-controls";
    element.setAttribute("role", "group");
    element.setAttribute("aria-label", "YouTube Player Tools");
    for (const type of ["click", "keydown", "keyup"]) {
      element.addEventListener(type, event => event.stopPropagation());
    }
    element.append(
      makeAction("캡처", "현재 프레임을 PNG로 저장", captureFrame),
      makeAction("썸네일", "썸네일을 PNG로 저장", downloadThumbnail),
      makeMenu("ytpt-quality", "화질", getQualityOptions, quality, value => {
        quality = value;
        GM_setValue(qualityKey, value);
        scheduleQuality(true);
      }),
      makeMenu("ytpt-speed", "배속", speeds.map(value => [value, value + "×"]), speed, value => {
        speed = value;
        GM_setValue(speedKey, speed);
        applySpeed();
      })
    );
    return element;
  }

  function syncPlayer() {
    const player = getVideoId() ? document.getElementById("movie_player") : null;
    const controls = player?.querySelector(".ytp-right-controls");
    const video = player?.querySelector("video") ?? null;
    if (video !== activeVideo) {
      activeVideo?.removeEventListener("loadedmetadata", handleVideoReady);
      activeVideo = video;
      activeVideo?.addEventListener("loadedmetadata", handleVideoReady);
      handleVideoReady();
    }
    if (controls && toolbar?.parentNode !== controls) {
      toolbar ??= createToolbar();
      controls.prepend(toolbar);
    } else if (!controls) {
      closeOpenMenu?.();
      toolbar?.remove();
    }
  }

  function scheduleSync() {
    if (framePending) {
      return;
    }
    framePending = true;
    requestAnimationFrame(() => {
      framePending = false;
      syncPlayer();
    });
  }

  GM_addStyle([
    "#ytpt-controls{display:inline-flex;align-items:center;gap:4px;height:100%;margin:0 6px;vertical-align:top}",
    "#ytpt-controls .ytpt-menu-group{display:flex;align-items:center}",
    "#ytpt-controls button{color:#fff;background:transparent;border:0;padding:4px 6px;font:inherit;line-height:1.2;cursor:pointer;text-shadow:0 1px 3px #000,0 0 4px #000}",
    "#ytpt-controls button:hover,#ytpt-controls button[aria-expanded=true]{text-decoration:underline;text-underline-offset:3px}",
    "#ytpt-controls button:disabled{opacity:.55;cursor:wait}",
    ".ytpt-menu-panel{position:fixed;inset:auto;margin:0;min-width:7rem;overflow-y:auto;overscroll-behavior:contain;padding:3px;color:#fff;background:transparent;border:0}",
    ".ytpt-menu-panel button{display:block;width:100%;color:#fff;background:transparent;border:0;border-radius:5px;padding:6px 10px;font:600 13px/1.25 system-ui,sans-serif;text-align:left;cursor:pointer;white-space:nowrap;text-shadow:0 1px 2px #000,0 0 4px #000,0 0 8px #000}",
    ".ytpt-menu-panel button[aria-pressed=true]{font-weight:750;text-decoration:underline;text-underline-offset:3px}",
    ".ytpt-menu-panel button:hover,.ytpt-menu-panel button:focus-visible{background:#1b1b1b66;backdrop-filter:blur(4px)}"
  ].join("\n"));
  document.addEventListener("pointerdown", event => {
    if (!toolbar?.contains(event.target)) {
      closeOpenMenu?.();
    }
  }, true);
  document.addEventListener("yt-navigate-finish", () => {
    closeOpenMenu?.();
    scheduleSync();
    scheduleQuality();
  });
  new MutationObserver(scheduleSync).observe(document.body, { childList: true, subtree: true });
  syncPlayer();
})();
