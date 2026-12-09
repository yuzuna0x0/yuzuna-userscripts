// ==UserScript==
// @name         DCinside Auto Scroll Right
// @namespace    http://tampermonkey.net/
// @version      1.0.1
// @description  디시인사이드 분할 화면에서 우측이 잘릴 때 자동으로 우측으로 스크롤
// @author       yuzuna0x0
// @match        https://gall.dcinside.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=dcinside.com
// @grant        none
// @updateURL    https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/dcinside-auto-scroll-right.user.js
// @downloadURL  https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/dcinside-auto-scroll-right.user.js
// ==/UserScript==

(function() {
    'use strict';

    function scrollRight() {
        // 페이지가 완전히 로드된 후 가로 스크롤을 우측으로 이동 (숫자 150은 px 단위이며, 칸 수에 따라 조절 가능)
        window.scrollTo({
            left: 175,
            behavior: 'auto'
        });
    }

    // 페이지 로드 시 및 컨텐츠 변경 시 실행
    window.addEventListener('load', () => {
        setTimeout(scrollRight, 100); // 0.1초 후 실행하여 렌더링 대기
    });

    // 링크를 통해 글을 새로 읽을 때(SPA 방식 이동) 감지하여 스크롤 적용
    let lastUrl = location.href;
    new MutationObserver(() => {
        if (location.href !== lastUrl) {
            lastUrl = location.href;
            setTimeout(scrollRight, 200);
        }
    }).observe(document, {subtree: true, childList: true});
})();
