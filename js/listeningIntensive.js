(function (g) {
 'use strict';

 let dictionaryPending;
    const RATES = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.5, 1.75, 2];
    const SEEK_MAX = 1000;
    const STEP = 5;

    function literalArray(source, start) {
        let out = '';
        let depth = 0;
        for (let i = start; i < source.length; i++) {
            const ch = source[i];
            if (source.slice(i, i + 2) === '//') {
                i = source.indexOf('\n', i);
                if (i < 0) return null;
                continue;
            }
            if (source.slice(i, i + 2) === '/*') {
                i = source.indexOf('*/', i + 2) + 1;
                if (i === 0) return null;
                continue;
            }
            if (ch === '"' || ch === "'" || ch === '`') {
                let value = '';
                let closed = false;
                const q = ch;
                while (++i < source.length) {
                    if (source[i] === q) { closed = true; break; }
                    if (source[i] === '\\') {
                        const c = source[++i];
                        value += ({ n: '\n', r: '\r', t: '\t' }[c] ?? c);
                    } else value += source[i];
                }
                if (!closed || value.includes('${')) return null;
                out += JSON.stringify(value);
                continue;
            }
            out += ch;
            if (ch === '[') depth++;
            if (ch === ']' && !--depth) {
                try { return JSON.parse(out.replace(/,\s*\]/g, ']')); } catch (_) { return null; }
            }
        }
        return null;
    }

    function script(src) {
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.onload = resolve;
            s.onerror = () => { s.remove(); reject(Error('词典加载失败')); };
            document.head.append(s);
        });
    }

    function dictionary() {
        if (g.DictionaryService) return Promise.resolve(g.DictionaryService);
        if (!dictionaryPending) {
            dictionaryPending = (async () => {
                if (!g.__EMBEDDED_WORDLISTS__?.ielts_core) await script('/assets/wordlists/ielts_core.bundle.js');
                if (!g.__LOCAL_DICTIONARIES__?.ecdict) await script('/assets/wordlists/ecdict_reading.bundle.js');
                await script('/js/bundles/dictionary.bundle.js');
                return g.DictionaryService;
            })().catch((e) => { dictionaryPending = null; throw e; });
        }
        return dictionaryPending;
    }

    function clock(value) {
        const text = String(value ?? '').trim().replace(/,(\d{1,3})$/, '.$1');
        if (!text) return null;
        if (/^\d+(?:\.\d+)?$/.test(text)) {
            const n = Number(text);
            return n >= 0 && n < 20000 ? n : null;
        }
        const parts = text.split(':');
        if ((parts.length !== 2 && parts.length !== 3) || parts.some((part) => !/^\d+(?:\.\d+)?$/.test(part))) return null;
        const nums = parts.map(Number);
        const seconds = nums.length === 2 ? nums[0] * 60 + nums[1] : nums[0] * 3600 + nums[1] * 60 + nums[2];
        return seconds >= 0 && seconds < 20000 ? seconds : null;
    }

    function textOf(html) {
        const parsed = new DOMParser().parseFromString(String(html), 'text/html');
        parsed.querySelectorAll('script,style,button').forEach((n) => n.remove());
        const blocks = [...parsed.body.querySelectorAll('p,li,h1,h2,h3,h4')]
            .map((n) => n.textContent.replace(/\s+/g, ' ').trim())
            .filter(Boolean);
        if (blocks.length) return blocks;
        return parsed.body.textContent.replace(/[ \t]+/g, ' ').trim().split(/\n+/).map((s) => s.trim()).filter(Boolean);
    }

    function splitSentences(text) {
        const clean = String(text || '').replace(/\s+/g, ' ').trim();
        if (!clean) return [];
        return clean.split(/(?<=[.!?])\s+(?=[A-Z\u201c"(])/).map((s) => s.trim()).filter(Boolean);
    }

    function pushCue(list, text, start, end, zh) {
        const clean = String(text || '').replace(/\s+/g, ' ').trim();
        if (!clean) return;
        if (start != null && end != null && end < start) end = null;
        list.push({ text: clean, start, end, zh: String(zh || '').replace(/\s+/g, ' ').trim() });
    }

    function cueParts(html) {
        const parsed = new DOMParser().parseFromString(String(html), 'text/html');
        const small = parsed.querySelector('small');
        const zh = small ? small.textContent.replace(/\s+/g, ' ').trim() : '';
        if (small) small.remove();
        parsed.querySelectorAll('br').forEach((node) => node.replaceWith(' '));
        return { en: parsed.body.textContent.replace(/\s+/g, ' ').trim(), zh };
    }

    function endsSentence(text) {
        return /[.!?…]["'”’)]?$/.test(text);
    }

    function mergeCues(list) {
        const out = [];
        for (let i = 0; i < list.length; i++) {
            let text = list[i].text;
            let start = list[i].start;
            let end = list[i].end;
            let zh = list[i].zh || '';
            while (!endsSentence(text) && i + 1 < list.length) {
                i += 1;
                text += ' ' + list[i].text;
                if (list[i].zh) zh = zh ? zh + '\n' + list[i].zh : list[i].zh;
                if (list[i].end != null) end = list[i].end;
            }
            out.push({ text, start, end, zh });
        }
        return out;
    }

    function segmentsFrom(d) {
        const list = [];
        for (const s of d.scripts) {
            const m = /(?:["']?(?:transcriptLines|rawTranscript|transcriptBlocks)["']?\s*:|(?:TRANSCRIPT_PARAGRAPHS|TRANS_RAW|FULL_TRANSCRIPT)\s*=)\s*\[/i.exec(s.textContent);
            if (!m) continue;
            const rows = literalArray(s.textContent, m.index + m[0].length - 1);
            if (!rows?.length || !rows.every((x) => typeof x === 'string' || (Array.isArray(x) && typeof x[2] === 'string'))) continue;
            rows.forEach((row) => {
                if (typeof row === 'string') textOf(row).forEach((block) => pushCue(list, block, null, null));
                else {
                    const parts = cueParts(row[2]);
                    pushCue(list, parts.en, clock(row[0]), clock(row[1]), parts.zh);
                }
            });
            if (list.length) return mergeCues(list);
        }
        const selectors = ['#transcript-content', '.transcript-content', '#custom-transcript', '#transcriptArea', '#transcriptFull', '#transcript-body', '.transcript-body', '#transcript-area', '.transcript-area', '#transcriptBody', '#transcriptContent', '.transcript-container', '.transcript-pane', '.transcript-block', '#transcriptPanel'];
        for (const selector of selectors) {
            const nodes = [...d.querySelectorAll(selector)];
            if (!nodes.length) continue;
            nodes.forEach((n) => {
                const c = n.cloneNode(true);
                c.querySelectorAll('script,style,button,input,audio,select,textarea').forEach((x) => x.remove());
                textOf(c.innerHTML).forEach((block) => pushCue(list, block, null, null));
            });
            if (list.map((item) => item.text).join('').length > 100) return mergeCues(list);
            list.length = 0;
        }
        for (const s of d.scripts) {
            const m = s.textContent.match(/(?:const|let|var)\s+(?:TRANSCRIPT_HTML|FULL_TRANSCRIPT(?:_HTML)?|fullTranscriptHTML)\s*=\s*`([^`]+)`/);
            if (m && !m[1].includes('${')) {
                textOf(m[1]).forEach((block) => pushCue(list, block, null, null));
                if (list.length) return mergeCues(list);
            }
        }
        for (const s of d.scripts) {
            const m = s.textContent.match(/(?:const|let|var)\s+TRANSCRIPT_FULL\s*=\s*(\[[\s\S]*?\]);/);
            if (!m) continue;
            try {
                const lines = JSON.parse(m[1]);
                if (lines.every((x) => typeof x === 'string')) {
                    lines.forEach((line) => pushCue(list, line, null, null));
                    if (list.length) return mergeCues(list);
                }
            } catch (_) {}
        }
        for (const s of d.scripts) {
            const m = s.textContent.match(/(?:(?:transcriptHTML|transcript)\s*:|tWrap\.innerHTML\s*=)\s*`([^`]+)`/);
            if (m && !m[1].includes('${')) {
                textOf(m[1]).forEach((block) => pushCue(list, block, null, null));
                if (list.length) return mergeCues(list);
            }
        }
        return mergeCues(list);
    }

    function extract(d) {
        return segmentsFrom(d).map((item) => item.text).join('\n');
    }

    function audioUrl(doc, pageUrl) {
        const node = doc.querySelector('audio[src],audio source[src],source[src]');
        const raw = node?.getAttribute('src') || 'audio.mp3';
        return new URL(raw, pageUrl).href;
    }

    function safePage(value) {
        if (!value || value.includes('..')) return '';
        try {
            const url = new URL(value, location.origin);
            if (url.origin !== location.origin) return '';
            const path = url.pathname;
            if (!path.toLowerCase().startsWith('/listeningpractice/') || !/\.html?$/i.test(path)) return '';
            return url.href;
        } catch (_) { return ''; }
    }

    function storeGet(key) {
        try { return sessionStorage.getItem(key) || ''; } catch (_) { return ''; }
    }

    function storeSet(key, value) {
        try { sessionStorage.setItem(key, value); } catch (_) {}
    }

    function fmt(n) {
        if (!Number.isFinite(n) || n < 0) return '0:00';
        const whole = Math.floor(n);
        return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
    }

    function start(options) {
        const root = options.root;
        const status = options.status;
        const pageUrl = safePage(options.sourceUrl);
        if (!pageUrl) { status.textContent = '没有可打开的听力题目。'; return; }
        status.textContent = '正在准备精听…';
        fetch(pageUrl, { credentials: 'same-origin', cache: 'no-store' }).then((r) => {
            if (!r.ok) throw Error('题目加载失败');
            return r.text();
        }).then((html) => {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const segments = segmentsFrom(doc);
            const maple = !segments.length && /\/6\.(?:%20|\s)*P4(?:%20|\s)Canadian(?:%20|\s)Maple(?:%20|\s)Syrup\//i.test(pageUrl);
            const source = maple
                ? fetch('/assets/generated/listening-exams/maple-transcript.json?v=20261103-translations-33', { credentials: 'same-origin' })
                    .then((response) => response.ok ? response.json() : Promise.reject(Error('原文加载失败')))
                    .then((data) => data.segments || [])
                : Promise.resolve(segments);
            return source.then(async available => {
                let aligned = false;
                let indexedAudio = null;
                try {
                    const url = new URL(pageUrl);
                    url.pathname += '.words-v1.json';
                    const response = await fetch(url, {credentials: 'same-origin', cache: 'no-store'});
                    if (response.ok) {
                        const {rows, generated, indexedAudio: mediaPath} = await response.json();
                        if (/^\/assets\/generated\/listening-audio\/[a-f0-9]{64}\.m4a$/.test(mediaPath || '')) indexedAudio = mediaPath;
                        if (generated && !available.length) available = rows.map(row => ({text: row.text, zh: row.zh || ''}));
                        if (rows.length === available.length && rows.every((r, i) => r.text === available[i].text)) {
                            const hasWordTimes = rows.some(row => row.words?.length);
                            available = available.map((seg, i) => {
                                const words = rows[i].words;
                                const zh = seg.zh || rows[i].zh || '';
                                if (!words?.length) return hasWordTimes ? {...seg, zh, start: null, end: null} : {...seg, zh};
                                aligned = true;
                                return {...seg, zh, words, start: words[0][2], end: words[words.length - 1][3]};
                            });
                        }
                    }
                } catch (_) { /* The original transcript is available offline. */ }
                render(root, {doc, pageUrl, title: options.title || doc.title || '精听', segments: available, audio: audioUrl(doc, pageUrl), indexedAudio, aligned});
                status.remove();
            });
        }).catch(() => { status.textContent = '精听页面加载失败，请返回题库后重试。'; });
    }

    function render(root, data) {
        const style = document.createElement('style');
        style.textContent = [
            'body{margin:0;background:#fff;color:#242424}',
            '#listening-studio{font:15px/1.5 "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}',
            '#listening-studio *{box-sizing:border-box}',
            '#listening-studio button:not(:where([data-book] *, [data-book-open])),#listening-studio select{font:inherit}',
            '#listening-studio button:not(:where([data-book] *, [data-book-open])){border:1px solid #dbdbdb;background:#f8f8f8;color:#4b4b4b;border-radius:6px;padding:6px 12px;min-height:36px;cursor:pointer}',
            '#listening-studio button:not(:where([data-book] *, [data-book-open])):hover:not(:disabled){background:#ededed}',
            '#listening-studio button:not(:where([data-book] *, [data-book-open])):disabled{opacity:.4;cursor:default}',
            '#listening-studio select{border:1px solid #dbdbdb;background:#fff;color:#4b4b4b;border-radius:6px;padding:6px 8px;min-height:36px}',
            '#listening-studio .li-play{background:#4b4b4b;color:#fff;border-color:#4b4b4b;min-width:72px}',
            '#listening-studio .li-play:hover:not(:disabled){background:#3b3b3b}',
            '#listening-studio :focus-visible{outline:2px solid #4b4b4b;outline-offset:2px}',
            '.li-top,.li-script,.li-dock-inner{max-width:820px;margin-left:auto;margin-right:auto}',
            '.li-top{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;padding:14px 24px;background:#fff;border-bottom:1px solid #e2e8f0}',
            '.li-back{flex:none;padding:5px 10px;font-size:13px;font-weight:600;color:#334155;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:6px;text-decoration:none}',
            '.li-top h1{flex:1;margin:0;font-size:16px;font-weight:500;line-height:1.35}',
            '.li-script{padding:8px 24px 128px}',
            '.li-sentence{padding:22px 0;border-bottom:1px solid #ececec;scroll-margin:72px 0 140px}',
            '.li-sentence.is-current{background:#f6f6f6;margin:0 -12px;padding-left:12px;padding-right:12px}',
            '.li-sentence.is-cue{cursor:pointer}',
            '.li-en{margin:0;font-family:Georgia,"Times New Roman","Songti SC",serif;font-size:18px;line-height:1.8;color:#242424}',
            '.li-en mark.listening-vocab-word{background:#fff1a8;color:inherit;border-radius:2px;padding:0 1px}',
            '.li-stamp{float:right;margin-left:12px;color:#888;font:13px/1.8 "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}',
            '.li-zh{margin:10px 0 0;padding-left:12px;border-left:1px solid #e5e5e5;color:#555;font-size:15px;line-height:1.7}',
            '.li-empty{color:#666}',
            '.li-dock{position:fixed;left:0;right:0;bottom:0;z-index:20;background:#fff;border-top:1px solid #e2e8f0;padding:10px 16px calc(12px + env(safe-area-inset-bottom))}',
            '.li-dock-inner{display:flex;flex-direction:column;gap:8px}',
            '.li-seek{position:relative;height:28px;display:flex;align-items:center}',
            '.li-seek input{position:relative;z-index:1;width:100%;accent-color:#4b4b4b}',
            '.li-region,.li-mark,.li-ticks{position:absolute;pointer-events:none}',
            '.li-ticks{z-index:0;left:0;right:0;top:12px;height:4px}',
            '.li-ticks i{position:absolute;top:0;width:2px;height:4px;background:#acacac}',
            '.li-region{z-index:0;top:12px;height:4px;border-radius:4px;background:rgba(65,65,65,.35)}',
            '.li-mark{z-index:2;top:6px;width:3px;height:16px;border-radius:2px;background:#4b4b4b}',
            '.li-mark.is-b{background:#b8633a}',
            '.li-transport{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
            '.li-time,.li-note{font-variant-numeric:tabular-nums;color:#454545}',
            '.li-note{font-size:13px}',
            '.li-dict{position:fixed;z-index:30;width:min(340px,calc(100vw - 16px));max-height:42vh;overflow:auto;background:#fff;border:1px solid #dfdfdf;border-radius:14px;box-shadow:0 16px 40px rgba(35,35,35,.16);padding:12px 14px}',
            '.li-dict header{display:flex;gap:8px;align-items:center}',
            '.li-dict header strong{flex:1;font-size:18px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-width:0;white-space:normal;overflow-wrap:anywhere}',
            '.li-dict header button{padding:4px 8px}',
            '.li-dict-meta{color:#4b4b4b;font-size:13px;margin-top:4px}',
            '.li-dict p{margin:6px 0 0;white-space:pre-wrap}',
            '.li-dict .is-en{color:#545454}',
            '.li-sentence{position:relative}.li-word-mode [data-word-start]{border-radius:4px}.li-word-mode [data-word-start]:hover{background:#e8f1fa}',
            '.li-glass-layer{position:fixed;inset:0;z-index:80;display:grid;place-items:center;padding:18px;background:rgba(18,28,42,.28)}',
            '.li-glass-layer.is-guide{display:block;padding:0;background:transparent;pointer-events:none}',
            '.li-glass-layer.is-guide .li-glass-card{pointer-events:auto}',
            '.li-word-mode .is-word-hit{background:#dbeafe}',
            '.li-glass-dialog,.li-glass-card{width:min(420px,100%);padding:22px 22px 18px;border-radius:24px;color:#1c2430;background:rgba(255,255,255,.62);border:1px solid rgba(255,255,255,.78);box-shadow:0 24px 60px rgba(15,23,42,.18), inset 0 1px 0 rgba(255,255,255,.9);backdrop-filter:blur(24px) saturate(170%);-webkit-backdrop-filter:blur(24px) saturate(170%)}',
            '.li-glass-dialog h2,.li-glass-card strong{margin:0 0 8px;font-size:18px}',
            '.li-glass-dialog p,.li-glass-card p{margin:0;color:#3d4a59;line-height:1.65}',
            '.li-glass-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}',
            '.li-glass-actions button{border:1px solid rgba(255,255,255,.7)!important;border-radius:999px!important;background:rgba(255,255,255,.45)!important;color:#1c2430!important;min-height:38px;padding:7px 16px;box-shadow:inset 0 1px 0 rgba(255,255,255,.85)}',
            '.li-glass-actions button[data-guide-next],.li-glass-actions button[data-guide-start]{background:rgba(36,55,74,.88)!important;color:#fff!important}',
            '.li-glass-ring{position:fixed;z-index:81;border-radius:12px;border:2px solid rgba(255,255,255,.92);box-shadow:0 0 0 9999px rgba(15,23,42,.42);pointer-events:none}',
            '.li-glass-card{position:fixed;z-index:82;width:min(320px,calc(100vw - 24px))}',
            '.li-dict-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.li-note-form[hidden]{display:none!important}.li-note-form{display:grid;gap:8px;margin-top:10px}.li-note-form textarea{width:100%;box-sizing:border-box;min-height:72px;resize:vertical;border:1px solid #dbdbdb;border-radius:8px;padding:8px;font:inherit}.li-note-form button{justify-self:end;width:auto}.li-note-list:empty{display:none}.li-note-list{display:grid;gap:8px;margin-top:10px}.li-note-list p{margin:4px 0 0}.li-book{position:fixed;inset:0;z-index:40;background:#1118;display:grid;place-items:center;padding:16px}.li-book[hidden]{display:none}.li-book-panel{width:min(620px,100%);max-height:85dvh;overflow:auto;background:#fff;border-radius:12px;padding:20px;box-shadow:0 20px 60px #0003}.li-book-head{display:flex;justify-content:space-between;align-items:center;gap:12px}.li-book-head h2{margin:0;font-size:20px}.li-book-tools{display:flex;gap:8px;flex-wrap:wrap;margin:16px 0}.li-book-tools input{flex:1;min-width:140px;padding:8px;border:1px solid #d3d3d3;border-radius:6px}.li-book-list{display:grid;gap:8px}.li-book-item{border:1px solid #e5e5e5;border-radius:8px;padding:12px}.li-book-item strong{font-size:18px}.li-book-item p{margin:10px 0;color:#334155;line-height:1.75;white-space:pre-wrap;overflow-wrap:anywhere}.li-book-item{padding:16px}.li-book-item strong{color:#174b86}.li-book-item small{display:block;margin-top:10px}.li-book-item small{color:#7b7b7b}.li-book-item button{float:right}.li-book-status{color:#656565;font-size:13px}',
            '.li-book-definition{clear:both;margin-top:10px;padding:12px;border:1px solid #e4e4e4;background:#fafafa;border-radius:8px}.li-book-definition[hidden]{display:none}.li-book-definition section+section{border-top:1px solid #e5e5e5;margin-top:10px;padding-top:10px}.li-book-definition p{white-space:pre-wrap}',
            '.li-dict[hidden],.li-mark[hidden],.li-region[hidden]{display:none!important}'
        ].join('');
        style.textContent += `
          body{background:#fafaf8;color:#282828}.li-top,.li-script,.li-dock-inner{max-width:1040px}
          .li-top{max-width:none;padding:16px max(20px,calc((100vw - 992px)/2));gap:18px;background:#fafaf8f5;backdrop-filter:blur(12px)}
          .li-top h1{font-size:17px;font-weight:600}.li-back{background:none;border:0;padding:8px 0;white-space:nowrap}
          .li-view-tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:20px 0 16px;border-bottom:1px solid #ddd}
          .li-view-tools .li-hint{font-size:13px;color:#757575;margin-left:auto}
          #listening-studio button:not(:where([data-book] *, [data-book-open])),#listening-studio select{background:#fff;color:#373737;border:1px solid #dbdbdb;border-radius:7px;min-height:40px;padding:8px 12px}
          #listening-studio button:not(:where([data-book] *, [data-book-open]))[aria-pressed=true]{background:#e8f1fa;border-color:#9dbbd7;color:#174b86}
          #listening-studio .li-play{background:#24374a;color:white;min-width:84px}
          .li-script{padding:0 24px calc(var(--li-dock-height,160px) + 40px)}
          .li-sentence{display:grid;grid-template-columns:64px minmax(0,1fr);column-gap:18px;padding:22px 12px;border-bottom:1px solid #e8e8e8;scroll-margin:120px 0 calc(var(--li-dock-height,160px) + 20px)}
          .li-sentence.is-current{margin:0;background:#f4f7fb;border-radius:8px;padding:22px 12px}
          .li-sentence.is-cue{cursor:text}.li-en{font-size:21px;line-height:1.85;grid-column:2;overflow-wrap:anywhere}
          .li-zh{grid-column:2;padding:0;border:0;margin:9px 0 0;color:#767676;font-size:15px;line-height:1.9}
          .li-line-control{grid-row:1/3;grid-column:1;align-self:start;text-align:center;color:#8e8e8e;font-size:12px;padding-top:8px}
          #listening-studio button:not(:where([data-book] *, [data-book-open])).li-line-play{padding:5px 6px;font-size:12px;min-height:32px;width:64px;background:transparent;border-color:transparent}
          #listening-studio button:not(:where([data-book] *, [data-book-open])).li-line-play:hover{background:#e8f1fa}.li-no-translation .li-zh{display:none}
          .li-dock{padding:12px 20px calc(14px + env(safe-area-inset-bottom));box-shadow:0 -4px 20px #00000005;background:#fff}
          .li-transport{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.li-time{margin:0 6px;min-width:112px}.li-loop-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;font-size:13px}
          .li-loop-tools span{color:#7a7a7a}.li-loop-tools .li-note{margin-left:auto}.li-seek{height:22px}
          .li-dict{box-shadow:0 8px 40px #0002;border:1px solid #dcdcdc;border-radius:10px;max-height:40dvh;overflow:auto;background:#fff;padding:18px}
          #listening-studio .li-dict header{position:sticky;top:-18px;background:#fff;padding:8px 0}#listening-studio .li-dict-actions button,#listening-studio .li-note-form button{min-height:36px;padding:7px 12px}.li-empty{padding:30px 12px}
          @media(max-width:650px){.li-top{padding:12px 16px;gap:12px}.li-top h1{font-size:15px}.li-script{padding-left:12px;padding-right:12px}.li-view-tools{padding:12px 4px;gap:6px}.li-view-tools .li-hint{width:100%;margin:0}.li-sentence,.li-sentence.is-current{grid-template-columns:44px minmax(0,1fr);gap:10px;padding:17px 4px}.li-en{font-size:19px}.li-zh{font-size:14px}#listening-studio button:not(:where([data-book] *, [data-book-open])).li-line-play{width:44px;padding:4px 0;font-size:11px}.li-dock{padding:8px 12px calc(10px + env(safe-area-inset-bottom))}.li-transport{gap:6px}#listening-studio button:not(:where([data-book] *, [data-book-open])),#listening-studio select{padding:7px 9px;min-height:38px}.li-time{font-size:12px;min-width:98px;margin:0}.li-loop-tools{gap:6px}.li-loop-tools>span:first-child{display:none}}
        `;
        const page = document.createElement('main');
        page.id = 'listening-studio';
        root.classList.add('vocab-reader-overlay');
        page.className = 'vocab-reader-container';
        page.innerHTML = [
            '<header class="vocab-reader-header"><div class="vocab-reader-header__left"><a class="vocab-reader-back-btn" href="/">← 返回</a><h1 class="vocab-reader-title"></h1></div></header>',
            '<div class="li-view-tools reader-controls" aria-label="精听设置"><span class="li-font reader-font-controls">字号 <button type="button" data-size="-1" aria-label="缩小字号">A−</button> <output>18</output> <button type="button" data-size="1" aria-label="放大字号">A＋</button></span><button type="button" data-translation aria-pressed="true">中文译文</button><button type="button" data-follow aria-pressed="true">跟随播放</button><button type="button" data-split aria-pressed="false">分屏题目</button><button type="button" data-history aria-pressed="false">展示作答</button><button type="button" data-current>回到当前句</button></div><div class="li-scroll vocab-reader-scroll-area"><article class="li-script vocab-reader-body"><h2 class="vocab-passage-title"></h2><div data-passages></div></article></div>',
            '<footer class="li-dock"><div class="li-dock-inner">',
            '<div class="li-seek"><i class="li-region" data-region hidden></i><i class="li-mark" data-mark-a hidden></i><i class="li-mark is-b" data-mark-b hidden></i><span class="li-ticks" data-ticks></span><input data-seek type="range" min="0" max="1000" value="0" aria-label="播放进度"></div>',
            '<div class="li-transport"><button type="button" class="li-play" data-play>播放</button><button type="button" data-back>−5s</button><button type="button" data-forward>+5s</button><span class="li-time" data-time>0:00 / 0:00</span><label>速度 <select data-rate aria-label="速度"></select></label></div><div class="li-loop-tools"><span>句子复听</span><button type="button" data-prev>上一句</button><button type="button" data-repeat>循环本句</button><button type="button" data-next>下一句</button><button type="button" data-a>设置 A</button><button type="button" data-b>设置 B</button><button type="button" data-clear hidden>取消循环</button><span class="li-note" data-note role="status"></span></div>',
            '</div></footer>',
            '<aside class="li-dict" data-dict hidden role="dialog" aria-label="词典"><header><strong></strong><button type="button" data-dict-close>关闭</button></header><div data-dict-body></div><div class="li-dict-actions"><button type="button" data-dict-save>收录到生词本</button><button type="button" data-dict-note>添加笔记</button></div><form class="li-note-form" data-dict-note-form hidden><textarea data-dict-note-input maxlength="500" placeholder="写下这一处的笔记"></textarea><button type="button" data-dict-note-save>保存笔记</button></form><div class="li-note-list" data-dict-notes></div></aside>',
            '<button type="button" class="vocab-fab" data-book-open>生词本 <span class="vocab-fab-count" data-book-count>0</span></button><div class="vocab-modal" data-book hidden role="dialog" aria-modal="false" aria-label="听力生词与笔记"><div class="vocab-modal-content"><div class="vocab-modal-header"><div class="vocab-modal-title-wrap"><h3>生词与笔记</h3><div class="vocab-modal-tabs"><button type="button" class="v-tab-btn active" data-book-scope="current">本篇</button><button type="button" class="v-tab-btn" data-book-scope="all">全部听力</button></div></div><div class="vocab-modal-header-actions"><button type="button" class="vocab-modal-close" data-book-close aria-label="关闭">×</button></div></div><div class="vocab-modal-add-row"><input id="vocab-manual-input" placeholder="手动添加生词..." maxlength="50"><button type="button" id="vocab-manual-add-btn">收录</button></div><details class="li-book-search"><summary>搜索生词</summary><input type="search" data-book-search placeholder="搜索单词或题目" aria-label="搜索生词"><span class="li-book-status"></span></details><div class="vocab-list" data-book-list></div><div id="reader-note-list" data-book-notes></div><div class="vocab-modal-footer"><button type="button" class="v-action-btn v-export-btn" data-book-export>导出本篇 TXT</button><button type="button" class="v-action-btn v-clear-btn" data-book-clear>清空本篇生词</button></div></div></div>'
        ].join('');
            style.textContent += '#listening-studio{display:flex;flex-direction:column;height:100dvh;overflow:hidden}#listening-studio .vocab-reader-header,#listening-studio .reader-controls,#listening-studio .li-dock{flex:none}#listening-studio .li-scroll{flex:1;min-height:0;overflow:auto}#listening-studio .li-dock{position:static}#listening-studio .li-script{padding-bottom:32px}#listening-studio .li-workspace{display:flex;flex:1;min-height:0}#listening-studio .li-workspace>*{min-width:0;flex:1;overflow:auto}#listening-studio mark.li-saved-note{background:#dbeafe;color:#174b86}#listening-studio .reader-controls button{border:0;border-radius:0;background:transparent;color:#666;min-height:36px;box-shadow:none}#listening-studio .reader-controls button[aria-pressed=true]{background:#e8f1fa;color:#174b86}#listening-studio .vocab-fab{position:fixed;right:18px;bottom:calc(64px + env(safe-area-inset-bottom,0px));z-index:46;display:inline-flex;align-items:center;gap:8px}#listening-studio.reader-answer-open .li-script{max-width:none;width:auto;margin:0}#listening-studio .li-workspace>.li-scroll,#listening-studio #reader-answer-panel{flex:1 1 0;min-width:0;width:auto;max-width:none}::highlight(li-question-vocab){background-color:#fff1a8}::highlight(li-question-notes){background-color:#dbeafe;color:#174b86}';
        document.head.append(style);
        root.replaceChildren(page);

        window.ListeningQuestionPanel?.attach(page, data);
        const audio = document.createElement('audio');
        audio.preload = 'metadata';
        audio.src = data.indexedAudio || data.audio;
        page.append(audio);
        page.querySelector('h1').textContent = data.title || '精听';

        page.querySelector('.li-script h2').textContent = data.title || '精听原文';
        const sizeOutput = page.querySelector('.li-font output');
        page.querySelectorAll('[data-size]').forEach(button => {
            button.onclick = () => {
                const size = Math.max(14, Math.min(30, Number(sizeOutput.value) + Number(button.dataset.size)));
                sizeOutput.value = String(size);
                page.style.setProperty('--li-text-size', size + 'px');
            };
        });
        const passages = page.querySelector('[data-passages]');
        const dict = page.querySelector('[data-dict]');
        const dictBody = page.querySelector('[data-dict-body]');
        const book = page.querySelector('[data-book]');
        const bookList = page.querySelector('[data-book-list]');
        const sourcePath = new URL(data.audio, location.origin).pathname;
        let bookWords = [];
        let passageNotes = [];
        let bookLoaded = false;
        let bookCurrent = true;
        let selectedWord = '';
        let selectedContext = '';
        let selectedAnchor = '';
        let accountIdPromise;
        let bookRequestSequence = 0;
        const accountId = () => accountIdPromise ||= fetch('/api/status', { credentials: 'same-origin' })
            .then(r => r.ok ? r.json() : Promise.reject(Error('账号检查失败')))
            .then(data => data.user?.id || Promise.reject(Error('请先登录')));
        async function bookRequest(action, payload) {
            const sequence = ++bookRequestSequence;
            const id = await accountId();
            const response = await fetch('/api/listening-vocabulary', {
                credentials: 'same-origin',
                method: action ? 'POST' : 'GET',
                headers: { 'X-IELTS-User': id, ...(action ? { 'Content-Type': 'application/json' } : {}) },
                ...(action ? { body: JSON.stringify({ action, ...payload }) } : {})
            });
            if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '生词本保存失败');
            const words = (await response.json()).words || [];
            if (sequence === bookRequestSequence) { bookWords = words; bookLoaded = true; }
            return bookWords;
        }
        async function noteRequest(action, payload) {
            const id = await accountId();
            const query = action ? '' : '?subject=listening&source=' + encodeURIComponent(sourcePath);
            const response = await fetch('/api/selection-notes' + query, {
                credentials: 'same-origin',
                method: action ? 'POST' : 'GET',
                headers: { 'X-IELTS-User': id, ...(action ? { 'Content-Type': 'application/json' } : {}) },
                ...(action ? { body: JSON.stringify({ action, subject: 'listening', source: sourcePath, ...payload }) } : {})
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw Error(data.error || '笔记保存失败');
            passageNotes = data.notes || [];
            paintVocab();
            return passageNotes;
        }
        function renderDictNotes() {
            const list = page.querySelector('[data-dict-notes]');
            const rows = passageNotes.filter(item => item.quote === selectedWord && anchorFor(item) === selectedAnchor);
            list.replaceChildren();
            rows.forEach(item => {
                const block = document.createElement('article');
                const quote = document.createElement('strong'); quote.textContent = item.quote;
                const text = document.createElement('p'); text.textContent = item.note;
                block.append(quote, text);
                list.append(block);
            });
        }
        function renderBookNotes() {
            const list = page.querySelector('[data-book-notes]');
            list.replaceChildren();
            const heading = document.createElement('h3'); heading.className = 'reader-note-heading'; heading.textContent = '本篇笔记 · ' + passageNotes.length; list.append(heading);
            if (!passageNotes.length) { const empty = document.createElement('p'); empty.className = 'vocab-item__context'; empty.textContent = '这篇还没有笔记。划词后可添加。'; list.append(empty); return; }
            passageNotes.forEach(item => {
                const block = document.createElement('article'); block.className = 'vocab-item reader-note-card';
                const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '删除';
                remove.onclick = async () => {
                    remove.disabled = true;
                    try { await noteRequest('remove', { id: item.id }); renderBookNotes(); renderDictNotes(); }
                    catch (error) { remove.disabled = false; remove.textContent = '重试'; }
                };
                const quote = document.createElement('strong'); quote.textContent = item.quote;
                const text = document.createElement('p'); text.textContent = item.note;
                const meta = document.createElement('small');
                meta.textContent = [item.title, item.created_at].filter(Boolean).join(' · ');
                const locate = document.createElement('button'); locate.type = 'button'; locate.textContent = '查看原文';
                locate.onclick = () => {
                    if (window.innerWidth < 1100) setBookOpen(false);
                    const anchor = anchorFor(item) || '';
                    const question = anchor.match(/^q(\d+):/);
                    const target = question
                        ? page.querySelector('[data-qscope="' + question[1] + '"]')
                        : passages.querySelector('[data-line="' + Number(anchor.split(':')[0]) + '"]');
                    if (target) target.scrollIntoView({behavior:'smooth', block:'center'});
                };
                quote.className = 'vocab-item__word';
                text.className = 'vocab-item__context';
                const actions = document.createElement('div'); actions.className = 'reader-note-actions';
                actions.append(locate, remove);
                block.append(quote, text, meta, actions);
                list.append(block);
            });
        }
        function refreshSaveButton() {
            const button = page.querySelector('[data-dict-save]');
            const saved = bookWords.some(row => row.word.toLowerCase() === selectedWord.toLowerCase() && row.source === sourcePath);
            button.textContent = saved ? '已收录' : '收录到生词本';
            button.disabled = !selectedWord || saved;
        }
        function renderBook() {
            const query = page.querySelector('[data-book-search]').value.trim().toLowerCase();
            const rows = bookWords.filter(row => (!bookCurrent || row.source === sourcePath)
                && (!query || (row.word + ' ' + row.title + ' ' + row.context).toLowerCase().includes(query)));
            for (const tab of page.querySelectorAll('[data-book-scope]')) {
                const current = tab.dataset.bookScope === 'current';
                tab.textContent = current ? '本篇 (' + bookWords.filter(row => row.source === sourcePath).length + ')' : '全部听力 (' + bookWords.length + ')';
                tab.classList.toggle('active', current === bookCurrent);
                tab.setAttribute('aria-pressed', String(current === bookCurrent));
            }
            page.querySelector('[data-book-count]').textContent = String(rows.length);
            page.querySelector('.li-book-status').textContent = rows.length + ' 个词';
            bookList.replaceChildren();
            if (!rows.length) { bookList.innerHTML = '<div class="vocab-empty-box"><p class="vocab-empty-title">暂无生词</p><p class="vocab-empty-desc">在正文中选择词语，查看释义后点击“收录到生词本”。</p></div>'; return; }
            rows.forEach(row => {
                const item = document.createElement('article'); item.className = 'vocab-item';
                const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '移除';
                remove.onclick = async () => {
                    remove.disabled = true; remove.textContent = '移除中…';
                    try { await bookRequest('remove', { word: row.word, source: row.source }); renderBook(); refreshSaveButton(); paintVocab(); }
                    catch (error) { remove.disabled = false; remove.textContent = '重试移除'; page.querySelector('[data-book-count]').textContent = error.message; }
                };
                const title = document.createElement('strong'); title.textContent = row.word;
                const definition = document.createElement('div'); definition.className = 'li-book-definition'; definition.hidden = true;
                const lookup = document.createElement('button'); lookup.type = 'button'; lookup.textContent = '查看词典';
                lookup.onclick = async () => {
                    if (!definition.hidden) { definition.hidden = true; lookup.textContent = '查看词典'; return; }
                    definition.hidden = false; definition.textContent = '查词中…'; lookup.disabled = true;
                    try {
                        const result = (await dictionary()).lookup(row.word);
                        definition.replaceChildren();
                        if (!result.found) definition.textContent = '本地词典暂未收录这个词。';
                        else (result.parts?.length ? result.parts : [result]).forEach(part => {
                            const section = document.createElement('section');
                            const heading = document.createElement('strong');
                            heading.textContent = [part.term || result.term || row.word, part.phonetic ? '/' + part.phonetic + '/' : '', part.pos || ''].filter(Boolean).join(' · ');
                            section.append(heading);
                            for (const value of [part.zh, part.en, part.example]) if (value) {
                                const p = document.createElement('p'); p.textContent = value; section.append(p);
                            }
                            definition.append(section);
                        });
                    } catch (_) { definition.textContent = '词典加载失败，收起后可重试。'; }
                    finally { lookup.disabled = false; lookup.textContent = '收起词典'; }
                };
                const context = document.createElement('p'); context.textContent = row.context || '';
                const origin = document.createElement('small'); origin.textContent = row.title || '听力原文';
                const main = document.createElement('div'); main.className = 'vocab-item__main';
                title.className = 'vocab-item__word'; context.className = 'vocab-item__context'; remove.className = 'vocab-delete-btn';
                const header = document.createElement('div'); header.className = 'vocab-item__header';
                lookup.className = 'vocab-speak-btn'; lookup.setAttribute('aria-label','查看词典'); lookup.textContent = 'ⓘ';
                header.append(title, lookup);
                const occurrence = document.createElement('div'); occurrence.className = 'vocab-occurrence-row'; occurrence.append(context);
                origin.className = 'vocab-item__source'; main.append(header, definition, occurrence); if (!bookCurrent) main.append(origin); item.append(main, remove); bookList.append(item);
            });
        }
        const manual = page.querySelector('#vocab-manual-input');
        page.querySelector('#vocab-manual-add-btn').onclick = async event => {
            const word = manual.value.trim(), button = event.currentTarget;
            if (!word || button.disabled) return;
            button.disabled = true;
            try {
                if (!bookWords.some(row => row.source === sourcePath && row.word.toLowerCase() === word.toLowerCase()))
                    await bookRequest('add',{word,source:sourcePath,title:data.title,context:'',anchor:'manual'});
                manual.value = ''; renderBook();
            } catch (error) { noteText(error.message); } finally { button.disabled = false; }
        };
        page.querySelector('[data-book-export]').onclick = () => {
            const words = bookWords.filter(row => row.source === sourcePath);
            const url = URL.createObjectURL(new Blob([words.map(row => [row.word,row.context].filter(Boolean).join('\n')).join('\n\n')],{type:'text/plain;charset=utf-8'}));
            const link = document.createElement('a'); link.href = url; link.download = (data.title || '精听') + '-生词.txt'; link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        };
        page.querySelector('[data-book-clear]').onclick = async event => {
            const rows = bookWords.filter(row => row.source === sourcePath), button = event.currentTarget;
            if (!rows.length || !confirm('清空本篇的 ' + rows.length + ' 个生词？')) return;
            button.disabled = true;
            try { for (const row of rows) await bookRequest('remove',{word:row.word,source:sourcePath}); }
            catch (error) { noteText(error.message); }
            finally { button.disabled = false; renderBook(); paintVocab(); refreshSaveButton(); }
        };
        function setBookOpen(open) {
            book.hidden = !open;
            book.classList.toggle('active', open);
            page.querySelector('[data-book-open]').setAttribute('aria-expanded', String(open));
        }
        page.querySelector('[data-book-open]').onclick = async () => {
            setBookOpen(true); bookList.textContent = '正在加载生词本…';
            try { await bookRequest(); renderBook(); await noteRequest(); renderBookNotes(); } catch (error) { bookList.textContent = error.message + '，请关闭后重试。'; }
        };
        page.querySelector('[data-book-close]').onclick = () => { setBookOpen(false); };
        book.onclick = event => { if (event.target === book) setBookOpen(false); };
        page.querySelectorAll('[data-book-scope]').forEach(tab => { tab.onclick = () => { bookCurrent = tab.dataset.bookScope === 'current'; renderBook(); }; });
        page.querySelector('[data-book-search]').oninput = renderBook;
        page.querySelector('[data-dict-save]').onclick = async event => {
            if (!selectedWord) return;
            const button = event.currentTarget; button.disabled = true; button.textContent = '保存中…';
            try {
                await bookRequest('add', { word: selectedWord, source: sourcePath, title: data.title, context: selectedContext, anchor: selectedAnchor });
                refreshSaveButton(); paintVocab(); if (!book.hidden) renderBook();
            } catch (error) { button.disabled = false; button.textContent = '重试收录'; noteText(error.message); }
        };
        page.querySelector('[data-dict-note]').onclick = () => {
            const form = page.querySelector('[data-dict-note-form]');
            form.hidden = false;
            page.querySelector('[data-dict-note-input]').focus();
        };
        page.querySelector('[data-dict-note-save]').onclick = async event => {
            const input = page.querySelector('[data-dict-note-input]');
            const text = input.value.trim();
            if (!selectedWord || !text) return;
            const button = event.currentTarget; button.disabled = true; button.textContent = '保存中…';
            try {
                await noteRequest('add', { quote: selectedWord, anchor: selectedAnchor, note: text, title: data.title || '' });
                input.value = '';
                page.querySelector('[data-dict-note-form]').hidden = true;
                renderDictNotes();
                if (!book.hidden) renderBookNotes();
                noteText('笔记已保存');
            } catch (error) { noteText(error.message); }
            finally { button.disabled = false; button.textContent = '保存笔记'; }
        };
        const seek = page.querySelector('[data-seek]');
        const region = page.querySelector('[data-region]');
        const markA = page.querySelector('[data-mark-a]');
        const markB = page.querySelector('[data-mark-b]');
        const ticks = page.querySelector('[data-ticks]');
        const note = page.querySelector('[data-note]');
        const rateSelect = page.querySelector('[data-rate]');
        const segments = data.segments || [];
        const nodes = [];
        const posKey = 'ielts-listening-intensive-pos:' + new URL(data.audio, location.origin).pathname;
        let rateIndex = RATES.indexOf(Number(storeGet('ielts-listening-intensive-rate')));
        if (rateIndex < 0) rateIndex = RATES.indexOf(1);
        let pointA = null;
        let pointB = null;
        let regionLock = false;
        let dragging = false;
        let restored = false;
        let pendingSeek = null;
        let lastSave = 0;
        let dictSeq = 0;
        let selectTimer;
        let currentIndex = -2;
        let noted = false;
        let following = true;
        const followButton = page.querySelector('[data-follow]');
        const setFollow = value => { following=value; followButton.setAttribute('aria-pressed',String(value)); };
        followButton.onclick=()=>setFollow(!following);
        page.querySelector('[data-translation]').onclick=event=>{const hidden=page.classList.toggle('li-no-translation');event.currentTarget.setAttribute('aria-pressed',String(!hidden));};
        page.querySelector('[data-current]').onclick=()=>{const i=activeIndex(audio.currentTime);if(i>=0)nodes[i].scrollIntoView({block:'center',behavior:'smooth'});setFollow(true);};
        passages.addEventListener('wheel',()=>setFollow(false),{passive:true});
        passages.addEventListener('touchmove',()=>setFollow(false),{passive:true});
        const timed=segments.map((seg,index)=>({seg,index})).filter(x=>x.seg.start!=null);
        function nextSentence(delta){const i=activeIndex(audio.currentTime);let at=timed.findIndex(x=>x.index===i);if(at<0)at=delta>0?-1:1;const item=timed[Math.max(0,Math.min(timed.length-1,at+delta))];if(item){pointA=pointB=null;seekTo(item.seg.start);setFollow(true);play();}}
        page.querySelector('[data-prev]').onclick=()=>nextSentence(-1);
        page.querySelector('[data-next]').onclick=()=>nextSentence(1);
        if (data.aligned) {
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.dataset.wordListen = '1';
            toggle.textContent = '逐词点听';
            toggle.setAttribute('aria-pressed', 'false');
            page.querySelector('[data-repeat]').after(toggle);
            toggle.onclick = () => {
                const on = toggle.getAttribute('aria-pressed') !== 'true';
                toggle.setAttribute('aria-pressed', String(on));
                toggle.textContent = on ? '退出逐词点听' : '逐词点听';
                passages.classList.toggle('li-word-mode', on);
                if (on) { dict.hidden = true; getSelection()?.removeAllRanges(); showWordListenTip(); }
                paintVocab();
            };
            passages.addEventListener('click', event => {
                const word = event.target.closest('[data-word-start]');
                if (!word || !passages.classList.contains('li-word-mode')) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                getSelection()?.removeAllRanges();
                passages.querySelectorAll('.is-word-hit').forEach(item => item.classList.remove('is-word-hit'));
                word.classList.add('is-word-hit');
                dict.hidden = true;
                pointA = pointB = null;
                seekTo(Number(word.dataset.wordStart));
                play();
            }, true);
        }
        page.querySelector('[data-repeat]').onclick=()=>{const i=activeIndex(audio.currentTime),seg=segments[i];if(!seg||seg.start==null||seg.end==null||seg.end<=seg.start){noteText('本句没有完整时间范围，可手动设置 A、B。');return;}pointA=seg.start;pointB=seg.end;seekTo(pointA);update();play();};
        ['prev','next','repeat','current'].forEach(key=>{page.querySelector('[data-'+key+']').disabled=!timed.length;});
        const dock=page.querySelector('.li-dock');
        const measureDock=()=>page.style.setProperty('--li-dock-height',dock.getBoundingClientRect().height+'px');
        if(g.ResizeObserver){const observer=new ResizeObserver(measureDock);observer.observe(dock);g.addEventListener('pagehide',()=>observer.disconnect(),{once:true});}measureDock();
        g.addEventListener('pagehide',()=>audio.pause());

        RATES.forEach((value) => {
            const option = document.createElement('option');
            option.value = String(value);
            option.textContent = String(value) + '×';
            rateSelect.append(option);
        });
        rateSelect.value = String(RATES[rateIndex]);
        audio.playbackRate = RATES[rateIndex];

        function noteText(text) {
            note.textContent = text || '';
            noted = Boolean(text);
        }

        function buildScript() {
            passages.replaceChildren();
            nodes.length = 0;
            if (!segments.length) {
                const empty = document.createElement('p');
                empty.className = 'li-empty';
                empty.textContent = '没有原文。';
                passages.append(empty);
                return;
            }
            segments.forEach((seg, index) => {
                const section = document.createElement('section');
                section.className = 'li-sentence' + (seg.start == null ? '' : ' is-cue');
                const en = document.createElement('p');
                en.className = 'li-en';
                const control=document.createElement(seg.start==null?'span':'button');
                control.className='li-line-control'+(seg.start==null?'':' li-line-play');
                control.textContent=seg.start==null?String(index+1).padStart(2,'0'):fmt(seg.start);
                if(seg.start!=null){control.type='button';control.setAttribute('aria-label','播放第 '+(index+1)+' 句');control.onclick=()=>{pointA=pointB=null;seekTo(seg.start);play();};}
                en.dataset.line = index; en.textContent=seg.text;
                const zh=document.createElement('p');zh.className='li-zh';zh.textContent=seg.zh||'正在加载译文…';
                section.append(control,en,zh);
                passages.append(section);
                nodes.push(section);
            });
            fillTranslations();
            paintVocab();
        }

        function anchorFor(item) {
            if (item.anchor) return item.anchor;
            const quote = item.quote || item.word;
            if (!quote) return null;
            let found = null;
            for (const [i, seg] of segments.entries()) {
                if (item.context && item.context !== seg.text) continue;
                const at = seg.text.indexOf(quote);
                if (at < 0) continue;
                if (found || seg.text.indexOf(quote, at + 1) >= 0) return null;
                found = i + ':' + at;
            }
            return found;
        }

        function paintVocab() {
            const lines = passages.querySelectorAll('.li-en');
            const marks = new Map();
            const add = (item, note) => {
                const anchor = anchorFor(item);
                if (!anchor) return;
                const [line, start, last, end] = anchor.split(':').map(Number);
                if (note && Number.isInteger(last) && last > line && segments[last]) {
                    const pieces = segments.slice(line,last+1).map((seg,i) => i === 0 ? seg.text.slice(start) : line+i === last ? seg.text.slice(0,end) : seg.text);
                    if (pieces.join('\n').trim() !== item.quote) return;
                    pieces.forEach((part,i) => {
                        const index = line+i, offset = i ? 0 : start;
                        if (!marks.has(index)) marks.set(index, []);
                        marks.get(index).push({start:offset,end:offset+part.length,note,anchor,word:item.quote});
                    });
                    return;
                }
                const word = item.quote || item.word;
                if (segments[line]?.text.slice(start, start + word.length) !== word) return;
                if (!marks.has(line)) marks.set(line, []);
                marks.get(line).push({ start, end: start + word.length, note, anchor, word });
            };
            bookWords.filter(w => w.source === sourcePath).forEach(w => add(w, false));
            passageNotes.forEach(n => add(n, true));
            lines.forEach((line, i) => {
                if (passages.classList.contains('li-word-mode') && segments[i].words) {
                    const frag = document.createDocumentFragment();
                    let from = 0;
                    for (const [start, end, time] of segments[i].words) {
                        frag.append(segments[i].text.slice(from, start));
                        const word = document.createElement('span');
                        word.dataset.wordStart = time;
                        word.style.cursor = 'pointer';
                        word.textContent = segments[i].text.slice(start, end);
                        frag.append(word);
                        from = end;
                    }
                    frag.append(segments[i].text.slice(from));
                    line.replaceChildren(frag);
                    return;
                }
                const spans = marks.get(i) || [];
                const text = segments[i].text;
                const points = [...new Set([0, text.length, ...spans.flatMap(s => [s.start, s.end])])].sort((a,b) => a-b);
                const fragment = document.createDocumentFragment();
                for (let j = 1; j < points.length; j++) {
                    const start = points[j-1];
                    const part = text.slice(start, points[j]);
                    const active = spans.filter(s => s.start <= start && start < s.end);
                    if (!active.length) { fragment.append(part); continue; }
                    const mark = document.createElement('mark');
                    const owner = active.find(span => span.note) || active[0];
                    mark.dataset.anchor = owner.anchor;
                    mark.dataset.length = owner.word.length;
                    mark.className = owner.note ? 'li-saved-note' : 'listening-vocab-word';
                    mark.textContent = part;
                    fragment.append(mark);
                }
                line.replaceChildren(fragment);
            });
            paintQuestionMarks();
        }

        function textRange(scope, start, length) {
            const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
            let seen = 0;
            let startNode, startOffset, endNode, endOffset;
            const endAt = start + length;
            while (walker.nextNode()) {
                const node = walker.currentNode;
                const next = seen + node.length;
                if (!startNode && start < next) { startNode = node; startOffset = start - seen; }
                if (startNode && endAt <= next) { endNode = node; endOffset = endAt - seen; break; }
                seen = next;
            }
            if (!startNode || !endNode) return null;
            const range = document.createRange();
            range.setStart(startNode, startOffset);
            range.setEnd(endNode, endOffset);
            return range;
        }

        function paintQuestionMarks() {
            if (!window.CSS?.highlights || !window.Highlight) return;
            const words = [], notes = [];
            const place = (item, note) => {
                const anchor = String(anchorFor(item) || '');
                const match = anchor.match(/^q(\d+):(\d+)$/);
                if (!match) return;
                const scope = page.querySelector('[data-qscope="' + match[1] + '"]');
                const word = item.quote || item.word || '';
                const range = scope && textRange(scope, Number(match[2]), word.length);
                if (range) (note ? notes : words).push(range);
            };
            bookWords.filter(item => item.source === sourcePath).forEach(item => place(item, false));
            passageNotes.forEach(item => place(item, true));
            CSS.highlights.set('li-question-vocab', new Highlight(...words));
            CSS.highlights.set('li-question-notes', new Highlight(...notes));
        }

        page.addEventListener('click', event => {
            const selection = window.getSelection();
            if (!selection || !selection.isCollapsed || event.target.closest('button,input,textarea,select')) return;
            const mark = event.target.closest('mark[data-anchor]');
            let range;
            if (mark) {
                const [first, start, last, end] = mark.dataset.anchor.split(':').map(Number);
                const line = passages.querySelector('[data-line="' + first + '"]');
                if (!line) return;
                if (last === undefined) range = textRange(line, start, Number(mark.dataset.length));
                else {
                    const tail = passages.querySelector('[data-line="' + last + '"]');
                    range = textRange(line, start, line.textContent.length - start);
                    const finish = tail && textRange(tail, 0, end);
                    if (!range || !finish) return;
                    range.setEnd(finish.endContainer, finish.endOffset);
                }
            } else if (event.target.closest('[data-qscope]') && window.CSS?.highlights) {
                for (const name of ['li-question-notes','li-question-vocab']) {
                    range = Array.from(CSS.highlights.get(name) || []).find(saved =>
                        Array.from(saved.getClientRects()).some(r => event.clientX >= r.left && event.clientX < r.right &&
                            event.clientY >= r.top && event.clientY < r.bottom));
                    if (range) break;
                }
            }
            if (range) {
                selection.removeAllRanges();
                selection.addRange(range);
            }
        });

        function fillTranslations() {
            fetch('/assets/generated/listening-translations-reviewed.json?v=20261103-translations-33', { credentials: 'same-origin' }).then((response) => {
                if (!response.ok) throw Error('译文加载失败');
                return response.json();
            }).then((data) => {
                const map = new Map();
                (data.sentences || []).forEach((item) => {
                    if (item.en && item.zh) map.set(item.en, item.zh);
                });
                nodes.forEach((node, index) => {
                    node.querySelector('.li-zh').textContent = segments[index].zh || map.get(segments[index].text) || '暂无译文';
                });
            }).catch(() => {
                nodes.forEach((node, index) => {
                    node.querySelector('.li-zh').textContent = segments[index].zh || '译文暂时无法加载';
                });
            });
        }

        function seekTo(time) {
            restored = true;
            if (!audio.readyState) {
                pendingSeek = time;
                return;
            }
            regionLock = false;
            const end = Number.isFinite(audio.duration) ? audio.duration : time;
            audio.currentTime = Math.max(0, Math.min(end, time));
        }

        function play() {
            audio.play().catch(() => noteText('播放失败'));
        }

        function reachEnd() {
            if (regionLock || pointA === null || pointB === null) return;
            regionLock = true;
            audio.currentTime = pointA;
            play();
        }

        function activeIndex(time) {
            let fallback = -1;
            for (let i = 0; i < segments.length; i++) {
                const seg = segments[i];
                if (seg.start == null) continue;
                if (seg.start > time + 0.08) break;
                fallback = i;
            }
            if (fallback < 0) return -1;
            const current = segments[fallback];
            const next = segments.slice(fallback + 1).find((seg) => seg.start != null);
            if (current.end != null && time > current.end + 0.25 && (!next || time < next.start - 0.2)) return -1;
            return fallback;
        }

        function markSentence(time) {
            const index = activeIndex(time);
            if (index === currentIndex) return;
            currentIndex = index;
            nodes.forEach((node, i) => node.classList.toggle('is-current', i === index));
            if (index >= 0 && following && g.getSelection()?.isCollapsed !== false) nodes[index].scrollIntoView({ block: 'nearest' });
        }

        function paintTicks() {
            ticks.replaceChildren();
            const duration = audio.duration;
            if (!Number.isFinite(duration) || duration <= 0) return;
            const marks = segments.filter((seg) => seg.start != null);
            if (!marks.length || marks.length > 160) return;
            marks.forEach((seg) => {
                const tick = document.createElement('i');
                tick.style.left = (seg.start / duration * 100) + '%';
                ticks.append(tick);
            });
        }

        function update() {
            const duration = audio.duration;
            const known = Number.isFinite(duration) && duration > 0;
            page.querySelector('[data-time]').textContent = fmt(audio.currentTime) + ' / ' + fmt(duration);
            page.querySelector('[data-play]').textContent = audio.paused ? '播放' : '暂停';
            page.querySelector('[data-a]').textContent = pointA === null ? '设置 A' : 'A ' + fmt(pointA);
            page.querySelector('[data-b]').textContent = pointB === null ? '设置 B' : 'B ' + fmt(pointB);
            page.querySelector('[data-b]').disabled = pointA === null;
            page.querySelector('[data-clear]').hidden = pointA === null;
            if (!dragging && known) seek.value = String(Math.round(audio.currentTime / duration * SEEK_MAX));
            seek.disabled = !known;
            if (pointA === null || !known) region.hidden = true;
            else {
                const start = pointA / duration * 100;
                const end = (pointB === null ? pointA : pointB) / duration * 100;
                region.hidden = false;
                region.style.left = start + '%';
                region.style.width = Math.max(0.4, end - start) + '%';
            }
            markA.hidden = pointA === null || !known;
            markB.hidden = pointB === null || !known;
            if (!markA.hidden) markA.style.left = (pointA / duration * 100) + '%';
            if (!markB.hidden) markB.style.left = (pointB / duration * 100) + '%';
            if (!noted) note.textContent = '';
            if (known && audio.currentTime > 1 && Date.now() - lastSave > 2000) {
                lastSave = Date.now();
                storeSet(posKey, String(Math.floor(audio.currentTime)));
            }
            if (!dragging) markSentence(audio.currentTime);
        }

        function fillDict(result) {
            dict.querySelector('strong').textContent = result.found ? (result.term || result.requested) : (result.requested || '');
            dictBody.replaceChildren();
            if (!result.found) {
                const empty = document.createElement('p');
                empty.textContent = '本地词典暂未收录。';
                dictBody.append(empty);
                return;
            }
            (result.parts?.length ? result.parts : [result]).forEach((part) => {
                const meta = document.createElement('div');
                meta.className = 'li-dict-meta';
                meta.textContent = [part.term && part !== result ? part.term : '', part.phonetic ? '/' + part.phonetic + '/' : '', part.pos || ''].filter(Boolean).join(' · ');
                if (meta.textContent) dictBody.append(meta);
                if (part.zh) {
                    const zh = document.createElement('p');
                    zh.textContent = part.zh;
                    dictBody.append(zh);
                }
                if (part.en) {
                    const en = document.createElement('p');
                    en.className = 'is-en';
                    en.textContent = part.en;
                    dictBody.append(en);
                }
                if (part.example) {
                    const example = document.createElement('p'); example.className = 'is-en';
                    example.textContent = '例句：' + part.example; dictBody.append(example);
                }
            });
        }

        function placeDict(rect) {
            dict.hidden = false;
            const width = dict.offsetWidth || 320;
            const height = dict.offsetHeight || 160;
            const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
            const below = rect.bottom + 8;
            dict.style.left = left + 'px';
            dict.style.top = (below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 8) : below) + 'px';
        }

        page.querySelector('[data-play]').onclick = () => { if (audio.paused) play(); else audio.pause(); };
        page.querySelector('[data-back]').onclick = () => seekTo(Math.max(pointB === null ? 0 : (pointA ?? 0), audio.currentTime - STEP));
        page.querySelector('[data-forward]').onclick = () => seekTo(audio.currentTime + STEP);
        rateSelect.onchange = () => {
            rateIndex = Math.max(0, RATES.indexOf(Number(rateSelect.value)));
            storeSet('ielts-listening-intensive-rate', String(RATES[rateIndex]));
            audio.playbackRate = RATES[rateIndex];
        };
        page.querySelector('[data-a]').onclick = () => { pointA = audio.currentTime; pointB = null; regionLock = false; noteText(''); update(); };
        page.querySelector('[data-b]').onclick = () => {
            if (pointA === null || audio.currentTime <= pointA + 0.25) {
                noteText('B 要晚于 A');
                return;
            }
            pointB = audio.currentTime;
            noteText('');
            seekTo(pointA);
            update();
            play();
        };
        page.querySelector('[data-clear]').onclick = () => { pointA = pointB = null; regionLock = false; noteText(''); update(); };
        page.querySelector('[data-dict-close]').onclick = () => { dict.hidden = true; };
        seek.addEventListener('pointerdown', () => { dragging = true; });
        seek.addEventListener('input', () => {
            dragging = true;
            if (Number.isFinite(audio.duration)) page.querySelector('[data-time]').textContent = fmt(seek.value / SEEK_MAX * audio.duration) + ' / ' + fmt(audio.duration);
        });
        seek.addEventListener('change', () => {
            dragging = false;
            if (Number.isFinite(audio.duration)) seekTo(seek.value / SEEK_MAX * audio.duration);
        });
        audio.addEventListener('timeupdate', () => {
            if (pointB !== null && audio.currentTime >= pointB - 0.05) reachEnd();
            update();
        });
        audio.addEventListener('seeked', () => { regionLock = false; update(); });
        audio.addEventListener('play', update);
        audio.addEventListener('pause', update);
        audio.addEventListener('loadedmetadata', () => {
            paintTicks();
            if (pendingSeek !== null) {
                seekTo(pendingSeek);
                pendingSeek = null;
            } else if (!restored) {
                restored = true;
                const saved = Number(storeGet(posKey));
                if (saved > 2 && saved < audio.duration - 1) audio.currentTime = saved;
            }
            update();
        });
        audio.addEventListener('ended', () => { if (pointB !== null) reachEnd(); else update(); });
        audio.addEventListener('error', () => {
            if (data.indexedAudio && audio.getAttribute('src') === data.indexedAudio) {
                audio.src = data.audio;
                audio.load();
            } else noteText('音频加载失败');
        });
        document.addEventListener('keydown', (event) => {
            if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
            if (event.key === 'Escape') {
                if (!book.hidden) { setBookOpen(false); return; }
                if (!dict.hidden) { dict.hidden = true; return; }
                if (pointA !== null) page.querySelector('[data-clear]').click();
                return;
            }
            const tag = document.activeElement?.tagName;
            const type = document.activeElement?.getAttribute('type');
            if (tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A') return;
            if (tag === 'INPUT' && type !== 'range') return;
            if (event.key === ' ') { event.preventDefault(); page.querySelector('[data-play]').click(); }
            else if (event.key === 'ArrowLeft') { event.preventDefault(); seekTo(Math.max(pointB === null ? 0 : (pointA ?? 0), audio.currentTime - (event.shiftKey ? 10 : STEP))); }
            else if (event.key === 'ArrowRight') { event.preventDefault(); seekTo(audio.currentTime + (event.shiftKey ? 10 : STEP)); }
            else if (event.key === 'a' || event.key === 'A') page.querySelector('[data-a]').click();
            else if (event.key === 'b' || event.key === 'B') page.querySelector('[data-b]').click();
            else if (event.key === '[') { rateIndex = Math.max(0, rateIndex - 1); rateSelect.value = String(RATES[rateIndex]); rateSelect.onchange(); }
            else if (event.key === ']') { rateIndex = Math.min(RATES.length - 1, rateIndex + 1); rateSelect.value = String(RATES[rateIndex]); rateSelect.onchange(); }
        });
        document.addEventListener('selectionchange', () => {
            clearTimeout(selectTimer);
            if (passages.classList.contains('li-word-mode')) { dict.hidden = true; return; }
            selectTimer = setTimeout(async () => {
                const selection = g.getSelection();
                if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
                const range = selection.getRangeAt(0);
                const question = range.startContainer.parentElement?.closest('[data-qscope]');
                const inQuestion = question && page.querySelector('#reader-answer-panel')?.contains(question) && question.contains(range.endContainer);
                const line = range.startContainer.parentElement?.closest('.li-en');
                const lastLine = range.endContainer.parentElement?.closest('.li-en');
                const inLine = line && lastLine && passages.contains(line) && passages.contains(lastLine);
                if (!inQuestion && !inLine) return;
                const prefix = range.cloneRange();
                prefix.selectNodeContents(inQuestion ? question : line);
                prefix.setEnd(range.startContainer, range.startOffset);
                const raw = range.toString();
                let start = prefix.toString().length + raw.length - raw.trimStart().length;
                let term = raw.trim();
                const multi = inLine && line !== lastLine;
                selectedAnchor = inQuestion ? 'q' + question.dataset.qscope + ':' + start : line.dataset.line + ':' + start;
                if (multi) {
                    const first = Number(line.dataset.line), last = Number(lastLine.dataset.line);
                    const tail = range.cloneRange();
                    tail.selectNodeContents(lastLine);
                    tail.setEnd(range.endContainer, range.endOffset);
                    const end = tail.toString().trimEnd().length;
                    const parts = segments.slice(first,last+1).map((seg,i) => i === 0 ? seg.text.slice(start) : first+i === last ? seg.text.slice(0,end) : seg.text);
                    term = parts.join('\n').trim();
                    selectedAnchor += ':' + last + ':' + end;
                }
                if (!term || term.length > 4000) return;
                const wordLike = !multi && term.length <= 80 && /[A-Za-z]/.test(term);
                selectedWord = term;
                selectedContext = (inQuestion ? question : line).textContent || '';
                const noteForm = page.querySelector('[data-dict-note-form]');
                if (document.activeElement !== page.querySelector('[data-dict-note-input]')) noteForm.hidden = true;
                page.querySelector('[data-dict-save]').hidden = !wordLike;
                refreshSaveButton();
                renderDictNotes();
                if (!bookLoaded) bookRequest().then(refreshSaveButton).catch(() => {});
                const id = ++dictSeq;
                const rect = range.getBoundingClientRect();
                const heading = dict.querySelector('strong');
                heading.textContent = term;
                heading.title = term;
                dictBody.replaceChildren();
                if (!wordLike) {
                    const hint = document.createElement('p');
                    hint.textContent = '选中文字可添加笔记';
                    dictBody.append(hint);
                    placeDict(rect);
                    return;
                }
                const pending = document.createElement('p');
                pending.textContent = '查询中…';
                dictBody.append(pending);
                placeDict(rect);
                try {
                    const service = await dictionary();
                    if (id !== dictSeq) return;
                    fillDict(service.lookup(term));
                    placeDict(rect);
                } catch (error) {
                    if (id !== dictSeq) return;
                    dictBody.replaceChildren();
                    const fail = document.createElement('p');
                    fail.textContent = error.message;
                    dictBody.append(fail);
                }
            }, 180);
        });
        document.addEventListener('mousedown', (event) => {
            if (!dict.hidden && !dict.contains(event.target)) dict.hidden = true;
        });

        function showWordListenTip() {
            const key = 'ielts-listening-word-listen-tip-v1';
            try { if (localStorage.getItem(key) === '1') return; localStorage.setItem(key, '1'); } catch (_) { return; }
            const layer = document.createElement('div');
            layer.className = 'li-glass-layer';
            layer.innerHTML = '<div class="li-glass-dialog" role="dialog" aria-modal="true" aria-labelledby="li-word-tip-title"><h2 id="li-word-tip-title">逐词点听</h2><p>现在点原文里的词只会从那里播放，不会打开词典。退出逐词点听后，划词查词会恢复。</p><div class="li-glass-actions"><button type="button" data-tip-close>知道了</button></div></div>';
            page.append(layer);
            const close = () => layer.remove();
            layer.querySelector('[data-tip-close]').onclick = close;
            layer.querySelector('[data-tip-close]').focus();
        }

        function showFirstVisitGuide() {
            if (!window.IELTS_ACCOUNT || window.IELTS_ACCOUNT.listeningTimelineGuide !== true) return;
            const key = 'ielts-listening-intensive-guide-v1';
            try { if (localStorage.getItem(key) === '1') return; } catch (_) { return; }
            const remember = () => { try { localStorage.setItem(key, '1'); } catch (_) {} };
            const wordButton = page.querySelector('[data-word-listen]');
            const layer = document.createElement('div');
            layer.className = 'li-glass-layer';
            const dialog = document.createElement('div');
            dialog.className = 'li-glass-dialog';
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('aria-modal', 'true');
            dialog.setAttribute('aria-labelledby', 'li-guide-title');
            dialog.innerHTML = '<h2 id="li-guide-title">精听时间轴已修复</h2><p>原文时间轴已经和音频对齐。底部的「逐词点听」打开后，点原文里的词，就会从那个词开始播放。</p><div class="li-glass-actions"><button type="button" data-guide-skip>知道了</button><button type="button" data-guide-start>查看指引</button></div>';
            layer.append(dialog);
            page.append(layer);
            dialog.querySelector('[data-guide-start]').focus();
            const close = () => { remember(); layer.remove(); window.removeEventListener('resize', place); };
            dialog.querySelector('[data-guide-skip]').onclick = close;
            let step = 0;
            let steps = [];
            const ring = document.createElement('div');
            ring.className = 'li-glass-ring';
            const card = document.createElement('div');
            card.className = 'li-glass-card';
            card.setAttribute('role', 'dialog');
            card.setAttribute('aria-modal', 'true');
            card.innerHTML = '<strong></strong><p></p><div class="li-glass-actions"><button type="button" data-guide-skip>跳过</button><button type="button" data-guide-next>下一步</button></div>';
            function restoreWordMode() {
                if (!wordButton || wordButton.getAttribute('aria-pressed') !== 'true') return;
                wordButton.setAttribute('aria-pressed', 'false');
                wordButton.textContent = '逐词点听';
                passages.classList.remove('li-word-mode');
                paintVocab();
            }
            function place() {
                const current = steps[step];
                if (!current?.target?.isConnected) return;
                current.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                const rect = current.target.getBoundingClientRect();
                const pad = 6;
                ring.style.left = Math.max(0, rect.left - pad) + 'px';
                ring.style.top = Math.max(0, rect.top - pad) + 'px';
                ring.style.width = rect.width + pad * 2 + 'px';
                ring.style.height = rect.height + pad * 2 + 'px';
                const cardWidth = Math.min(320, window.innerWidth - 24);
                card.style.width = cardWidth + 'px';
                card.style.left = '12px';
                card.style.top = '12px';
                const cardRect = card.getBoundingClientRect();
                const gap = 16;
                let top = rect.top - cardRect.height - gap;
                if (top < 12) top = rect.bottom + gap;
                if (top + cardRect.height > window.innerHeight - 8) top = 12;
                let left = Math.max(12, Math.min(rect.left, window.innerWidth - cardWidth - 12));
                card.style.top = top + 'px';
                card.style.left = left + 'px';
                const placed = card.getBoundingClientRect();
                const overlaps = placed.bottom > rect.top - 8 && placed.top < rect.bottom + 8 && placed.right > rect.left - 8 && placed.left < rect.right + 8;
                if (overlaps) {
                    card.style.top = '12px';
                    card.style.left = '12px';
                }
            }
            function showStep() {
                const current = steps[step];
                card.querySelector('strong').textContent = current.title;
                card.querySelector('p').textContent = current.text;
                const next = card.querySelector('[data-guide-next]');
                next.textContent = step === steps.length - 1 ? '完成' : '下一步';
                place();
            }
            dialog.querySelector('[data-guide-start]').onclick = () => {
                const cue = passages.querySelector('.li-line-play');
                steps = wordButton ? [
                    { title: '逐词点听', text: '点底部这个按钮后，原文里的词可以单独点。', target: wordButton },
                    { title: '从词开始播放', text: '点一个词，播放会从这里开始。', target: null, prepare() {
                        wordButton.setAttribute('aria-pressed', 'true');
                        wordButton.textContent = '退出逐词点听';
                        passages.classList.add('li-word-mode');
                        paintVocab();
                        this.target = passages.querySelector('[data-word-start]');
                    } }
                ] : (cue ? [{ title: '时间轴', text: '句首时间已经和音频对齐，点这里从这一句播放。', target: cue }] : []);
                if (!steps.length) { close(); return; }
                dialog.remove();
                layer.classList.add('is-guide');
                layer.append(ring, card);
                steps[0].prepare?.();
                showStep();
                window.addEventListener('resize', place);
                page.querySelector('.li-scroll')?.addEventListener('scroll', place, { passive: true });
            };
            card.querySelector('[data-guide-skip]').onclick = () => { restoreWordMode(); close(); };
            card.querySelector('[data-guide-next]').onclick = () => {
                if (step >= steps.length - 1) { restoreWordMode(); close(); return; }
                step += 1;
                steps[step].prepare?.();
                if (!steps[step].target) { restoreWordMode(); close(); return; }
                showStep();
            };
        }

        buildScript();
        showFirstVisitGuide();
        bookRequest().then(paintVocab).catch(() => {});
        noteRequest().catch(() => {});
        update();
    }

    g.ListeningIntensive = { extract, start };
})(window);
