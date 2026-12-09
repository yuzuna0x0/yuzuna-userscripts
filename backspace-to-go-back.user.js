// ==UserScript==
// @name         Backspace to Go Back
// @namespace    http://tampermonkey.net/
// @version      1.0.1
// @description  입력창이 아닐 때 Backspace 키로 웹페이지 뒤로가기 실행
// @author       yuzuna0x0
// @match        *://*/*
// @grant        none
// @updateURL    https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/backspace-to-go-back.user.js
// @downloadURL  https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/backspace-to-go-back.user.js
// ==/UserScript==

(function() {
    'use strict';

    window.addEventListener('keydown', function(e) {
        if (e.key === 'Backspace') {
            const active = document.activeElement;
            const isEditable = active && (
                active.tagName === 'INPUT' ||
                active.tagName === 'TEXTAREA' ||
                active.tagName === 'SELECT' ||
                active.isContentEditable
            );

            // 글자를 입력하는 상태가 아닐 때만 뒤로가기 실행
            if (!isEditable) {
                e.preventDefault();
                window.history.back();
            }
        }
    });
})();
