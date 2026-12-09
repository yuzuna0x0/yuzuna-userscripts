// ==UserScript==
// @name         YouTube Player Tools
// @namespace    https://github.com/yuzuna0x0
// @version      1.0.0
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
  const speedKey = "yt/videoPlaySpeed";
  const qualityKey = "yt/videoQuality";
  const savedSpeed = Number(GM_getValue(speedKey, 1));
  const savedQuality = GM_getValue(qualityKey, "auto");
  let speed = speeds.includes(savedSpeed) ? savedSpeed : 1;
  let quality = qualities.some(([code]) => code === savedQuality) ? savedQuality : "auto";
  let qualityTimer;
  let activeVideo;
  let toolbar;
  let framePending = false;

  function getVideoId() {
    const id = new URL(location.href).searchParams.get("v");
    return location.pathname === "/watch" && /^[\w-]{11}$/.test(id ?? "") ? id : null;
  }

  function filename() {
    return document.title.replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube$/, "")
      .replace(/[\x00-\x1f<>:"/\\|?*]/g, "_").trim().slice(0, 120) || "YouTube";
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

  function captureFrame() {
    const video = activeVideo;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      throw new Error("영상이 준비된 뒤 다시 시도해 주세요.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("캡처를 시작할 수 없습니다.");
    }
    context.drawImage(video, 0, 0);
    const name = filename() + " - " + Math.floor(video.currentTime) + "s.png";
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (!blob) {
          reject(new Error("PNG 파일을 만들 수 없습니다."));
          return;
        }
        saveBlob(blob, name);
        resolve();
      }, "image/png");
    });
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
    const name = filename() + " [" + videoId + "].jpg";
    for (const variant of ["maxresdefault", "sddefault", "hqdefault", "mqdefault"]) {
      let image;
      try {
        image = await fetchThumbnail("https://i.ytimg.com/vi/" + videoId + "/" + variant + ".jpg");
      } catch {
        continue;
      }
      saveBlob(image, name);
      return;
    }
    throw new Error("다운로드할 썸네일이 없습니다.");
  }

  function applySpeed() {
    if (activeVideo && activeVideo.playbackRate !== speed) {
      activeVideo.playbackRate = speed;
    }
  }

  function applyQuality(reset) {
    const player = unsafeWindow.document.getElementById("movie_player");
    if (!player) {
      return false;
    }
    if (quality === "auto") {
      if (reset && typeof player.setPlaybackQualityRange === "function") {
        player.setPlaybackQualityRange("tiny", "highres");
      }
      return true;
    }
    const available = player.getAvailableQualityLevels?.();
    const start = qualities.findIndex(([code]) => code === quality);
    const target = qualities.slice(start).find(([code]) => available?.includes(code))?.[0];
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
    if (!getVideoId() || (quality === "auto" && !reset)) {
      return;
    }
    let attempts = 0;
    function retry() {
      attempts += 1;
      try {
        if (applyQuality(reset)) {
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

  function makeSelect(label, options, selected, change) {
    const control = document.createElement("select");
    control.title = label;
    control.setAttribute("aria-label", label);
    for (const [value, text] of options) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      control.append(option);
    }
    control.value = selected;
    control.addEventListener("change", () => change(control.value));
    return control;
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
      makeAction("썸네일", "썸네일을 JPG로 저장", downloadThumbnail),
      makeSelect("화질", [["auto", "화질 자동"], ...qualities], quality, value => {
        quality = value;
        GM_setValue(qualityKey, value);
        scheduleQuality(true);
      }),
      makeSelect("배속", speeds.map(value => [value, value + "×"]), speed, value => {
        speed = Number(value);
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
    "#ytpt-controls button,#ytpt-controls select{color:#fff;background:#262626;border:1px solid #666;border-radius:5px;padding:3px 5px;font:inherit}",
    "#ytpt-controls button{cursor:pointer}",
    "#ytpt-controls button:disabled{opacity:.55;cursor:wait}"
  ].join("\n"));
  document.addEventListener("yt-navigate-finish", () => {
    scheduleSync();
    scheduleQuality();
  });
  new MutationObserver(scheduleSync).observe(document.body, { childList: true, subtree: true });
  syncPlayer();
})();
