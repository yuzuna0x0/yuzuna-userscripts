// ==UserScript==
// @name         YouTube Player Tools
// @namespace    https://github.com/yuzuna0x0
// @version      1.0.5
// @description  동영상 프레임 캡처, 화질 고정, 썸네일 다운로드, 배속 조절, 음소거한 라이브 자동 복귀
// @author       yuzuna0x0
// @homepageURL  https://github.com/yuzuna0x0/yuzuna-userscripts
// @match        https://www.youtube.com/*
// @match        https://*.youtube.com/embed*
// @match        https://*.youtube-nocookie.com/embed*
// @run-at       document-idle
// @grant        GM_addStyle
// @grant        GM_addValueChangeListener
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      i.ytimg.com
// @connect      www.youtube.com
// @updateURL    https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/youtube-player-tools.user.js
// @downloadURL  https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/youtube-player-tools.user.js
// ==/UserScript==

(() => {
  "use strict";

  const isFramed = window.self !== window.top;
  const isEmbed = /^\/embed(?:\/|$)/.test(location.pathname);
  const isYouTubePage = !isFramed && location.hostname === "www.youtube.com";
  if (!isYouTubePage && !isEmbed) {
    return;
  }

  const externalEmbedsKey = "yt/useExternalEmbeds";
  const ancestors = Array.from(location.ancestorOrigins ?? []);
  const holodexOrigin = /^https:\/\/(?:[\w-]+\.)*holodex\.net(?:\/|$)/i;
  const isHolodexEmbed = isEmbed && [...ancestors, document.referrer].some(
    origin => holodexOrigin.test(origin)
  );
  const alwaysEnabled = isYouTubePage || isHolodexEmbed;
  let toolsEnabled = false;
  let externalEmbedsEnabled;
  let menuId;

  function registerEmbedSetting(enabled) {
    const label = "다른 사이트의 유튜브 플레이어: " + (enabled ? "켜짐 → 끄기" : "꺼짐 → 켜기");
    menuId = GM_registerMenuCommand(label, () => {
      GM_setValue(externalEmbedsKey, !enabled);
      updateEmbedSetting(!enabled);
    }, { id: menuId, title: "YouTube와 Holodex에서는 항상 사용합니다." });
  }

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
  let normalSpeedLiveId = null;
  let speedMenu;
  let quality = qualityLabels.has(savedQuality) ? savedQuality : "auto";
  let qualityTimer;
  let activeVideo;
  let seekInput;
  let rewoundLiveId;
  let liveReturn;
  let liveRetry;
  // A suspended player may not refresh its live window for several seconds.
  const liveReturnDelays = [400, 800, 1800, 3000, 4000];
  let toolbar;
  let hideTimer;
  let framePending = false;
  let closeOpenMenu;

  // Embeds can assign a generated ID to the player inside #player.
  function findPlayer(doc) {
    if (!isEmbed) {
      return doc.getElementById("movie_player");
    }
    return doc.querySelector(".html5-video-player")
      ?? doc.getElementById("movie_player")
      ?? doc.getElementById("video-player")
      ?? doc.getElementById("player");
  }

  function playerVideoId(player) {
    try {
      const id = player?.getVideoData?.()?.video_id || player?.getPlayerResponse?.()?.videoDetails?.videoId;
      return /^[\w-]{11}$/.test(id ?? "") ? id : null;
    } catch {
      // The player API can exist before the video data is ready.
      return null;
    }
  }

  function getVideoId() {
    const url = new URL(location.href);
    if (url.pathname === "/watch") {
      const id = url.searchParams.get("v");
      return /^[\w-]{11}$/.test(id ?? "") ? id : null;
    }
    if (isEmbed) {
      const player = findPlayer(unsafeWindow.document);
      const id = playerVideoId(player);
      if (id) {
        return id;
      }
      const pathId = url.pathname.match(/^\/embed\/([\w-]{11})\/?$/)?.[1];
      return pathId && pathId !== "videoseries" && pathId !== "live_stream" ? pathId : null;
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

  async function watchPageHtml(videoId) {
    const path = "/watch?v=" + videoId;
    if (location.hostname === "www.youtube.com") {
      const page = await fetch(path, { signal: AbortSignal.timeout(5000) });
      return page.ok ? page.text() : null;
    }
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "GET",
        url: "https://www.youtube.com" + path,
        anonymous: true,
        timeout: 5000,
        onload: page => resolve(page.status === 200 ? page.responseText : null),
        onerror: () => reject(new Error("영상 정보를 가져올 수 없습니다.")),
        ontimeout: () => reject(new Error("영상 정보 요청 시간이 초과됐습니다."))
      });
    });
  }

  async function videoMetadata(videoId, needsDate) {
    let playerResponse;
    try {
      playerResponse = findPlayer(unsafeWindow.document)?.getPlayerResponse?.();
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
        const page = await watchPageHtml(videoId);
        if (page) {
          const html = new DOMParser().parseFromString(page, "text/html");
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
    if (normalSpeedLiveId && getVideoId() !== normalSpeedLiveId) {
      normalSpeedLiveId = null;
    }
    activeVideo?.removeEventListener("timeupdate", checkLiveSpeed);
    checkLiveSpeed();
    const rate = normalSpeedLiveId ? 1 : speed;
    speedMenu?.setSelected(rate);
    if (activeVideo && activeVideo.playbackRate !== rate) {
      activeVideo.playbackRate = rate;
    }
  }

  function checkLiveSpeed(event) {
    const video = activeVideo;
    if (!video || speed <= 1 || video.seeking || video.ended) {
      return;
    }
    if (normalSpeedLiveId && video.playbackRate === 1) {
      return;
    }
    const id = getVideoId();
    const player = livePlayer(id);
    if (!player) {
      video.removeEventListener("timeupdate", checkLiveSpeed);
      return;
    }
    if (id !== normalSpeedLiveId && !reachedLiveEdge(player)) {
      if (event?.type !== "timeupdate") {
        video.addEventListener("timeupdate", checkLiveSpeed);
      }
      return;
    }
    // Keep this stream at 1x across buffering without overwriting the saved speed.
    normalSpeedLiveId = id;
    rewoundLiveId = null;
    video.removeEventListener("timeupdate", checkLiveSpeed);
    speedMenu?.setSelected(1);
    if (video.playbackRate > 1) {
      video.playbackRate = 1;
    }
  }

  function getCurrentPlayer(videoId) {
    const player = findPlayer(unsafeWindow.document);
    const currentId = playerVideoId(player);
    return player && (!currentId || currentId === videoId) ? player : null;
  }

  function livePlayer(videoId) {
    if (!videoId || !activeVideo?.isConnected || activeVideo.ended) {
      return null;
    }
    const player = getCurrentPlayer(videoId);
    if (!player || player.matches(".ad-showing, .ad-interrupting")) {
      return null;
    }
    // isLiveContent is also true for archived broadcasts.
    try {
      const live = player.getVideoData?.()?.isLive ?? player.getPlayerResponse?.()?.videoDetails?.isLive;
      return live === true ? player : null;
    } catch {
      return null;
    }
  }

  function isMuted(player) {
    return activeVideo.muted || activeVideo.volume === 0 || player.isMuted?.();
  }

  function atLiveHead(player) {
    return player.isAtLiveHead?.()
      ?? player.getProgressState?.()?.isAtLiveHead
      ?? player.querySelector(".ytp-live-badge")?.classList.contains("ytp-live-badge-is-livehead");
  }

  function reachedLiveEdge(player) {
    // Use the player's live timeline. A local buffer can run out far behind live.
    const progress = player.getProgressState?.();
    const gap = progress?.seekableEnd - progress?.current;
    return (progress?.isAtLiveHead ?? atLiveHead(player))
      || (progress?.allowSeeking && progress.seekableEnd > 0 && gap >= 0 && gap <= 1);
  }

  function liveTime(player) {
    // The player clock includes the offset of the moving live window.
    const time = player.getCurrentTime?.();
    return Number.isFinite(time) ? time : activeVideo.currentTime;
  }

  function cancelLiveReturn() {
    liveReturn = undefined;
    clearTimeout(liveRetry);
  }

  // Being behind does not by itself mean the viewer rewound the stream.
  function handlePlayerInput(event) {
    cancelLiveReturn();
    seekInput = null;
    if (!activeVideo || document.hidden) {
      return;
    }
    if (event.type === "keydown") {
      if (!/^(ArrowLeft|ArrowRight|Home|End|[0-9jl]|MediaRewind)$/i.test(event.key)
          || event.target.isContentEditable || event.target.matches?.("input, textarea, select")) {
        return;
      }
    } else if (!event.target.closest?.(".html5-video-player, #player-controls, #player")) {
      return;
    }
    seekInput = {
      id: getVideoId(), time: activeVideo.currentTime,
      until: performance.now() + (event.type === "pointerdown" ? 30000 : 1500)
    };
  }

  function finishPointerSeek() {
    if (seekInput) {
      seekInput.until = performance.now() + 1500;
    }
  }

  function rememberRewind() {
    if (!seekInput || document.hidden || performance.now() > seekInput.until
        || seekInput.id !== getVideoId()) {
      return;
    }
    if (activeVideo.currentTime < seekInput.time - 0.25) {
      rewoundLiveId = seekInput.id;
    }
  }

  function liveGap(player) {
    const progress = player.getProgressState?.();
    const gap = progress?.seekableEnd - progress?.current;
    return progress?.allowSeeking && Number.isFinite(gap) && gap > 0 ? gap : 0;
  }

  function syncLivePosition(player, session) {
    const now = Date.now();
    if (activeVideo.seeking || now - session.lastSeek < 1000) {
      return;
    }
    const gap = liveGap(player);
    const elapsed = (now - session.when) / 1000;
    const lostTime = Math.min(session.awaySeconds, elapsed - (liveTime(player) - session.time));
    if (atLiveHead(player) !== false && gap <= 2 && lostTime <= 2) {
      return;
    }
    // Prefer YouTube's live button. If it did nothing, translate a measured
    // DVR gap or elapsed time into the video's own (possibly offset) timeline.
    const retry = session.lastSeek !== 0;
    session.lastSeek = now;
    if (retry && (gap > 2 || lostTime > 2)) {
      const ranges = activeVideo.seekable;
      const last = ranges.length - 1;
      const target = activeVideo.currentTime + (gap > 2 ? gap - 0.5 : lostTime);
      if (last >= 0 && target >= ranges.start(last) && target <= ranges.end(last)) {
        activeVideo.currentTime = target;
        // Don't add the same hidden interval again while the player is buffering.
        session.awaySeconds = 0;
        return;
      }
    }
    if (typeof player.seekToLiveHead === "function") {
      player.seekToLiveHead();
    } else {
      player.querySelector(".ytp-live-badge")?.click();
    }
  }

  function restoreLive(session, check = 0) {
    if (session !== liveReturn || document.hidden || !toolsEnabled) {
      return;
    }
    const id = getVideoId();
    if (id && id !== session.id) {
      cancelLiveReturn();
      return;
    }
    // Keep the next check even when metadata or the replacement video isn't ready.
    if (check < liveReturnDelays.length) {
      liveRetry = setTimeout(() => restoreLive(session, check + 1), liveReturnDelays[check]);
    } else {
      liveReturn = undefined;
    }
    if (!activeVideo?.isConnected) {
      syncPlayer();
    }
    const player = id && livePlayer(id);
    if (!player) {
      return;
    }
    if (!isMuted(player)) {
      cancelLiveReturn();
      return;
    }
    // Only count checks where the matching live player was actually ready.
    const readyCheck = session.readyChecks++;
    syncLivePosition(player, session);
    if (!activeVideo.paused || readyCheck >= 4) {
      return;
    }
    // Alternate player and media controls if one of them did not resume the stream.
    if (readyCheck % 2 === 1 && typeof player.playVideo === "function") {
      player.playVideo();
    } else {
      activeVideo.play().catch(error => {
        if (error.name !== "AbortError") {
          console.warn("YouTube Player Tools: 라이브 재생을 재개할 수 없습니다.", error);
        }
      });
    }
  }

  function handleVisibilityChange() {
    clearTimeout(liveRetry);
    seekInput = null;
    if (document.hidden) {
      const id = getVideoId();
      if (liveReturn && liveReturn.id === id) {
        return;
      }
      liveReturn = undefined;
      if (!activeVideo || activeVideo.paused) {
        return;
      }
      const player = livePlayer(id);
      if (!player || !isMuted(player) || (rewoundLiveId === id && (!atLiveHead(player) || liveGap(player) > 2))) {
        return;
      }
      rewoundLiveId = null;
      liveReturn = { id, time: liveTime(player), when: Date.now(), lastSeek: 0 };
    } else if (liveReturn) {
      liveReturn.awaySeconds = (Date.now() - liveReturn.when) / 1000;
      liveReturn.readyChecks = 0;
      restoreLive(liveReturn);
    }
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
    if (!toolsEnabled || (quality === "auto" && !reset)) {
      return;
    }
    const videoId = getVideoId();
    if (!videoId) {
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
      // Keep the open menu inside the toolbar's right edge, clear of fullscreen.
      const rightLimit = isEmbed ? toolbar.getBoundingClientRect().right : window.innerWidth - 8;
      panel.style.left = Math.max(8, Math.min(rect.left, rightLimit - width)) + "px";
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
    return {
      group,
      setSelected(value) {
        if (selected !== value) {
          selected = value;
          renderOptions(typeof getOptions === "function" ? getOptions() : getOptions);
        }
      }
    };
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
    if (isEmbed) {
      element.className = "ytpt-embed";
    }
    element.setAttribute("role", "group");
    element.setAttribute("aria-label", "YouTube Player Tools");
    for (const type of ["click", "keydown", "keyup"]) {
      element.addEventListener(type, event => event.stopPropagation());
    }
    const qualityMenu = makeMenu("ytpt-quality", "화질", getQualityOptions, quality, value => {
      quality = value;
      GM_setValue(qualityKey, value);
      scheduleQuality(true);
    });
    const rates = speeds.map(value => [value, value + "×"]);
    speedMenu = makeMenu("ytpt-speed", "배속", rates, normalSpeedLiveId ? 1 : speed, value => {
      normalSpeedLiveId = null;
      speed = value;
      GM_setValue(speedKey, speed);
      applySpeed();
    });
    element.append(
      makeAction("캡처", "현재 프레임을 PNG로 저장", captureFrame),
      makeAction("썸네일", "썸네일을 PNG로 저장", downloadThumbnail),
      qualityMenu.group,
      speedMenu.group
    );
    return element;
  }

  function showEmbedTools() {
    clearTimeout(hideTimer);
    if (!toolbar) {
      return;
    }
    toolbar.classList.remove("ytpt-idle");
    if (activeVideo && !activeVideo.paused) {
      hideTimer = setTimeout(() => toolbar.classList.add("ytpt-idle"), 2500);
    }
  }

  function syncPlayer() {
    const player = toolsEnabled && (isEmbed || getVideoId()) ? findPlayer(document) : null;
    const video = player?.querySelector("video") ?? null;
    // Embedded YouTube overlays can cover #movie_player from a sibling layer.
    const controls = isEmbed && player
      ? document.fullscreenElement ?? document.body
      : player?.querySelector(".ytp-right-controls");
    if (video !== activeVideo) {
      activeVideo?.removeEventListener("seeking", rememberRewind);
      video?.addEventListener("seeking", rememberRewind);
      activeVideo?.removeEventListener("loadedmetadata", handleVideoReady);
      activeVideo?.removeEventListener("timeupdate", checkLiveSpeed);
      for (const event of ["playing", "seeked", "waiting", "ratechange"]) {
        activeVideo?.removeEventListener(event, checkLiveSpeed);
        video?.addEventListener(event, checkLiveSpeed);
      }
      activeVideo = video;
      clearTimeout(qualityTimer);
      if (activeVideo) {
        activeVideo.addEventListener("loadedmetadata", handleVideoReady);
        handleVideoReady();
      }
      if (isEmbed) {
        showEmbedTools();
      }
    }
    if (controls && toolbar?.parentNode !== controls) {
      closeOpenMenu?.();
      toolbar ??= createToolbar();
      if (isEmbed) {
        controls.append(toolbar);
        showEmbedTools();
      } else {
        controls.prepend(toolbar);
      }
    } else if (!controls) {
      closeOpenMenu?.();
      toolbar?.remove();
    }
  }

  function scheduleSync() {
    if (!toolsEnabled || framePending) {
      return;
    }
    framePending = true;
    requestAnimationFrame(() => {
      framePending = false;
      syncPlayer();
    });
  }

  const styles = [
    "#ytpt-controls{display:inline-flex;align-items:center;gap:4px;height:100%;margin:0 6px;vertical-align:top}",
    "#ytpt-controls.ytpt-embed{position:fixed;z-index:10000;right:8px;bottom:clamp(46px,12%,76px);height:auto;max-width:calc(100% - 16px);margin:0;flex-wrap:wrap;justify-content:flex-end;pointer-events:auto;font:600 13px/1.3 system-ui,sans-serif;transition:opacity .15s}",
    // Leave room for the embedded player's 48px fullscreen button and seek bar.
    "@media(min-height:400px){#ytpt-controls.ytpt-embed{right:88px;bottom:100px;max-width:calc(100% - 96px)}}",
    "@media(max-height:220px){#ytpt-controls.ytpt-embed{right:56px;max-width:calc(100% - 64px)}}",
    "#ytpt-controls.ytpt-idle:not(:hover):not(:has(:focus-visible,[aria-expanded=true])){opacity:0;pointer-events:none}",
    "#ytpt-controls .ytpt-menu-group{display:flex;align-items:center}",
    "#ytpt-controls button{color:#fff;background:transparent;border:0;padding:4px 6px;font:inherit;line-height:1.2;cursor:pointer;text-shadow:0 1px 3px #000,0 0 4px #000}",
    "#ytpt-controls button:hover,#ytpt-controls button[aria-expanded=true]{text-decoration:underline;text-underline-offset:3px}",
    "#ytpt-controls button:disabled{opacity:.55;cursor:wait}",
    "@media(max-width:480px){#ytpt-controls.ytpt-embed{gap:1px}#ytpt-controls.ytpt-embed button{padding-inline:3px;font-size:11px}}",
    ".ytpt-menu-panel{position:fixed;inset:auto;margin:0;min-width:7rem;overflow-y:auto;overscroll-behavior:contain;padding:3px;color:#fff;background:transparent;border:0}",
    ".ytpt-menu-panel button{display:block;width:100%;color:#fff;background:transparent;border:0;border-radius:5px;padding:6px 10px;font:600 13px/1.25 system-ui,sans-serif;text-align:left;cursor:pointer;white-space:nowrap;text-shadow:0 1px 2px #000,0 0 4px #000,0 0 8px #000}",
    ".ytpt-menu-panel button[aria-pressed=true]{font-weight:750;text-decoration:underline;text-underline-offset:3px}",
    ".ytpt-menu-panel button:hover,.ytpt-menu-panel button:focus-visible{background:#1b1b1b66;backdrop-filter:blur(4px)}"
  ].join("\n");
  let stylesAdded = false;
  const playerObserver = new MutationObserver(scheduleSync);

  function closeOnOutsideClick(event) {
    handlePlayerInput(event);
    if (!toolbar?.contains(event.target)) {
      closeOpenMenu?.();
    }
  }

  function handleNavigation() {
    const id = getVideoId();
    if (liveReturn && id !== liveReturn.id) {
      cancelLiveReturn();
    }
    if (rewoundLiveId !== id) {
      rewoundLiveId = null;
    }
    closeOpenMenu?.();
    scheduleSync();
    scheduleQuality();
  }

  function listenForEmbedEvents(enable) {
    const method = enable ? "addEventListener" : "removeEventListener";
    document[method]("fullscreenchange", scheduleSync);
    for (const event of ["pointermove", "pointerdown", "play", "pause"]) {
      document[method](event, showEmbedTools, true);
    }
  }

  function updateEmbedSetting(enabled) {
    if (externalEmbedsEnabled === enabled) {
      return;
    }
    externalEmbedsEnabled = enabled;
    registerEmbedSetting(enabled);
    const shouldEnable = alwaysEnabled || enabled;
    if (toolsEnabled === shouldEnable) {
      return;
    }
    toolsEnabled = shouldEnable;
    if (isEmbed) {
      listenForEmbedEvents(toolsEnabled);
    }
    if (toolsEnabled) {
      if (!stylesAdded) {
        GM_addStyle(styles);
        stylesAdded = true;
      }
      document.addEventListener("pointerdown", closeOnOutsideClick, true);
      document.addEventListener("pointerup", finishPointerSeek, true);
      document.addEventListener("pointercancel", finishPointerSeek, true);
      document.addEventListener("keydown", handlePlayerInput, true);
      window.addEventListener("visibilitychange", handleVisibilityChange, true);
      document.addEventListener("yt-navigate-finish", handleNavigation);
      playerObserver.observe(document.body, { childList: true, subtree: true });
    } else {
      playerObserver.disconnect();
      document.removeEventListener("pointerdown", closeOnOutsideClick, true);
      document.removeEventListener("pointerup", finishPointerSeek, true);
      document.removeEventListener("pointercancel", finishPointerSeek, true);
      document.removeEventListener("keydown", handlePlayerInput, true);
      window.removeEventListener("visibilitychange", handleVisibilityChange, true);
      document.removeEventListener("yt-navigate-finish", handleNavigation);
      cancelLiveReturn();
      clearTimeout(qualityTimer);
      clearTimeout(hideTimer);
    }
    syncPlayer();
  }

  GM_addValueChangeListener(externalEmbedsKey, (_key, _old, value) => updateEmbedSetting(value === true));
  updateEmbedSetting(GM_getValue(externalEmbedsKey, false) === true);
})();
