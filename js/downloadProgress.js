(function () {
    'use strict';
    let root = null;
    let label = null;
    let timer = 0;
    let poll = 0;
    let handoff = 0;

    function ensure() {
        if (root) return;
        const style = document.createElement('style');
        style.textContent = '#ielts-download-bar{position:fixed;z-index:100080;left:50%;bottom:22px;transform:translateX(-50%);width:min(440px,calc(100vw - 28px));padding:12px 16px 14px;border:1px solid rgba(255,255,255,.78);border-radius:18px;color:#1c2430;background:rgba(255,255,255,.62);box-shadow:0 18px 44px rgba(15,23,42,.16), inset 0 1px 0 rgba(255,255,255,.9);backdrop-filter:blur(24px) saturate(170%);-webkit-backdrop-filter:blur(24px) saturate(170%);pointer-events:none}#ielts-download-bar[hidden]{display:none}#ielts-download-bar p{margin:0 0 8px;font:600 14px/1.4 system-ui,-apple-system,sans-serif}#ielts-download-bar .track{height:7px;overflow:hidden;border-radius:999px;background:rgba(255,255,255,.45);box-shadow:inset 0 0 0 1px rgba(255,255,255,.7)}#ielts-download-bar .fill{height:100%;width:34%;border-radius:inherit;background:linear-gradient(90deg,rgba(36,55,74,.15),rgba(36,55,74,.88),rgba(36,55,74,.15));animation:ielts-download-slide 1.15s ease-in-out infinite}#ielts-download-bar.is-done .fill{width:100%;animation:none;background:rgba(36,55,74,.88)}#ielts-download-bar.is-error .fill{width:100%;animation:none;background:rgba(166,62,54,.88)}@keyframes ielts-download-slide{0%{transform:translateX(-120%)}100%{transform:translateX(220%)}}';
        document.head.append(style);
        root = document.createElement('div');
        root.id = 'ielts-download-bar';
        root.hidden = true;
        root.setAttribute('role', 'status');
        root.setAttribute('aria-live', 'polite');
        label = document.createElement('p');
        const track = document.createElement('div');
        track.className = 'track';
        const fill = document.createElement('div');
        fill.className = 'fill';
        track.append(fill);
        root.append(label, track);
        document.body.append(root);
    }

    function frame() {
        let box = document.getElementById('ielts-download-frame');
        if (box) return box;
        box = document.createElement('iframe');
        box.id = 'ielts-download-frame';
        box.name = 'ielts-download-frame';
        box.hidden = true;
        document.body.append(box);
        return box;
    }

    function cookie(name) {
        const row = document.cookie.split('; ').find(item => item.startsWith(name + '='));
        if (!row) return '';
        try { return decodeURIComponent(row.slice(name.length + 1)); } catch (error) { return ''; }
    }

    function showPreparing() {
        clearTimeout(timer);
        clearTimeout(handoff);
        clearInterval(poll);
        ensure();
        root.hidden = false;
        root.classList.add('is-busy');
        root.classList.remove('is-done', 'is-error');
        label.textContent = '正在准备 Word…';
    }

    function settle(ok, message) {
        clearInterval(poll);
        if (!root) return;
        root.classList.remove('is-busy');
        root.classList.toggle('is-done', ok);
        root.classList.toggle('is-error', !ok);
        label.textContent = ok ? '已开始下载' : (message || '下载失败');
        document.cookie = 'ielts_dl=; Max-Age=0; Path=/';
        document.cookie = 'ielts_dl_msg=; Max-Age=0; Path=/';
        timer = setTimeout(() => { root.hidden = true; }, ok ? 2000 : 2400);
    }

    window.ieltsDownloadWord = function (open) {
        const token = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
        document.cookie = 'ielts_dl=; Max-Age=0; Path=/';
        document.cookie = 'ielts_dl_msg=; Max-Age=0; Path=/';
        showPreparing();
        frame();
        open(token);
        const started = Date.now();
        poll = setInterval(() => {
            const value = cookie('ielts_dl');
            if (value === token) {
                clearInterval(poll);
                handoff = setTimeout(() => settle(true), 4000);
            } else if (value === 'e' + token) settle(false, cookie('ielts_dl_msg'));
            else if (Date.now() - started > 60000) settle(false, '下载失败');
        }, 200);
    };

    window.ieltsDownloadUrl = function (url) {
        window.ieltsDownloadWord(token => {
            const joiner = url.includes('?') ? '&' : '?';
            const frameBox = frame();
            frameBox.src = url + joiner + 'user=' + encodeURIComponent(window.IELTS_ACCOUNT?.id || '') + '&dl=' + token;
        });
    };
})();
