(function initListeningUnifiedWrapper(global) {
    'use strict';
    var diagnostics;
    var frameDiagnostics;
    var bridgeDeadline;
    var sourceDeadline;
    var transcriptDictionaryPending;
    try { diagnostics = global.AppPracticeDiagnostics?.create('listening'); } catch (_) { }

    function resolveBridgeScriptUrl() {
        var doc = global.document;
        var currentScriptSrc = doc && doc.currentScript && doc.currentScript.src;
        try {
            if (currentScriptSrc) {
                var currentScriptUrl = new URL(currentScriptSrc, global.location.href);
                if (/\/listening-wrapper\.bundle\.js$/i.test(currentScriptUrl.pathname)) {
                    return new URL('listening-record-bridge.bundle.js', currentScriptUrl).href;
                }
                if (/\/listeningUnifiedWrapper\.js$/i.test(currentScriptUrl.pathname)) {
                    return new URL('bundles/listening-record-bridge.bundle.js', currentScriptUrl).href;
                }
            }
            return new URL('../../../js/bundles/listening-record-bridge.bundle.js', global.location.href).href;
        } catch (_) {
            return '../../../js/bundles/listening-record-bridge.bundle.js';
        }
    }

    var BRIDGE_SCRIPT_URL = resolveBridgeScriptUrl();
    var ADAPTER_STYLE_ID = 'listening-unified-wrapper-adapter-style';
    var TIMER_INTERVAL_MS = 1000;
    var CANDIDATE_CODE_PATTERN = /^\d{6}$/;
    var candidateCodeCache = { mode: 'auto', customCode: '' };
    var state = {
        examId: '',
        sourceUrl: '',
        sessionId: '',
        suiteSessionId: '',
        startTime: Date.now(),
        pausedAtMs: null,
        pausedOffsetMs: 0,
        running: true,
        expiryHandled: false,
        bridgeInjected: false,
        bridgeReady: false,
        pendingMessages: [],
        parentWindow: global.opener || (global.parent && global.parent !== global ? global.parent : null),
        expectedParentOrigin: '',
        parentOrigin: '',
        parentOriginIsOpaque: false,
        windowSessionToken: '',
        timerInterval: null,
        lastTimerText: ''
    };

    function sameOrigin() {
        return global.location && global.location.origin && global.location.origin !== 'null'
            ? global.location.origin
            : (global.location && global.location.protocol === 'file:' ? '*' : '');
    }

    try {
        if (global.document && global.document.referrer) {
            var referrerUrl = new URL(global.document.referrer, global.location.href);
            state.expectedParentOrigin = referrerUrl.origin && referrerUrl.origin !== 'null'
                ? referrerUrl.origin
                : '';
        }
    } catch (_) { }

    function normalizeSafeId(value, fallback) {
        var text = String(value || '').trim();
        return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,180}$/.test(text) ? text : fallback;
    }

    function getRoot() {
        return global.document.getElementById('listening-wrapper-root');
    }

    function getFrame() {
        return global.document.getElementById('listening-practice-frame');
    }

    function getFrameWindow() {
        var frame = getFrame();
        return frame && frame.contentWindow ? frame.contentWindow : null;
    }

    function getFrameDocument() {
        var frame = getFrame();
        try {
            return frame && frame.contentDocument ? frame.contentDocument : null;
        } catch (_) {
            return null;
        }
    }

    function setStatus(message, hidden) {
        var status = global.document.getElementById('listening-wrapper-status');
        if (!status) return;
        status.textContent = message || '';
        status.hidden = Boolean(hidden);
    }

    function resolveSourceUrl(rawSourceUrl) {
        try {
            var parsed = new URL(String(rawSourceUrl || ''), global.location.href);
            if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === global.location.origin) {
                if (state.examId) {
                    parsed.searchParams.set('examId', state.examId);
                }
                return parsed.href;
            }
        } catch (_) { }
        return '';
    }

    function readLaunchConfig() {
        try {
            var params = new URLSearchParams(global.location.search || '');
            return {
                examId: params.get('examId') || '',
                sourceUrl: params.get('sourceUrl') || params.get('source') || ''
            };
        } catch (_) {
            return { examId: '', sourceUrl: '' };
        }
    }

    function updateClockPause(running) {
        var nextRunning = running !== false;
        var now = Date.now();
        if (!nextRunning && state.running) {
            state.pausedAtMs = now;
        }
        if (nextRunning && !state.running && Number.isFinite(state.pausedAtMs)) {
            state.pausedOffsetMs += Math.max(0, now - state.pausedAtMs);
            state.pausedAtMs = null;
        }
        state.running = nextRunning;
    }

    function elapsedSeconds() {
        var end = state.running ? Date.now() : (Number.isFinite(state.pausedAtMs) ? state.pausedAtMs : Date.now());
        return Math.max(0, Math.floor((end - state.startTime - Math.max(0, state.pausedOffsetMs || 0)) / 1000));
    }

    function formatSeconds(totalSeconds) {
        var safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
        var minutes = String(Math.floor(safe / 60)).padStart(2, '0');
        var seconds = String(safe % 60).padStart(2, '0');
        return minutes + ':' + seconds;
    }

    function hashCandidateCode(sourceId) {
        var source = String(sourceId || '');
        var hash = 0;
        for (var index = 0; index < source.length; index += 1) {
            hash = ((hash << 5) - hash) + source.charCodeAt(index);
            hash |= 0;
        }
        return String(Math.abs(hash) % 900000 + 100000);
    }

    function readCandidateCodePreferences() {
        return Object.assign({}, candidateCodeCache);
    }

    async function loadCandidateCodePreferences() {
        await global.AppData.ready;
        var stored = await global.AppData.preferences.getCandidateCode();
        var mode = stored && stored.mode === 'custom' ? 'custom' : 'auto';
        var customCode = stored && typeof stored.customCode === 'string' ? stored.customCode.replace(/\D/g, '').slice(0, 6) : '';
        candidateCodeCache = { mode: mode, customCode: CANDIDATE_CODE_PATTERN.test(customCode) ? customCode : '' };
    }

    function resolveCandidateCode() {
        var preferences = readCandidateCodePreferences();
        if (preferences.mode === 'custom' && preferences.customCode) {
            return preferences.customCode;
        }
        return hashCandidateCode([
            state.sessionId,
            state.suiteSessionId,
            state.examId,
            state.sourceUrl
        ].filter(Boolean).join(':') || 'listening-practice');
    }

    function syncCandidateCode(doc) {
        var candidateId = doc && doc.getElementById('candidate-id');
        if (!candidateId) return;
        candidateId.textContent = resolveCandidateCode();
        candidateId.hidden = false;
    }

    function ensureWrapperTimer(doc) {
        var timer = doc && doc.getElementById('timer');
        if (!timer) return null;
        if (timer.dataset.wrapperTimer === 'true') {
            attachTimerMutationGuard(timer);
            return timer;
        }
        var stableTimer = timer.cloneNode(false);
        stableTimer.id = 'timer';
        stableTimer.className = timer.className || '';
        stableTimer.textContent = state.lastTimerText || timer.textContent || '00:00';
        stableTimer.title = 'Click to pause or resume';
        stableTimer.dataset.wrapperTimer = 'true';
        timer.removeAttribute('id');
        timer.hidden = true;
        timer.setAttribute('aria-hidden', 'true');
        timer.classList.add('listening-wrapper-hidden-control');
        if (timer.parentNode) {
            timer.parentNode.insertBefore(stableTimer, timer.nextSibling);
        }
        attachTimerMutationGuard(stableTimer);
        return stableTimer;
    }

    function attachTimerMutationGuard(timer) {
        if (!timer || timer.dataset.wrapperTimerGuard === 'true' || typeof global.MutationObserver !== 'function') {
            return;
        }
        timer.dataset.wrapperTimerGuard = 'true';
        var restoring = false;
        var observer = new global.MutationObserver(function restoreTimerText() {
            if (restoring || !state.lastTimerText || timer.textContent === state.lastTimerText) {
                return;
            }
            restoring = true;
            timer.textContent = state.lastTimerText;
            restoring = false;
        });
        observer.observe(timer, { childList: true, characterData: true, subtree: true });
    }

    function readTimerPreferences() {
        var manager = global.PracticeTimerPreferences;
        if (manager && typeof manager.read === 'function') {
            return manager.read('listening');
        }
        return {
            mode: 'elapsed',
            countdownMinutes: 60,
            limitEnabled: false,
            limitMinutes: 60,
            expiryAction: 'warn'
        };
    }

    function minutesToSeconds(value) {
        var manager = global.PracticeTimerPreferences;
        if (manager && typeof manager.minutesToSeconds === 'function') {
            return manager.minutesToSeconds(value);
        }
        var number = Number(value);
        var minutes = Number.isFinite(number) ? Math.min(240, Math.max(1, Math.round(number))) : 60;
        return minutes * 60;
    }

    function findFinishButton(doc) {
        return doc && (
            doc.getElementById('finish-btn')
            || doc.querySelector('[data-action="finish"], [data-action="submit"], .finish-btn, .submit-btn')
        );
    }

    function setLocked(doc, locked) {
        if (!doc || !doc.body) return;
        doc.body.classList.toggle('listening-timer-locked', Boolean(locked));
        Array.prototype.slice.call(doc.querySelectorAll('input, textarea, select')).forEach(function disableControl(control) {
            control.disabled = Boolean(locked);
        });
        Array.prototype.slice.call(doc.querySelectorAll('[draggable], .drag-item, .draggable-word')).forEach(function lockDrag(item) {
            if (locked) {
                if (!item.hasAttribute('data-listening-original-draggable')) {
                    item.setAttribute('data-listening-original-draggable', item.getAttribute('draggable') || '');
                }
                item.setAttribute('draggable', 'false');
            } else if (item.hasAttribute('data-listening-original-draggable')) {
                var original = item.getAttribute('data-listening-original-draggable');
                if (original) item.setAttribute('draggable', original); else item.removeAttribute('draggable');
                item.removeAttribute('data-listening-original-draggable');
            }
            item.classList.toggle('drag-item-locked', Boolean(locked));
        });
    }

    function handleExpired(doc, preferences) {
        if (state.expiryHandled) return;
        state.expiryHandled = true;
        if (preferences.expiryAction === 'auto-submit') {
            var button = findFinishButton(doc);
            if (button && typeof button.click === 'function') {
                button.click();
            }
            return;
        }
        if (preferences.expiryAction === 'lock') {
            setLocked(doc, true);
        }
    }

    function setActiveListeningPart(doc, partNumber) {
        updateListeningSubHeader(doc, partNumber);
        Array.prototype.slice.call(doc.querySelectorAll('.listening-part-nav-section'))
            .forEach(function syncPart(section) {
                var active = Number(section.dataset.part) === Number(partNumber);
                section.classList.toggle('active', active);
                var name = section.querySelector('.part-nav-name');
                if (name) {
                    name.classList.toggle('inactive', !active);
                }
            });
    }

    function getQuestionNumber(item) {
        var raw = item && (item.dataset.qnum || item.dataset.question || item.textContent);
        var match = String(raw || '').match(/\d{1,2}/);
        return match ? Number(match[0]) : 0;
    }

    function resolveQuestionPart(number) {
        if (number >= 31) return 4;
        if (number >= 21) return 3;
        if (number >= 11) return 2;
        return 1;
    }

    function partQuestionRange(partNumber) {
        var part = Math.min(4, Math.max(1, Number(partNumber) || 1));
        var start = ((part - 1) * 10) + 1;
        return { start: start, end: start + 9 };
    }

    function resolveDefaultListeningPart() {
        var source = [state.examId, state.sourceUrl].join(' ').toLowerCase();
        var match = source.match(/(?:^|[^a-z0-9])(?:p|part)[-_ ]?([1-4])(?:[^a-z0-9]|$)/i);
        return match ? Number(match[1]) : 1;
    }

    function updateListeningSubHeader(doc, partNumber) {
        var part = Math.min(4, Math.max(1, Number(partNumber) || 1));
        var range = partQuestionRange(part);
        var partEl = doc.getElementById('sub-header-part');
        var instructionEl = doc.getElementById('sub-header-instruction');
        if (partEl) {
            partEl.textContent = 'Part ' + part;
        }
        if (instructionEl) {
            instructionEl.textContent = 'Listen the recording and answer questions ' + range.start + '-' + range.end + '.';
        }
    }

    function ensureSubHeader(doc) {
        var subHeader = doc.getElementById('listening-sub-header-bar');
        if (!subHeader) {
            var header = doc.querySelector('.header');
            if (!header || !header.parentNode) return;
            subHeader = doc.createElement('div');
            subHeader.id = 'listening-sub-header-bar';
            subHeader.className = 'sub-header-bar listening-sub-header-bar';
            subHeader.innerHTML = '<div id="sub-header-part">Part 1</div><div id="sub-header-instruction">Listen the recording and answer questions 1-10.</div>';
            header.parentNode.insertBefore(subHeader, header.nextSibling);
        }
        updateListeningSubHeader(doc, resolveDefaultListeningPart());
    }

    function ensureHeaderLayout(doc) {
        var header = doc.querySelector('.header');
        if (!header) {
            return;
        }
        if (header.dataset.wrapperHeaderReady === 'true') {
            var existingTimer = ensureWrapperTimer(doc);
            var existingDetails = header.querySelector('.candidate-details');
            if (existingTimer && existingDetails && existingTimer.parentNode !== existingDetails) {
                existingDetails.appendChild(existingTimer);
            }
            syncCandidateCode(doc);
            return;
        }
        header.dataset.wrapperHeaderReady = 'true';
        var title = header.querySelector('h1');
        var controls = header.querySelector('.header-controls') || doc.createElement('div');
        var timer = ensureWrapperTimer(doc);

        var left = doc.createElement('div');
        left.className = 'header-left listening-header-left';
        var brand = doc.createElement('div');
        brand.className = 'ielts-brand';
        brand.textContent = 'IELTS';
        var details = doc.createElement('div');
        details.className = 'candidate-details';
        var candidateId = doc.getElementById('candidate-id') || doc.createElement('div');
        candidateId.id = 'candidate-id';
        candidateId.className = 'candidate-id';
        candidateId.hidden = false;
        details.appendChild(candidateId);
        if (timer) {
            timer.title = 'Click to pause or resume';
            details.appendChild(timer);
        }
        if (title) {
            var hiddenTitle = doc.createElement('div');
            hiddenTitle.className = 'listening-title-hidden';
            title.classList.add('listening-header-title');
            hiddenTitle.appendChild(title);
            left.appendChild(hiddenTitle);
        }
        left.appendChild(brand);
        left.appendChild(details);

        controls.classList.add('header-controls');
        controls.classList.add('header-right');
        var settingsButton = doc.getElementById('settings-btn');
        if (settingsButton) {
            settingsButton.classList.add('header-btn');
            settingsButton.setAttribute('type', 'button');
            settingsButton.setAttribute('aria-label', 'Settings');
            settingsButton.title = 'Settings';
            settingsButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>';
        }

        header.textContent = '';
        header.appendChild(left);
        header.appendChild(controls);
        syncCandidateCode(doc);
    }

    function ensureSettingsActions(doc) {
        var panel = doc.getElementById('settings-panel');
        if (!panel) return;
        var saveButton = doc.getElementById('save-btn');
        var transcriptButton = doc.getElementById('toggle-transcript-btn');
        if (saveButton) {
            saveButton.hidden = true;
            saveButton.setAttribute('aria-hidden', 'true');
            saveButton.setAttribute('tabindex', '-1');
            saveButton.classList.add('listening-wrapper-hidden-control');
            saveButton.classList.remove('settings-option', 'listening-menu-action', 'nav-action-btn');
            saveButton.style.display = 'none';
        }
        if (!transcriptButton) return;

        var actionGroup = panel.querySelector('.listening-wrapper-actions');
        if (!actionGroup) {
            actionGroup = doc.createElement('div');
            actionGroup.className = 'settings-section listening-wrapper-actions';
            actionGroup.innerHTML = '<h3 class="settings-title">Actions</h3><div class="settings-options listening-wrapper-action-options"></div>';
            panel.appendChild(actionGroup);
        }
        var options = actionGroup.querySelector('.listening-wrapper-action-options') || actionGroup;
        if (transcriptButton) {
            transcriptButton.hidden = false;
            transcriptButton.classList.add('settings-option', 'listening-menu-action');
            transcriptButton.textContent = 'Transcript';
            options.appendChild(transcriptButton);
        }
    }

    function loadTranscriptDictionary() {
        if (global.DictionaryService) return Promise.resolve(global.DictionaryService);
        if (!transcriptDictionaryPending) {
            transcriptDictionaryPending = (async function () {
                var resources = [
                    ['/assets/wordlists/ielts_core.bundle.js', function () { return !!global.__EMBEDDED_WORDLISTS__?.ielts_core; }],
                    ['/assets/wordlists/ecdict_reading.bundle.js', function () { return !!global.__LOCAL_DICTIONARIES__?.ecdict; }],
                    ['/js/bundles/dictionary.bundle.js', function () { return !!global.DictionaryService; }]
                ];
                for (var i = 0; i < resources.length; i++) {
                    if (resources[i][1]()) continue;
                    await new Promise(function (resolve, reject) {
                        var script = global.document.createElement('script');
                        script.src = resources[i][0];
                        script.onload = resolve;
                        script.onerror = function () { script.remove(); reject(new Error('词典加载失败')); };
                        global.document.head.appendChild(script);
                    });
                }
                return global.DictionaryService;
            })().catch(function (error) { transcriptDictionaryPending = null; throw error; });
        }
        return transcriptDictionaryPending;
    }

    function literalArray(source, start) {
        var out = '', depth = 0;
        for (var i = start; i < source.length; i++) {
            var ch = source[i];
            if (source.slice(i, i + 2) === '//') { i = source.indexOf('\n', i); if (i < 0) return null; continue; }
            if (source.slice(i, i + 2) === '/*') { i = source.indexOf('*/', i + 2) + 1; if (!i) return null; continue; }
            if (ch === '"' || ch === "'" || ch === '`') {
                var value = '', closed = false, quote = ch;
                while (++i < source.length) {
                    if (source[i] === quote) { closed = true; break; }
                    if (source[i] === '\\') { var escaped = source[++i]; value += ({ n: '\n', r: '\r', t: '\t' }[escaped] || escaped || ''); }
                    else value += source[i];
                }
                if (!closed || value.indexOf('${') !== -1) return null;
                out += JSON.stringify(value);
                continue;
            }
            out += ch;
            if (ch === '[') depth++;
            if (ch === ']' && !--depth) { try { return JSON.parse(out.replace(/,\s*\]/g, ']')); } catch (_) { return null; } }
        }
        return null;
    }

    function clockSeconds(value) {
        var text = String(value == null ? '' : value).trim();
        if (!text) return null;
        if (/^\d+(?:\.\d+)?$/.test(text)) { var plain = Number(text); return plain >= 0 && plain < 20000 ? plain : null; }
        var parts = text.split(':');
        if ((parts.length !== 2 && parts.length !== 3) || parts.some(function (part) { return !/^\d+(?:\.\d+)?$/.test(part); })) return null;
        var nums = parts.map(Number);
        var seconds = nums.length === 2 ? nums[0] * 60 + nums[1] : nums[0] * 3600 + nums[1] * 60 + nums[2];
        return seconds >= 0 && seconds < 20000 ? seconds : null;
    }

    function transcriptCues(doc) {
        var cues = [];
        Array.prototype.forEach.call(doc.scripts || [], function (script) {
            if (cues.length) return;
            var text = script.textContent || '';
            var match = /(?:["']?(?:transcriptLines|rawTranscript|transcriptBlocks)["']?\s*:|(?:TRANSCRIPT_PARAGRAPHS|TRANS_RAW|FULL_TRANSCRIPT)\s*=)\s*\[/i.exec(text);
            if (!match) return;
            var rows = literalArray(text, match.index + match[0].length - 1);
            if (!rows) return;
            rows.forEach(function (row) {
                if (!Array.isArray(row) || typeof row[2] !== 'string') return;
                var start = clockSeconds(row[0]);
                var line = row[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
                if (start != null && line) cues.push({ start: start, text: line });
            });
        });
        return cues;
    }

    function highlightTerms(root, terms) {
        root.querySelectorAll('mark.listening-vocab-word').forEach(function (mark) {
            mark.replaceWith(mark.ownerDocument.createTextNode(mark.textContent));
        });
        root.normalize();
        if (!terms.length) return;
        var pattern = terms.slice().sort(function (a, b) { return b.length - a.length; })
            .map(function (term) { return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'); }).join('|');
        var re = new RegExp('(^|[^A-Za-z])(' + pattern + ')(?![A-Za-z])', 'gi');
        var walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode: function (node) {
                var parent = node.parentElement;
                if (!node.nodeValue || !/[A-Za-z]/.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
                if (parent && parent.closest('button,script,style,mark.listening-vocab-word')) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        var nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        nodes.forEach(function (node) {
            var text = node.nodeValue;
            re.lastIndex = 0;
            if (!re.test(text)) return;
            re.lastIndex = 0;
            var frag = node.ownerDocument.createDocumentFragment();
            var last = 0, match;
            while ((match = re.exec(text))) {
                var start = match.index + match[1].length;
                if (start > last) frag.append(node.ownerDocument.createTextNode(text.slice(last, start)));
                var mark = node.ownerDocument.createElement('mark');
                mark.className = 'listening-vocab-word';
                mark.textContent = match[2];
                frag.append(mark);
                last = start + match[2].length;
                if (re.lastIndex === match.index) re.lastIndex += 1;
            }
            if (last < text.length) frag.append(node.ownerDocument.createTextNode(text.slice(last)));
            node.replaceWith(frag);
        });
    }

    function installTranscriptReview(doc, content) {
        var style = doc.createElement('style');
        style.textContent = '#transcript-content mark.listening-vocab-word{background:#fff1a8;color:inherit;border-radius:2px;padding:0 1px}'
            + '#transcript-content .t-line.is-timed{cursor:pointer}#transcript-content .t-line.is-timed:hover{background:#f3f7f4}';
        (doc.head || doc.documentElement).appendChild(style);
        var words = [];
        var cues = [];
        function cueText(value) {
            return String(value || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
        }
        function transcriptLines() {
            var marked = content.querySelectorAll('.t-line');
            var nodes = marked.length ? marked : content.querySelectorAll('p');
            return Array.prototype.filter.call(nodes, function (line) {
                return cueText(line.textContent) && !line.closest('button,h4');
            });
        }
        function visibleAudio() {
            var list = Array.prototype.slice.call(doc.querySelectorAll('audio'));
            return list.find(function (item) {
                var page = item.closest('.test-page');
                return !page || doc.defaultView.getComputedStyle(page).display !== 'none';
            }) || list[0];
        }
        function useIndexedAudio(path) {
            if (!/^\/assets\/generated\/listening-audio\/[a-f0-9]{64}\.m4a$/.test(path || '')) return;
            var audio = visibleAudio();
            if (!audio || audio.dataset.indexedAudio === path) return;
            var original = audio.getAttribute('src') || '';
            var time = audio.currentTime || 0;
            var playing = !audio.paused;
            var rate = audio.playbackRate || 1;
            audio.dataset.indexedAudio = path;
            audio.addEventListener('error', function restore() {
                if (audio.dataset.indexedAudio !== path) return;
                audio.removeEventListener('error', restore);
                delete audio.dataset.indexedAudio;
                if (original) audio.src = original;
            });
            audio.src = path;
            audio.playbackRate = rate;
            audio.addEventListener('loadedmetadata', function resume() {
                audio.removeEventListener('loadedmetadata', resume);
                if (time > 0.2 && time < audio.duration - 0.2) audio.currentTime = time;
                if (playing) audio.play().catch(function () {});
            });
        }
        var timelineUrl = new URL(state.sourceUrl, global.location.href);
        timelineUrl.pathname += '.words-v1.json';
        global.fetch(timelineUrl.href, {credentials: 'same-origin', cache: 'no-store'}).then(function (response) {
            if (!response.ok) throw Error('missing timeline');
            return response.json();
        }).then(function (timeline) {
            var rows = Array.isArray(timeline.rows) ? timeline.rows : [];
            var lines = transcriptLines();
            useIndexedAudio(timeline.indexedAudio);
            if (rows.length && rows.length === lines.length) {
                cues = rows.map(function (row, index) {
                    var words = row && row.words;
                    return words && words.length ? { start: words[0][2], text: cueText(lines[index].textContent), line: lines[index] } : null;
                }).filter(Boolean);
            } else {
                var timed = rows.filter(function (row) { return row && row.words && row.words.length; });
                cues = timed.length ? timed.map(function (row) {
                    return { start: row.words[0][2], text: cueText(row.text) };
                }) : transcriptCues(doc);
            }
        }).catch(function () { cues = transcriptCues(doc); }).then(bindSeek);
        var observer = new doc.defaultView.MutationObserver(function () { paint(); });
        function terms() {
            return Array.from(new Set(words.map(function (row) {
                return String(row.word || '').replace(/\s+/g, ' ').trim();
            }).filter(function (word) { return word.length > 1 && /[A-Za-z]/.test(word); })));
        }
        function bindSeek() {
            if (!cues.length) return;
            var lines = transcriptLines();
            Array.prototype.forEach.call(lines, function (line) {
                if (line.dataset.seekReady) return;
                var text = cueText(line.textContent);
                var direct = cues.filter(function (item) { return item.line === line; });
                var matches = direct.length ? direct : cues.filter(function (item) { return item.text === text; });
                if (!matches.length && text.length >= 16) matches = cues.filter(function (item) {
                    return item.text.length >= 16 && (text.includes(item.text) || item.text.includes(text));
                });
                var cue = matches.length === 1 && matches[0];
                if (!cue) return;
                line.classList.add('t-line');
                line.dataset.seekReady = '1';
                line.classList.add('is-timed');
                line.title = '播放这一句';
                line.addEventListener('click', function (event) {
                    if (event.target.closest('button,a,input,textarea,select')) return;
                    var selection = doc.defaultView.getSelection();
                    if (selection && !selection.isCollapsed && content.contains(selection.anchorNode)) return;
                    var audio = visibleAudio();
                    if (!audio) return;
                    audio.currentTime = cue.start;
                    audio.play().catch(function () {});
                });
            });
        }
        function paint() {
            observer.disconnect();
            highlightTerms(content, terms());
            bindSeek();
            observer.observe(content, { childList: true, subtree: true, characterData: true });
        }
        paint();
        global.fetch('/api/status', { credentials: 'same-origin' }).then(function (response) {
            if (!response.ok) throw new Error('login');
            return response.json();
        }).then(function (data) {
            var id = data.user && data.user.id;
            if (!id) throw new Error('login');
            return global.fetch('/api/listening-vocabulary', { credentials: 'same-origin', headers: { 'X-IELTS-User': id } });
        }).then(function (response) {
            if (!response.ok) throw new Error('vocab');
            return response.json();
        }).then(function (data) {
            words = data.words || [];
            paint();
        }).catch(function () {});
        return {
            add: function (word) { words.push({ word: word }); paint(); }
        };
    }

    function ensureTranscriptDictionary(doc) {
        var content = doc.getElementById('transcript-content');
        if (!content || doc.getElementById('listening-transcript-dictionary')) return;
        var style = doc.createElement('style');
        style.textContent = '#listening-transcript-dictionary{position:fixed;z-index:99999;width:min(330px,calc(100vw - 16px));max-height:55vh;overflow:auto;box-sizing:border-box;background:#fff;color:#24332c;border:1px solid #d8e0da;border-radius:9px;box-shadow:0 12px 32px #0003;padding:14px;font:14px/1.5 system-ui,"PingFang SC",sans-serif}#listening-transcript-dictionary[hidden]{display:none}#listening-transcript-dictionary header{display:flex;align-items:center;gap:8px}#listening-transcript-dictionary strong{font-size:18px;flex:1}#listening-transcript-dictionary p{margin:6px 0;white-space:pre-wrap}#listening-transcript-dictionary small{color:#577465}#listening-transcript-dictionary button{border:1px solid #cbd8cf;border-radius:6px;background:#f7faf8;color:#285e45;padding:5px 9px;cursor:pointer}#listening-transcript-dictionary .ltd-actions{display:flex;gap:8px;margin-top:12px}';
        (doc.head || doc.documentElement).appendChild(style);
        var popup = doc.createElement('aside');
        popup.id = 'listening-transcript-dictionary';
        popup.hidden = true;
        popup.setAttribute('role', 'dialog');
        popup.setAttribute('aria-label', '原文划词词典');
        popup.innerHTML = '<header><strong></strong><button type="button" data-close>关闭</button></header><div data-definition></div><div class="ltd-actions"><button type="button" data-save>收录到生词本</button></div>';
        doc.body.appendChild(popup);
        var definition = popup.querySelector('[data-definition]');
        var save = popup.querySelector('[data-save]');
        var selectedWord = '';
        var selectedContext = '';
        var selectionToken = 0;
        var selectionTimer;
        popup.querySelector('[data-close]').addEventListener('click', function () { popup.hidden = true; });
        function position(rect) {
            popup.hidden = false;
            var width = popup.offsetWidth;
            var height = popup.offsetHeight;
            popup.style.left = Math.max(8, Math.min(rect.left, doc.defaultView.innerWidth - width - 8)) + 'px';
            popup.style.top = Math.max(8, Math.min(rect.bottom + 8, doc.defaultView.innerHeight - height - 8)) + 'px';
        }
        function appendDefinition(value, className) {
            if (!value) return;
            var line = doc.createElement('p');
            if (className) line.className = className;
            line.textContent = value;
            definition.appendChild(line);
        }
        function lookupSelection() {
            var selection = doc.defaultView.getSelection();
            if (!selection || selection.isCollapsed || !content.contains(selection.anchorNode) || !content.contains(selection.focusNode)) return;
            var term = selection.toString().replace(/\s+/g, ' ').trim();
            if (!term || term.length > 80 || !/[A-Za-z]/.test(term)) return;
            var rect = selection.getRangeAt(0).getBoundingClientRect();
            selectedWord = term;
            selectedContext = selection.anchorNode.parentElement?.closest('.t-line,p')?.textContent?.trim().slice(0, 500) || '';
            popup.querySelector('strong').textContent = term;
            definition.textContent = '正在查词…';
            save.disabled = false;
            save.textContent = '收录到生词本';
            position(rect);
            var token = ++selectionToken;
            loadTranscriptDictionary().then(function (service) {
                if (token !== selectionToken || popup.hidden) return;
                var result = service.lookup(term);
                definition.replaceChildren();
                if (!result.found) { appendDefinition('本地词典暂未收录这个词。'); return; }
                (result.parts?.length ? result.parts : [result]).forEach(function (part) {
                    if (part.phonetic || part.pos) {
                        var meta = doc.createElement('small');
                        meta.textContent = [part.phonetic ? '/' + part.phonetic + '/' : '', part.pos || ''].filter(Boolean).join(' · ');
                        definition.appendChild(meta);
                    }
                    appendDefinition(part.zh);
                    appendDefinition(part.en);
                    if (part.example) appendDefinition('例句：' + part.example);
                });
                position(rect);
            }).catch(function () { if (token === selectionToken) definition.textContent = '词典加载失败，请重新划词重试。'; });
        }
        function scheduleSelection() {
            global.clearTimeout(selectionTimer);
            selectionTimer = global.setTimeout(lookupSelection, 90);
        }
        doc.addEventListener('pointerup', scheduleSelection);
        doc.addEventListener('touchend', scheduleSelection);
        doc.addEventListener('keyup', scheduleSelection);
        doc.addEventListener('selectionchange', scheduleSelection);
        doc.addEventListener('pointerdown', function (event) {
            if (!popup.hidden && !popup.contains(event.target)) popup.hidden = true;
        });
        save.addEventListener('click', async function () {
            if (!selectedWord) return;
            save.disabled = true;
            save.textContent = '保存中…';
            try {
                var statusResponse = await global.fetch('/api/status', { credentials: 'same-origin' });
                if (!statusResponse.ok) throw new Error('请先登录');
                var userId = (await statusResponse.json()).user?.id;
                if (!userId) throw new Error('请先登录');
                var audio = doc.querySelector('audio[src],audio source[src]');
                var source = new URL(audio?.getAttribute('src') || 'audio.mp3', state.sourceUrl).pathname;
                var response = await global.fetch('/api/listening-vocabulary', {
                    method: 'POST', credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'X-IELTS-User': userId },
                    body: JSON.stringify({ action: 'add', word: selectedWord, source: source,
                        title: doc.title || '听力原文', context: selectedContext })
                });
                if (!response.ok) throw new Error('保存失败');
                save.textContent = '已收录';
                if (content._vocabReview) content._vocabReview.add(selectedWord);
            } catch (error) {
                save.disabled = false;
                save.textContent = '重试收录';
                appendDefinition(error.message || '保存失败');
            }
        });
        content._vocabReview = installTranscriptReview(doc, content);
    }

    function normalizeSettingsPanel(doc) {
        var panel = doc.getElementById('settings-panel');
        if (!panel) return;
        Array.prototype.slice.call(panel.children).forEach(function normalizeSection(section) {
            if (section && section.nodeType === 1 && !section.classList.contains('listening-wrapper-actions')) {
                section.classList.add('settings-section');
            }
        });
        Array.prototype.slice.call(panel.querySelectorAll('.settings-title')).forEach(function normalizeTitle(title) {
            if (/front\s*size/i.test(title.textContent || '')) {
                title.textContent = 'Font size';
            }
        });
        Array.prototype.slice.call(panel.querySelectorAll('[data-size]')).forEach(function normalizeFontButton(button) {
            button.classList.add('settings-option');
            button.textContent = 'A';
            if (button.dataset.size === 'large') {
                button.style.fontSize = '1.1rem';
            } else if (button.dataset.size === 'xlarge') {
                button.style.fontSize = '1.25rem';
            } else {
                button.style.fontSize = '';
            }
        });
    }

    function ensureBottomActions(doc) {
        var bottom = doc.querySelector('.bottom-bar');
        if (!bottom) return;
        bottom.classList.add('practice-nav');
        bottom.classList.add('listening-practice-nav');
        var actions = bottom.querySelector('.bb-center') || doc.createElement('div');
        actions.classList.remove('bb-center');
        actions.classList.add('nav-controls-right');
        actions.classList.add('listening-nav-actions');
        var resetButton = doc.getElementById('clear-btn');
        var submitButton = doc.getElementById('finish-btn');
        var notesButton = doc.getElementById('toggle-notes-btn');
        if (resetButton) {
            resetButton.textContent = 'Reset';
            resetButton.classList.add('nav-action-btn');
            actions.appendChild(resetButton);
        }
        if (submitButton) {
            if (/^\s*finish\s*$/i.test(submitButton.textContent || '')) {
                submitButton.textContent = 'Submit';
            }
            submitButton.classList.add('nav-submit-rect-btn');
            actions.appendChild(submitButton);
        }
        if (notesButton) {
            notesButton.textContent = 'Notes';
            notesButton.classList.add('nav-action-btn');
            actions.appendChild(notesButton);
        }
        if (!actions.parentNode) {
            bottom.appendChild(actions);
        }
    }

    function syncQuestionColumnState(column, item) {
        if (!column || !item) return;
        var bar = column.querySelector('.q-bar-segment');
        var statuses = ['answered', 'correct', 'incorrect'];
        var status = '';
        var active = item.classList.contains('active') || item.classList.contains('current') || item.getAttribute('aria-current') === 'true';
        statuses.forEach(function detectStatus(candidate) {
            if (!status && item.classList.contains(candidate)) {
                status = candidate;
            }
        });
        column.classList.toggle('is-active', active);
        item.classList.toggle('active', active);
        statuses.forEach(function syncStatus(candidate) {
            if (bar) {
                bar.classList.toggle(candidate, status === candidate);
            }
            item.classList.toggle(candidate, status === candidate);
        });
        item.classList.add('q-item');
    }

    function ensureQuestionColumn(doc, item, partNumber) {
        var questionNumber = getQuestionNumber(item);
        var column = item.closest('.q-column.listening-question-column');
        if (!column) {
            column = doc.createElement('div');
            column.className = 'q-column listening-question-column';
            var parent = item.parentNode;
            if (parent) {
                parent.insertBefore(column, item);
            }
            var bar = doc.createElement('div');
            bar.className = 'q-bar-segment';
            column.appendChild(bar);
            column.appendChild(item);
        }
        column.dataset.questionId = String(questionNumber || item.dataset.questionId || item.dataset.qnum || item.textContent || '');
        column.dataset.part = 'p' + partNumber;
        item.dataset.questionId = column.dataset.questionId;
        item.setAttribute('type', item.getAttribute('type') || 'button');
        syncQuestionColumnState(column, item);
        return column;
    }

    function createPlaceholderQuestion(doc, questionNumber, partNumber) {
        var column = doc.createElement('div');
        column.className = 'q-column listening-question-column listening-placeholder-column';
        column.dataset.questionId = String(questionNumber);
        column.dataset.part = 'p' + partNumber;
        var bar = doc.createElement('div');
        bar.className = 'q-bar-segment';
        var button = doc.createElement('button');
        button.type = 'button';
        button.className = 'q-nav-item q-item disabled listening-placeholder-q';
        button.dataset.questionId = String(questionNumber);
        button.disabled = true;
        button.setAttribute('aria-disabled', 'true');
        button.textContent = String(questionNumber);
        column.appendChild(bar);
        column.appendChild(button);
        return column;
    }

    function removePlaceholderQuestions(nav) {
        Array.prototype.slice.call(nav.querySelectorAll('.listening-placeholder-column')).forEach(function removePlaceholder(column) {
            column.remove();
        });
    }

    function fillMissingPartQuestions(doc, nav) {
        for (var part = 1; part <= 4; part += 1) {
            var target = nav.querySelector('.listening-part-nav-section[data-part="' + part + '"] .part-nav-questions');
            if (!target) continue;
            var range = partQuestionRange(part);
            for (var questionNumber = range.start; questionNumber <= range.end; questionNumber += 1) {
                var exists = Array.prototype.slice.call(target.querySelectorAll('.q-nav-item:not(.listening-placeholder-q)')).some(function hasQuestion(item) {
                    return getQuestionNumber(item) === questionNumber;
                });
                if (!exists) {
                    target.appendChild(createPlaceholderQuestion(doc, questionNumber, part));
                }
            }
        }
    }

    // Builds the part-navigation DOM structure. Intended to run only when the
    // structure is missing or new question items appear (not on every timer
    // tick), so the per-tick hot path stays cheap.
    function buildPartNavigation(doc) {
        var nav = doc.getElementById('q-nav-container');
        if (!nav) return;
        nav.classList.add('listening-part-nav');
        removePlaceholderQuestions(nav);

        for (var part = 1; part <= 4; part += 1) {
            if (!nav.querySelector('.listening-part-nav-section[data-part="' + part + '"]')) {
                var section = doc.createElement('div');
                section.className = 'part-nav-section listening-part-nav-section';
                section.dataset.part = String(part);
                section.innerHTML = '<div class="part-nav-info"><div class="part-nav-name">Part ' + part + '</div><div class="part-nav-status">0 of 10</div></div><div class="part-nav-questions"></div>';
                nav.appendChild(section);
            }
        }

        Array.prototype.slice.call(nav.querySelectorAll('.q-nav-item')).forEach(function placeQuestion(item) {
            var questionNumber = getQuestionNumber(item);
            var partNumber = resolveQuestionPart(questionNumber);
            var target = nav.querySelector('.listening-part-nav-section[data-part="' + partNumber + '"] .part-nav-questions');
            var column = ensureQuestionColumn(doc, item, partNumber);
            if (target && column.parentNode !== target) {
                target.appendChild(column);
            }
            if (!item.dataset.wrapperPartBound) {
                item.dataset.wrapperPartBound = 'true';
                item.addEventListener('click', function activatePart() {
                    setActiveListeningPart(doc, partNumber);
                    Array.prototype.slice.call(nav.querySelectorAll('.q-nav-item')).forEach(function syncActiveQuestion(otherItem) {
                        otherItem.classList.toggle('active', otherItem === item);
                        syncQuestionColumnState(otherItem.closest('.q-column.listening-question-column'), otherItem);
                    });
                });
            }
        });
        fillMissingPartQuestions(doc, nav);
    }

    // Cheap per-tick refresh: answered counts + active part highlight only.
    // Rebuilds structure only when question items exist that are not yet placed
    // into navigation columns (e.g. iframe content loaded late, or dynamically
    // injected questions). Once placed, this path performs no DOM create/move.
    function updatePartNavigationStatus(doc) {
        var nav = doc.getElementById('q-nav-container');
        if (!nav) return;

        var items = nav.querySelectorAll('.q-nav-item');
        var unplaced = false;
        for (var i = 0; i < items.length; i += 1) {
            if (!items[i].closest('.q-column.listening-question-column')) {
                unplaced = true;
                break;
            }
        }
        if (unplaced) {
            buildPartNavigation(doc);
        }

        Array.prototype.slice.call(nav.querySelectorAll('.listening-part-nav-section'))
            .forEach(function updatePart(section) {
                var questions = Array.prototype.slice.call(section.querySelectorAll('.q-nav-item:not(.listening-placeholder-q)'));
                var answered = questions.filter(function isAnswered(item) {
                    return item.classList.contains('answered')
                        || item.classList.contains('correct')
                        || item.classList.contains('incorrect');
                }).length;
                var status = section.querySelector('.part-nav-status');
                if (status) {
                    status.textContent = answered + ' of ' + (questions.length || 10);
                }
                section.classList.toggle('is-empty', questions.length === 0);
            });

        var activeItem = nav.querySelector('.q-nav-item.active, .q-nav-item.current, .q-nav-item[aria-current="true"]');
        if (activeItem) {
            setActiveListeningPart(doc, resolveQuestionPart(getQuestionNumber(activeItem)));
        } else if (!nav.querySelector('.listening-part-nav-section.active')) {
            setActiveListeningPart(doc, resolveDefaultListeningPart());
        }
    }

    function ensureListeningLayout(doc) {
        ensureHeaderLayout(doc);
        ensureSubHeader(doc);
        normalizeSettingsPanel(doc);
        ensureSettingsActions(doc);
        ensureBottomActions(doc);
        buildPartNavigation(doc);
    }

    function updateTimerDisplay() {
        var doc = getFrameDocument();
        if (!doc) return;
        var timer = global.document.getElementById('ls-timer') || ensureWrapperTimer(doc);
        if (!timer) return;
        var preferences = readTimerPreferences();
        var elapsed = elapsedSeconds();
        var displaySeconds = elapsed;
        if (preferences.mode === 'countdown') {
            displaySeconds = Math.max(0, minutesToSeconds(preferences.countdownMinutes) - elapsed);
        }
        var limitExpired = preferences.limitEnabled && elapsed >= minutesToSeconds(preferences.limitMinutes);
        var countdownExpired = preferences.mode === 'countdown' && displaySeconds <= 0;
        var expired = Boolean(limitExpired || countdownExpired);
        var nextTimerText = formatSeconds(displaySeconds);
        if (timer.textContent !== nextTimerText) {
            timer.textContent = nextTimerText;
            state.lastTimerText = nextTimerText;
        }
        timer.classList.toggle('timer-expired', expired);
        timer.classList.toggle('paused', !state.running);
        timer.dataset.timerMode = preferences.mode;
        timer.dataset.expiryAction = preferences.expiryAction;
        if (expired) {
            handleExpired(doc, preferences);
        }
    }

    function ensureAdapterStyle(doc) {
        if (!doc || doc.getElementById(ADAPTER_STYLE_ID)) return;
        var style = doc.createElement('style');
        style.id = ADAPTER_STYLE_ID;
        style.textContent = [
            'body.listening-unified-ui { display: flex; flex-direction: column; height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; background: #f8fafc; padding-bottom: 0; font-family: "SF Pro Text", "PingFang SC", "Noto Sans SC", system-ui, sans-serif; }',
            'body.listening-unified-ui .shell { flex: 1 1 auto; height: auto; min-height: 0; overflow: auto; background: #f8fafc; }',
            'body.listening-unified-ui .header { display: flex !important; flex: 0 0 48px !important; align-items: center !important; justify-content: space-between !important; gap: 16px !important; height: 48px !important; min-height: 48px !important; max-height: 48px !important; padding: 0 20px !important; background: #ffffff !important; border-bottom: 1.5px solid #e2e8f0 !important; box-shadow: 0 1px 3px rgba(0,0,0,.02) !important; font-family: "SF Pro Text", "PingFang SC", "Noto Sans SC", system-ui, sans-serif !important; z-index: 1000; }',
            'body.listening-unified-ui .header-left, body.listening-unified-ui .listening-header-left { display: flex !important; align-items: center !important; gap: 16px !important; min-width: 0 !important; }',
            'body.listening-unified-ui .header-right, body.listening-unified-ui .header-controls { display: flex !important; align-items: center !important; gap: 14px !important; margin-left: auto !important; }',
            'body.listening-unified-ui .ielts-brand { color: #e31b23 !important; font-family: -apple-system, BlinkMacSystemFont, Arial, sans-serif !important; font-size: 20px !important; font-weight: 900 !important; letter-spacing: 0 !important; line-height: 1 !important; }',
            'body.listening-unified-ui .candidate-details { display: flex !important; flex-direction: column !important; justify-content: center !important; min-width: 0 !important; padding-left: 14px !important; border-left: 1.5px solid #e2e8f0 !important; font-family: "SF Pro Text", "PingFang SC", "Noto Sans SC", system-ui, sans-serif !important; line-height: 1.25 !important; }',
            'body.listening-unified-ui .candidate-id { max-width: min(34vw, 420px) !important; overflow: hidden !important; color: #1f2937 !important; font-family: "SF Pro Text", "PingFang SC", "Noto Sans SC", system-ui, sans-serif !important; font-size: 11px !important; font-variant-numeric: tabular-nums !important; font-weight: 700 !important; text-overflow: ellipsis !important; white-space: nowrap !important; }',
            'body.listening-unified-ui .listening-title-hidden { display: none !important; }',
            'body.listening-unified-ui .listening-header-title { display: none !important; }',
            'body.listening-unified-ui .header-icon, body.listening-unified-ui .listening-header-icon { display: inline-flex; flex: 0 0 auto; width: auto; height: auto; color: #4b5563; cursor: pointer; transition: color .15s ease; }',
            'body.listening-unified-ui .header-icon:hover, body.listening-unified-ui .listening-header-icon:hover { color: #1f2937; }',
            'body.listening-unified-ui .header-icon svg, body.listening-unified-ui .listening-header-icon svg { width: 18px; height: 18px; }',
            'body.listening-unified-ui #settings-btn { display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 40px; min-width: 40px; border: 0; border-radius: 8px; background: transparent; padding: 0; color: #4b5563; font-size: 0; cursor: pointer; transition: background .15s ease, color .15s ease; }',
            'body.listening-unified-ui #settings-btn:hover { background: #f3f4f6; color: #1f2937; }',
            'body.listening-unified-ui #settings-btn svg { width: 21px; height: 21px; }',
            'body.listening-unified-ui #settings-panel { width: 260px; top: 60px; right: 20px; padding: 16px; border-radius: 8px; background: var(--panel, var(--panel-color, #ffffff)); border: 1px solid var(--line, var(--border-color, #d7dde5)); box-shadow: 0 10px 25px rgba(0,0,0,.1); }',
            'body.listening-unified-ui #settings-panel .settings-section, body.listening-unified-ui #settings-panel .settings-group { margin-bottom: 16px; padding: 0; }',
            'body.listening-unified-ui #settings-panel .settings-section:last-child, body.listening-unified-ui #settings-panel .settings-group:last-child { margin-bottom: 0; }',
            'body.listening-unified-ui #settings-panel .settings-title { margin: 0 0 8px; color: var(--muted, #64748b); font-size: .9rem; font-weight: 600; line-height: 1.3; }',
            'body.listening-unified-ui #settings-panel .settings-options { display: flex; gap: 8px; }',
            'body.listening-unified-ui #settings-panel .settings-option { flex: 1 1 0; min-height: 34px; border: 1px solid var(--line, var(--border-color, #d7dde5)); border-radius: 4px; background: var(--panel-alt, var(--bg-color, #edf2f9)); padding: 8px; color: var(--text, var(--text-color, #1f2937)); text-align: center; cursor: pointer; }',
            'body.listening-unified-ui #settings-panel .settings-option.active { border-color: var(--accent, #2563eb); background: var(--accent, #2563eb); color: #ffffff; }',
            'body.listening-unified-ui .listening-wrapper-action-options { display: flex; gap: 8px; }',
            'body.listening-unified-ui .listening-menu-action { width: 100%; min-height: 34px; border-radius: 4px; }',
            'body.listening-unified-ui #save-btn, body.listening-unified-ui .listening-wrapper-hidden-control { display: none !important; visibility: hidden !important; pointer-events: none !important; }',
            'body.listening-unified-ui #sticky-header { flex: 0 0 auto; padding-top: 10px; }',
            'body.listening-unified-ui .audio-player-wrapper { padding-bottom: 12px; }',
            'body.listening-unified-ui .sub-header-bar { display: flex !important; flex: 0 0 auto !important; flex-direction: column !important; gap: 1px !important; min-height: 38px !important; padding: 8px 20px !important; background: #f1f5f9 !important; border-bottom: 1.5px solid #e2e8f0 !important; font-family: "SF Pro Text", "PingFang SC", "Noto Sans SC", system-ui, sans-serif !important; z-index: 990; }',
            'body.listening-unified-ui #sub-header-part { color: #0f172a !important; font-family: "SF Pro Text", "PingFang SC", "Noto Sans SC", system-ui, sans-serif !important; font-size: 13.5px !important; font-weight: 700 !important; line-height: 1.25 !important; white-space: nowrap !important; }',
            'body.listening-unified-ui #sub-header-instruction { min-width: 0 !important; overflow: hidden !important; color: #475569 !important; font-family: "SF Pro Text", "PingFang SC", "Noto Sans SC", system-ui, sans-serif !important; font-size: 12px !important; font-weight: 500 !important; line-height: 1.35 !important; text-overflow: ellipsis !important; white-space: nowrap !important; }',
            'body.listening-unified-ui #timer { border: 0 !important; background: transparent !important; margin: 0 !important; min-width: 0 !important; padding: 0 !important; color: #4b5563 !important; font-family: "SF Pro Text", "PingFang SC", "Noto Sans SC", system-ui, sans-serif !important; font-size: 11px !important; font-variant-numeric: tabular-nums !important; font-weight: 500 !important; line-height: 1.25 !important; text-align: left !important; cursor: pointer; transition: color .15s ease, opacity .2s ease; }',
            'body.listening-unified-ui #timer:hover { color: #1f2937; }',
            'body.listening-unified-ui #timer.timer-expired { color: #dc2626; }',
            'body.listening-unified-ui #timer.paused { opacity: .5; }',
            'body.listening-unified-ui .bottom-bar.listening-practice-nav, body.listening-unified-ui .practice-nav.listening-practice-nav { --listening-nav-divider-gap: clamp(10px,1.2vw,20px); position: relative !important; bottom: auto !important; left: auto !important; display: flex !important; flex: 0 0 56px !important; align-items: center !important; gap: 10px clamp(8px,.8vw,16px) !important; min-height: 56px !important; height: 56px !important; max-height: 56px !important; padding: 6px 20px !important; overflow: hidden !important; background: #ffffff !important; border-top: 1px solid #e2e8f0 !important; box-shadow: 0 -2px 10px rgba(15,23,42,.06) !important; z-index: 2000; }',
            'body.listening-unified-ui .bottom-bar .bb-left { display: contents; }',
            'body.listening-unified-ui .q-nav-container.listening-part-nav { display: flex; flex: 1 1 auto; align-items: center; gap: 0; width: auto; min-width: 0; }',
            'body.listening-unified-ui .listening-part-nav-section, body.listening-unified-ui .part-nav-section.listening-part-nav-section { display: flex !important; flex: 1 1 0 !important; align-items: center !important; gap: clamp(6px,.8vw,12px) !important; min-width: 0 !important; height: 44px !important; min-height: 44px !important; padding: 0 var(--listening-nav-divider-gap) 0 0 !important; border: 0 !important; border-right: 1px solid #e2e8f0 !important; border-radius: 0 !important; background: transparent !important; color: #64748b !important; }',
            'body.listening-unified-ui .listening-part-nav-section[data-part="2"], body.listening-unified-ui .listening-part-nav-section[data-part="3"], body.listening-unified-ui .listening-part-nav-section[data-part="4"] { padding-left: var(--listening-nav-divider-gap) !important; }',
            'body.listening-unified-ui .listening-part-nav-section.active .part-nav-name { color: #0f172a; }',
            'body.listening-unified-ui .listening-part-nav-section.is-empty { opacity: .55; }',
            'body.listening-unified-ui .part-nav-info { flex: 0 0 auto; min-width: 54px; display: block; }',
            'body.listening-unified-ui .part-nav-name { color: #0f172a; font-size: .78rem; font-weight: 800; line-height: 1.2; white-space: nowrap; }',
            'body.listening-unified-ui .part-nav-name.inactive, body.listening-unified-ui .listening-part-nav-section:not(.active) .part-nav-name { color: #94a3b8; }',
            'body.listening-unified-ui .part-nav-status { color: #64748b; font-size: .7rem; font-weight: 600; line-height: 1.2; white-space: nowrap; }',
            'body.listening-unified-ui .part-nav-questions { display: grid; flex: 1 1 auto; grid-template-columns: repeat(10, minmax(12px, 22px)); align-items: center; justify-content: space-between; gap: clamp(2px,.35vw,6px); min-width: 0; }',
            'body.listening-unified-ui .q-column { display: flex; width: 100%; min-width: 12px; max-width: 22px; flex-direction: column; align-items: center; gap: 3px; }',
            'body.listening-unified-ui .q-bar-segment { width: 100%; height: 3px; border-radius: 999px; background: #e2e8f0; }',
            'body.listening-unified-ui .q-bar-segment.answered { background: #2563eb; }',
            'body.listening-unified-ui .q-bar-segment.correct { background: #16a34a; }',
            'body.listening-unified-ui .q-bar-segment.incorrect { background: #dc2626; }',
            'body.listening-unified-ui .q-nav-item, body.listening-unified-ui .q-item { width: 100%; min-width: 0; height: 22px; border: 1px solid transparent; border-radius: 4px; background: transparent; padding: 0; color: #64748b; font-size: .74rem; font-weight: 700; line-height: 20px; text-align: center; cursor: pointer; }',
            'body.listening-unified-ui .q-nav-item:hover, body.listening-unified-ui .q-item:hover { background: #f1f5f9; color: #0f172a; }',
            'body.listening-unified-ui .q-nav-item.answered, body.listening-unified-ui .q-nav-item.correct, body.listening-unified-ui .q-nav-item.incorrect { color: #334155; }',
            'body.listening-unified-ui .q-column.is-active .q-nav-item, body.listening-unified-ui .q-nav-item.active, body.listening-unified-ui .q-nav-item.current, body.listening-unified-ui .q-nav-item[aria-current="true"] { border-color: #2563eb !important; background: transparent !important; color: #2563eb !important; }',
            'body.listening-unified-ui .nav-controls-right.listening-nav-actions { display: flex; flex: 0 0 auto; align-items: center; gap: 10px; margin-left: auto; }',
            'body.listening-unified-ui .nav-action-btn { height: 34px; border: 1px solid #d7dde5; border-radius: 6px; background: #ffffff; padding: 0 12px; color: #334155; font-size: .82rem; font-weight: 700; cursor: pointer; }',
            'body.listening-unified-ui .nav-action-btn:hover { background: #f8fafc; }',
            'body.listening-unified-ui .nav-submit-rect-btn, body.listening-unified-ui #finish-btn { display: inline-flex; align-items: center; justify-content: center; height: 36px; min-width: 72px; border: 0; border-radius: 6px; background-color: #0f172a; padding: 0 20px; color: #ffffff; font-size: 13px; font-weight: 700; box-shadow: 0 2px 6px rgba(15,23,42,.15); cursor: pointer; transition: background-color .15s ease, box-shadow .15s ease, transform .1s ease; }',
            'body.listening-unified-ui .nav-submit-rect-btn:hover, body.listening-unified-ui #finish-btn:hover { background-color: #1e293b; box-shadow: 0 4px 10px rgba(15,23,42,.2); }',
            'body.listening-unified-ui.listening-timer-locked input, body.listening-unified-ui.listening-timer-locked textarea, body.listening-unified-ui.listening-timer-locked select { opacity: .72; cursor: not-allowed; }',
            'body.dark-mode.listening-unified-ui .header { background-color: #1e293b; border-bottom-color: #334155; box-shadow: 0 1px 3px rgba(0,0,0,.2); }',
            'body.dark-mode.listening-unified-ui .ielts-brand { color: #fca5a5; }',
            'body.dark-mode.listening-unified-ui .candidate-details { border-left-color: #334155; }',
            'body.dark-mode.listening-unified-ui .candidate-id { color: #f8fafc; }',
            'body.dark-mode.listening-unified-ui #timer { background: transparent; color: #cbd5e1; }',
            'body.dark-mode.listening-unified-ui #timer:hover { color: #f8fafc; }',
            'body.dark-mode.listening-unified-ui .sub-header-bar { background-color: #0f172a; border-bottom-color: #334155; }',
            'body.dark-mode.listening-unified-ui #sub-header-part { color: #f8fafc; }',
            'body.dark-mode.listening-unified-ui #sub-header-instruction { color: #cbd5e1; }',
            'body.dark-mode.listening-unified-ui .header-icon, body.dark-mode.listening-unified-ui .header-btn, body.dark-mode.listening-unified-ui #settings-btn { background: transparent; color: #cbd5e1; }',
            'body.dark-mode.listening-unified-ui .header-icon:hover, body.dark-mode.listening-unified-ui .header-btn:hover, body.dark-mode.listening-unified-ui #settings-btn:hover { background-color: #334155; color: #f8fafc; }',
            'body.dark-mode.listening-unified-ui .bottom-bar.listening-practice-nav, body.dark-mode.listening-unified-ui .practice-nav.listening-practice-nav { background-color: #1e293b; border-top-color: #334155; box-shadow: 0 -2px 10px rgba(0,0,0,.2); }',
            'body.dark-mode.listening-unified-ui .listening-part-nav-section { border-right-color: #334155; }',
            'body.dark-mode.listening-unified-ui .listening-part-nav-section.active .part-nav-name { color: #f8fafc; }',
            'body.dark-mode.listening-unified-ui .part-nav-name.inactive, body.dark-mode.listening-unified-ui .listening-part-nav-section:not(.active) .part-nav-name { color: #94a3b8; }',
            'body.dark-mode.listening-unified-ui .part-nav-status { color: #94a3b8; }',
            'body.dark-mode.listening-unified-ui .q-bar-segment { background-color: #334155; }',
            'body.dark-mode.listening-unified-ui .q-bar-segment.answered { background-color: #3b82f6; }',
            'body.dark-mode.listening-unified-ui .q-nav-item, body.dark-mode.listening-unified-ui .q-item { color: #64748b; }',
            'body.dark-mode.listening-unified-ui .q-nav-item:hover, body.dark-mode.listening-unified-ui .q-item:hover { background-color: #334155; color: #f8fafc; }',
            'body.dark-mode.listening-unified-ui .q-nav-item.answered, body.dark-mode.listening-unified-ui .q-nav-item.correct, body.dark-mode.listening-unified-ui .q-nav-item.incorrect { color: #e2e8f0; }',
            'body.dark-mode.listening-unified-ui .q-column.is-active .q-nav-item, body.dark-mode.listening-unified-ui .q-nav-item.active, body.dark-mode.listening-unified-ui .q-nav-item.current, body.dark-mode.listening-unified-ui .q-nav-item[aria-current="true"] { border-color: #3b82f6 !important; color: #3b82f6 !important; }',
            'body.dark-mode.listening-unified-ui .nav-action-btn { border-color: #475569; background-color: transparent; color: #cbd5e1; }',
            'body.dark-mode.listening-unified-ui .nav-action-btn:hover { background-color: #334155; color: #f8fafc; }',
            'body.dark-mode.listening-unified-ui .nav-submit-rect-btn, body.dark-mode.listening-unified-ui #finish-btn { background-color: #f8fafc; color: #0f172a; box-shadow: 0 2px 6px rgba(0,0,0,.3); }',
            'body.dark-mode.listening-unified-ui .nav-submit-rect-btn:hover, body.dark-mode.listening-unified-ui #finish-btn:hover { background-color: #e2e8f0; box-shadow: 0 4px 10px rgba(0,0,0,.4); }',
            'body.listening-unified-ui .shell { background: #fff !important; }',
            'body.listening-unified-ui .header { height: 56px !important; min-height: 56px !important; max-height: 56px !important; flex-basis: 56px !important; padding-left: 16px !important; border-bottom: 1px solid #c8c8c8 !important; box-shadow: none !important; }',
            'body.listening-unified-ui .bottom-bar.listening-practice-nav { min-height: 54px !important; height: 54px !important; max-height: 54px !important; flex-basis: 54px !important; box-shadow: none !important; }',
            '@media (max-width: 1200px) { body.listening-unified-ui .bottom-bar.listening-practice-nav, body.listening-unified-ui .practice-nav.listening-practice-nav { --listening-nav-divider-gap: 10px; gap: 10px; padding-inline: 14px; } body.listening-unified-ui .listening-part-nav-section { gap: 6px; } }',
            '@media (max-width: 980px) { body.listening-unified-ui .bottom-bar.listening-practice-nav, body.listening-unified-ui .practice-nav.listening-practice-nav { flex: 0 0 auto; flex-wrap: wrap; height: auto; max-height: none; overflow: visible; } body.listening-unified-ui .q-nav-container.listening-part-nav { flex: 1 1 100%; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; order: 1; } body.listening-unified-ui .listening-part-nav-section { border-right: 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px; } body.listening-unified-ui .nav-controls-right.listening-nav-actions { order: 2; width: 100%; justify-content: flex-end; } }',
            '@media (max-width: 768px) { body.listening-unified-ui .header { padding-inline: 12px !important; } body.listening-unified-ui .candidate-details { gap: 8px !important; padding-left: 10px !important; } body.listening-unified-ui .candidate-id { max-width: 30vw !important; font-size: 13.12px !important; } body.listening-unified-ui #timer { min-width: 104px !important; font-size: 11.84px !important; } body.listening-unified-ui .sub-header-bar { padding-inline: 12px !important; } }',
            '@media (max-width: 680px) { body.listening-unified-ui .header-right, body.listening-unified-ui .header-controls { gap: 8px; } body.listening-unified-ui .q-nav-container.listening-part-nav { grid-template-columns: minmax(0,1fr); } body.listening-unified-ui .nav-controls-right.listening-nav-actions { justify-content: stretch; } body.listening-unified-ui .nav-controls-right.listening-nav-actions button { flex: 1 1 0; min-width: 0; } }'
        ].join('\n');
        (doc.head || doc.documentElement).appendChild(style);
    }

    function adaptFrameUi() {
        var doc = getFrameDocument();
        if (!doc || !doc.body) return;
        ensureTranscriptDictionary(doc);
        if (global.ListeningSharedShell) {
            global.ListeningSharedShell.mount({ frame: getFrame(), part: resolveDefaultListeningPart(),
                candidateCode: resolveCandidateCode(), examListening: publishedHoldActive(), submitPart: publishedHoldActive() ? submitPublishedPart : null, toggleTimer: function () {
                    updateClockPause(!state.running); updateTimerDisplay();
                }, exit: function () {
                    if (!global.confirm('退出并放弃本次练习？本次答案将不提交。')) return;
                    if (!state.parentWindow || state.parentWindow.closed || !state.sessionId) {
                        try { global.close(); } catch (_) { }
                        global.setTimeout(function () { global.location.replace('/'); }, 150);
                        return;
                    }
                    state.exiting = true;
                    global.ListeningSharedShell.tell('正在退出…');
                    forwardToParent({type:'PRACTICE_DISCARD_REQUEST',source:'listening_record_bridge',data:{
                        examId:state.examId,sessionId:state.sessionId,suiteSessionId:state.suiteSessionId,
                        windowSessionToken:state.windowSessionToken
                    }});
                }
            });
            updateTimerDisplay();
            if (!state.timerInterval) state.timerInterval = global.setInterval(updateTimerDisplay, TIMER_INTERVAL_MS);
            return;
        }
        doc.body.classList.add('listening-unified-ui');
        ensureAdapterStyle(doc);
        ensureListeningLayout(doc);
        var timer = doc.getElementById('timer');
        if (timer && !timer.dataset.wrapperTimerBound) {
            timer.dataset.wrapperTimerBound = 'true';
            timer.title = 'Click to pause or resume timer display';
            timer.addEventListener('click', function toggleTimer() {
                updateClockPause(!state.running);
                updateTimerDisplay();
            });
        }
        updateTimerDisplay();
        if (!state.timerInterval) {
            state.timerInterval = global.setInterval(updateTimerDisplay, TIMER_INTERVAL_MS);
        }
    }

    function iframeBridgeReady() {
        var win = getFrameWindow();
        return !!(win && (win.__listeningBridgeGetState || win.__listeningBridgeComplete));
    }

    function forwardToIframe(message) {
        var win = getFrameWindow();
        if (!win || !message) {
            state.pendingMessages.push(message);
            return;
        }
        try {
            var targetOrigin = sameOrigin();
            if (!targetOrigin) throw new Error('iframe target origin unavailable');
            win.postMessage(message, targetOrigin);
        } catch (_) {
            state.pendingMessages.push(message);
        }
    }

    function flushPendingMessages() {
        var pending = state.pendingMessages.splice(0);
        pending.forEach(forwardToIframe);
    }

    function injectBridge(scriptUrl) {
        var doc = getFrameDocument();
        if (!doc) {
            diagnostics?.failure('RESOURCE_LOAD_FAILED', 'load-resource', 'not-committed', null, null, null,
                { url: 'js/bundles/listening-record-bridge.bundle.js', optional: false });
            setStatus('Listening content is inaccessible. Local diagnostics remain available.', false);
            return;
        }
        if (!doc || (!doc.head && !doc.body) || state.bridgeInjected || iframeBridgeReady()) {
            return;
        }
        state.bridgeInjected = true;
        var script = doc.createElement('script');
        script.defer = true;
        script.dataset.listeningRecordBridge = 'true';
        script.src = scriptUrl || BRIDGE_SCRIPT_URL;
        global.clearTimeout(bridgeDeadline);
        bridgeDeadline = global.setTimeout(function bridgeTimedOut() {
            if (iframeBridgeReady()) return;
            diagnostics?.failure('PRACTICE_CHANNEL_TIMEOUT', 'handshake', 'not-committed');
            setStatus('Listening bridge readiness was not confirmed.', false);
        }, 10000);
        script.onload = function onBridgeLoad() {
            state.bridgeReady = iframeBridgeReady();
            if (state.bridgeReady) global.clearTimeout(bridgeDeadline);
            flushPendingMessages();
            adaptFrameUi();
        };
        script.onerror = function onBridgeError() {
            global.clearTimeout(bridgeDeadline);
            state.bridgeInjected = false;
            diagnostics?.failure('RESOURCE_LOAD_FAILED', 'load-resource', 'not-committed', null, null, null,
                { url: 'js/bundles/listening-record-bridge.bundle.js', optional: false });
            setStatus('Listening bridge failed to load.', false);
        };
        (doc.head || doc.body).appendChild(script);
    }

    function forwardToParent(message) {
        var target = state.parentWindow || global.opener;
        if (!target || typeof target.postMessage !== 'function') {
            return;
        }
        try {
            var targetOrigin = state.parentOrigin && state.parentOrigin !== 'null'
                ? state.parentOrigin
                : (state.expectedParentOrigin || (global.location.protocol === 'file:' ? '*' : ''));
            if (!targetOrigin) return;
            target.postMessage(message, targetOrigin);
        } catch (_) { }
    }

    function handleParentMessage(event) {
        var message = event && event.data;
        var source = event && event.source;
        var type = message && message.type;
        if (type === 'INIT_SESSION' || type === 'init_exam_session') {
            var payload = message.data || message;
            var incomingOrigin = typeof event.origin === 'string' ? event.origin : '';
            var declaredOrigin = typeof payload.parentOrigin === 'string' ? payload.parentOrigin : '';
            var incomingToken = typeof payload.windowSessionToken === 'string' ? payload.windowSessionToken.trim() : '';
            if (!state.parentWindow || source !== state.parentWindow || message.source !== 'exam_host' || !incomingToken) return;
            if (state.expectedParentOrigin) {
                if (incomingOrigin !== state.expectedParentOrigin || declaredOrigin !== state.expectedParentOrigin) return;
                state.parentOrigin = state.expectedParentOrigin;
                state.parentOriginIsOpaque = false;
            } else {
                if (incomingOrigin !== 'null' || declaredOrigin !== 'null' || global.location.protocol !== 'file:') return;
                state.parentOrigin = 'null';
                state.parentOriginIsOpaque = true;
            }
            state.windowSessionToken = incomingToken;
            state.reviewMode = !!payload.reviewMode;
            if(state.reviewMode){state.running=false;global.ListeningSharedShell?.setReviewMode();}
            state.examId = normalizeSafeId(payload.examId, state.examId || 'listening-unknown');
            state.sessionId = normalizeSafeId(payload.sessionId, state.sessionId || (state.examId + '_' + Date.now()));
            state.suiteSessionId = normalizeSafeId(payload.suiteSessionId, state.suiteSessionId || '');
            state.startTime = Number.isFinite(Number(payload.startTime)) ? Number(payload.startTime) : state.startTime;
            diagnostics?.connect(state, payload);
        } else {
            var messagePayload = message && message.data || {};
            var messageOrigin = typeof event.origin === 'string' ? event.origin : '';
            var messageToken = typeof messagePayload.windowSessionToken === 'string' ? messagePayload.windowSessionToken.trim() : '';
            var originMatches = state.parentOriginIsOpaque
                ? messageOrigin === 'null'
                : Boolean(state.parentOrigin && messageOrigin === state.parentOrigin);
            if (!state.parentWindow || source !== state.parentWindow || message.source !== 'exam_host'
                || !originMatches || !state.windowSessionToken || messageToken !== state.windowSessionToken) return;
        }
        if(type==='REPLAY_PRACTICE_RECORD'){state.reviewMode=true;state.running=false;global.ListeningSharedShell?.replay(message.data.entry);return;}
        forwardToIframe(message);
        if (type === 'PRACTICE_SUBMIT_ACK') global.ListeningSharedShell?.outcome(true);
        if (type === 'PRACTICE_SUBMIT_FAILED' && !publishedHoldActive()) global.ListeningSharedShell?.outcome(false);
        if (type === 'PRACTICE_DISCARD_ACK' && state.exiting) {
            state.exiting = false;
            if (message.data && message.data.success) {
                try { global.close(); } catch (_) { }
                global.setTimeout(function () { global.location.replace('/'); }, 150);
            } else global.ListeningSharedShell?.tell('退出未完成，请重试。');
        }
        if (type === 'SUITE_NAVIGATE') diagnostics?.step('suite-navigation', 'succeeded');
    }

    function publishedHoldActive() {
        try { return new URLSearchParams(global.location.search).get('publishedHold') === '1'; }
        catch (_) { return false; }
    }

    function beginPublishedHold() {
        if (state.windowSessionToken) return;
        var token = 'hold-' + Date.now().toString(36) + Math.random().toString(36).slice(2);
        state.windowSessionToken = token;
        state.sessionId = (state.examId || 'listening') + '_' + Date.now();
        state.parentOrigin = global.location.origin;
        state.parentOriginIsOpaque = false;
        forwardToIframe({
            type: 'INIT_SESSION',
            source: 'exam_host',
            data: {
                windowSessionToken: token,
                parentOrigin: global.location.origin,
                examId: state.examId,
                sessionId: state.sessionId,
                startTime: Date.now()
            }
        });
    }

    function showHoldCover(message, allowBack) {
        var cover = global.document.getElementById('published-hold-cover');
        if (!cover) {
            cover = global.document.createElement('div');
            cover.id = 'published-hold-cover';
            cover.style.cssText = 'position:fixed;inset:0;z-index:80;display:grid;place-items:center;gap:12px;background:#e7f1ec;color:#17352c;font:16px "PingFang SC",sans-serif;text-align:center;padding:24px';
            global.document.body.appendChild(cover);
        }
        cover.replaceChildren();
        var text = global.document.createElement('p');
        text.textContent = message || '已交卷';
        cover.append(text);
        if (!allowBack) return;
        var back = global.document.createElement('button');
        back.type = 'button';
        back.textContent = '返回题目';
        back.style.cssText = 'border:0;border-radius:999px;padding:8px 14px;background:#087e66;color:#fff;cursor:pointer';
        back.onclick = function () { cover.remove(); };
        cover.append(back);
    }

    function submitPublishedPart(button) {
        var win = button.ownerDocument.defaultView;
        var originalConfirm = win.confirm;
        try {
            win.confirm = function () { return true; };
            button.click();
        } finally {
            win.confirm = originalConfirm;
        }
    }

    function announcePublishedHold(payload) {
        var comparison = payload && payload.answerComparison || {};
        var rows = Object.keys(comparison).sort(function (a, b) {
            return a.localeCompare(b, undefined, { numeric: true });
        }).map(function (key) {
            var row = comparison[key] || {};
            return { label: String(key).replace(/^q/i, ''), user: row.userAnswer || '', answer: row.correctAnswer || '', ok: row.isCorrect === true };
        });
        var score = payload && payload.scoreInfo || {};
        showHoldCover('这一篇已交上');
        var completion = {
            type: 'PUBLISHED_PASSAGE_DONE',
            examId: state.examId,
            correct: Number(score.correct != null ? score.correct : score.correctAnswers) || rows.filter(function (row) { return row.ok; }).length,
            total: Number(score.total != null ? score.total : score.totalQuestions) || rows.length,
            rows: rows
        };
        global.getPublishedListeningCompletion = function () { return completion; };
        global.parent.postMessage(completion, global.location.origin);
    }

    function handleMessage(event) {
        if (!event || !event.data) {
            return;
        }
        var frameWindow = getFrameWindow();
        // The iframe has its own validated one-hop receiver. Relayed events
        // remain local/shared-store evidence; never tunnel them through business
        // forwarding or forward them a second time to the app host.
        if (event.data.type === 'IELTS_DIAGNOSTIC_V1') {
            try { if (event.source === frameWindow) frameDiagnostics?.receive(event); } catch (_) { }
            return;
        }
        if (event.source && frameWindow && event.source === frameWindow) {
            var frameOrigin = sameOrigin();
            if (frameOrigin === '*') {
                if (event.origin !== 'null') return;
            } else if (!frameOrigin || event.origin !== frameOrigin) {
                return;
            }
            var framePayload = event.data && event.data.data || {};
            var permitsPreInit = event.data.type === 'REQUEST_INIT'
                || (event.data.type === 'SESSION_READY' && framePayload.initialized !== true);
            if (!permitsPreInit && (
                !state.windowSessionToken
                || framePayload.windowSessionToken !== state.windowSessionToken
            )) return;
            if (event.data.type === 'SESSION_READY' && framePayload.initialized === true) {
                state.bridgeReady = true;
                global.clearTimeout(bridgeDeadline);
                diagnostics?.step('handshake', 'succeeded');
            }
            if (event.data.type === 'REQUEST_INIT' && publishedHoldActive() && !state.windowSessionToken) {
                beginPublishedHold();
                return;
            }
            if (event.data.type === 'PRACTICE_COMPLETE') {
                if(state.reviewMode)return;
                if (publishedHoldActive()) { showHoldCover('正在保存本部分作答，请稍候…'); saveListeningDirectly(framePayload); return; }
                global.ListeningSharedShell?.submission(framePayload);
                if(!state.suiteSessionId&&global.IELTS_ACCOUNT?.id&&global.IELTSCloudTransaction&&global.AppData?.practice?.completeAttempt){saveListeningDirectly(framePayload);return;}
            }
            forwardToParent(event.data);
            return;
        }
        handleParentMessage(event);
    }

    var publishedDeadlineAt = null;
    global.submitPublishedDeadline = function (deadline) {
        if (!publishedHoldActive() || !Number.isFinite(deadline)) return false;
        var doc = getFrameDocument(), win = getFrameWindow(), button = findFinishButton(doc);
        if (!button || !win) return false;
        publishedDeadlineAt = deadline;
        if (directSubmissions.size) {
            directSubmissions.forEach(function (pending) { if (!pending.announced) saveListeningDirectly(pending.payload); });
            return true;
        }
        if (button.disabled) return false;
        var previous = win.confirm;
        try { win.confirm = function () { return true; }; button.click(); }
        finally { win.confirm = previous; }
        return true;
    };
    var directSubmissions = new Map();
    async function saveListeningDirectly(payload) {
        var id=String(payload.submissionId||'');if(!id)return;
        var pending=directSubmissions.get(id);
        if(!pending){pending={payload:JSON.parse(JSON.stringify(payload)),busy:false};directSubmissions.set(id,pending);}
        if(pending.busy || pending.announced)return;pending.busy=true;
        try {
            if(!pending.record){
                var p=pending.payload,score=p.scoreInfo||{};
                if (publishedDeadlineAt != null) p.endTime = new Date(publishedDeadlineAt).toISOString();
                var library=await global.AppData.library.getActive();
                pending.record=Object.assign({},p,{id:'record_'+state.sessionId,sessionId:state.sessionId,examId:state.examId,
                    submissionId:id,operationId:'listening-direct-'+id,type:'listening',mode:'single',status:'completed',graded:true,gradable:true,
                    completedAt:p.endTime||Date.now(),timestamp:p.endTime||Date.now(),date:p.endTime||Date.now(),
                    totalQuestions:Number(score.totalQuestions??score.total)||0,correctAnswers:Number(score.correctAnswers??score.correct)||0,
                    correctAnswerMap:p.correctAnswers||{},accuracy:Number(score.accuracy)||0,
                    metadata:Object.assign({},p.metadata,{libraryConfigurationId:library??null}, (new URLSearchParams(global.location.search).get('publishedExam') ? {publishedExamId:new URLSearchParams(global.location.search).get('publishedExam')} : {}))});
            }
            var receipt=await global.AppData.practice.completeAttempt({record:pending.record,operationId:pending.record.operationId,libraryConfigurationId:pending.record.metadata.libraryConfigurationId});
            if(receipt?.committed!==true)throw new Error('Save unconfirmed');
            pending.committed = true;
            forwardToIframe({type:'PRACTICE_SUBMIT_ACK',source:'exam_host',data:{sessionId:state.sessionId,submissionId:id,windowSessionToken:state.windowSessionToken,success:true}});
            if (publishedHoldActive()) {
                if (!pending.announced) { pending.announced = true; announcePublishedHold(pending.payload); }
                return;
            }
            global.ListeningSharedShell?.outcome(true);
            forwardToParent({type:'PRACTICE_DIRECT_COMMITTED',source:'listening_record_bridge',data:{examId:state.examId,sessionId:state.sessionId,submissionId:id,recordId:pending.record.id,windowSessionToken:state.windowSessionToken}});
        }catch(error){
            if(pending.committed) return;
            if(publishedHoldActive()){
                showHoldCover('正在确认保存，请稍候…');
                if((pending.retries||0)<3){pending.retries=(pending.retries||0)+1;setTimeout(function(){saveListeningDirectly(pending.payload);},1500);return;}
                showHoldCover('保存尚未确认，请返回题目重试提交。',true);
            } else global.ListeningSharedShell?.outcome(false);
            forwardToIframe({type:'PRACTICE_SUBMIT_FAILED',source:'exam_host',data:{sessionId:state.sessionId,submissionId:id,windowSessionToken:state.windowSessionToken,errorCode:'BACKEND_UNAVAILABLE'}});
        }finally{pending.busy=false;}
    }

    function exposeCompatibilityApi() {
        global.__listeningBridgeGetState = function getListeningWrapperState() {
            var win = getFrameWindow();
            if (win && typeof win.__listeningBridgeGetState === 'function') {
                try {
                    return win.__listeningBridgeGetState();
                } catch (_) { }
            }
            return {
                sessionId: state.sessionId,
                examId: state.examId,
                suiteSessionId: state.suiteSessionId || null,
                initialized: state.bridgeReady,
                pageType: 'listening',
                type: 'listening',
                source: 'listening_unified_wrapper'
            };
        };
        global.__listeningBridgeComplete = function completeListeningWrapper(options) {
            var win = getFrameWindow();
            if (win && typeof win.__listeningBridgeComplete === 'function') {
                return win.__listeningBridgeComplete(options || {});
            }
            var doc = getFrameDocument();
            var button = findFinishButton(doc);
            if (button && typeof button.click === 'function') {
                button.click();
                return true;
            }
            return false;
        };
        global.__listeningWrapperInjectBridge = function injectListeningBridge(scriptUrl) {
            injectBridge(scriptUrl || BRIDGE_SCRIPT_URL);
            return iframeBridgeReady();
        };
    }

    async function init() {
        diagnostics?.access();
        diagnostics?.step('initialize', 'started');
        await loadCandidateCodePreferences();
        if (global.PracticeTimerPreferences && global.PracticeTimerPreferences.ready) await global.PracticeTimerPreferences.ready;
        var root = getRoot();
        var frame = getFrame();
        if (!root || !frame) {
            diagnostics?.failure('APP_BOOT_FAILED', 'initialize', 'not-committed');
            return;
        }
        var launchConfig = readLaunchConfig();
        state.examId = normalizeSafeId(root.dataset.examId || launchConfig.examId, 'listening-unknown');
        state.sourceUrl = resolveSourceUrl(root.dataset.sourceUrl || launchConfig.sourceUrl);
        exposeCompatibilityApi();
        try { frameDiagnostics = global.AppDiagnosticChannel?.createHost({ getBinding: function () {
            return { window: getFrameWindow(), origin: sameOrigin() === '*' ? 'null' : sameOrigin(),
                allowOpaqueOrigin: sameOrigin() === '*', sessionId: state.sessionId,
                windowSessionToken: state.windowSessionToken };
        } }); } catch (_) { }
        global.addEventListener('message', handleMessage);
        diagnostics?.ready(publishedHoldActive() ? null : state.parentWindow);
        if (!state.sourceUrl) {
            diagnostics?.failure('RESOURCE_LOAD_FAILED', 'open-practice', 'not-committed', null, null, null,
                { optional: true });
            setStatus('Listening source is unavailable.', false);
            return;
        }
        frame.addEventListener('load', function onFrameLoad() {
            global.clearTimeout(sourceDeadline);
            setStatus('', true);
            state.bridgeInjected = false;
            injectBridge(BRIDGE_SCRIPT_URL);
            adaptFrameUi();
            if (iframeBridgeReady()) { state.bridgeReady = true; flushPendingMessages(); }
        });
        try { global.AppDiagnostics?.declareResource(frame, { url: state.sourceUrl, optional: false }); } catch (_) { }
        sourceDeadline = global.setTimeout(function sourceTimedOut() {
            diagnostics?.failure('RESOURCE_LOAD_FAILED', 'open-practice', 'not-committed', null, null, null, { optional: false });
            setStatus('Listening content loading was not confirmed.', false);
        }, 15000);
        frame.src = state.sourceUrl;
    }

    function startWrapper() {
        init().catch(function (error) { diagnostics?.failure('APP_BOOT_FAILED', 'initialize', 'not-committed', null, null, error); });
    }

    if (global.document.readyState === 'loading') {
        global.document.addEventListener('DOMContentLoaded', startWrapper);
    } else {
        startWrapper();
    }
})(typeof window !== 'undefined' ? window : globalThis);
