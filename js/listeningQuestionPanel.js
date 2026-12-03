(function () {
    'use strict';
    function questionKey(value) {
        const text = String(value || '').trim().replace(/\s+/g, '');
        const range = text.match(/^(?:q)?(\d+)[-_–—](\d+)$/i);
        if (range) return range[1] + '-' + range[2];
        const single = text.match(/^(?:q)?(\d+)$/i);
        return single ? single[1] : '';
    }
    function covers(group, item) {
        const match = String(group || '').match(/^(\d+)-(\d+)$/);
        if (!match) return group === item;
        const number = Number(item);
        return Number.isInteger(number) && number >= Number(match[1]) && number <= Number(match[2]);
    }
    function answerText(value) {
        if (Array.isArray(value)) return value.map(answerText).filter(Boolean).join(', ');
        if (value && typeof value === 'object') return answerText(value.answer ?? value.correctAnswer ?? value.value ?? '');
        return value == null || value === '' ? '' : String(value);
    }
    function questions(doc, pageUrl) {
        const scripts = Array.from(doc.scripts, s => s.textContent);
        const keys = {};
        function collect(group) {
            for (const [name, value] of Object.entries(group || {})) {
                const key = questionKey(name);
                if (key && (typeof value === 'string' || typeof value === 'number' || Array.isArray(value))) keys[key] = answerText(value);
                else if (value && typeof value === 'object') {
                    if (key) keys[key] = answerText(value);
                    else collect(value);
                }
            }
        }
        const configNode = doc.querySelector('#exam-config');
        if (configNode) {
            try { collect(JSON.parse(configNode.textContent).answerKey); } catch (_) {}
        }
        for (const script of scripts) {
            const match = /(?:["']answerKey["']|\banswerKey)\s*:\s*(?=\{)|\b(?:ANSWER_KEY|correctAnswers|ANSWERS|answers)\s*=\s*(?=\{)/.exec(script);
            if (!match) continue;
            try {
                collect(SafeObjectLiteralParser.parseAt(script, match.index + match[0].length).value);
            } catch (_) {}
        }
        const markup = doc.querySelector('#question-markup');
        const inline = scripts.map(s => /questionsPage\s*\(\s*\)\s*\{\s*return\s*`([\s\S]*?)`/.exec(s)?.[1]).find(Boolean);
        const source = markup && markup.innerHTML.trim()
            ? new DOMParser().parseFromString(markup.innerHTML, 'text/html').body
            : inline
                ? new DOMParser().parseFromString(inline, 'text/html').body
                : doc.querySelector('#test-pages-container:not(:empty),#left-pane,main,.questions,.question-container') || doc.body;
        function copy(node) {
            if (node.nodeType === 3) return document.createTextNode(node.textContent);
            if (node.nodeType !== 1 || node.matches('script,style,header,footer,nav,audio,iframe,button,[hidden],[id*=transcript i],[class*=transcript i],.results-in-page,#settings-panel')) return '';
            const tag = node.localName;
            const key = questionKey(node.dataset.q || node.dataset.qid || node.dataset.qnum || node.name || node.id);
            let out;
            if (['input','select','textarea'].includes(tag)) {
                if (node.type === 'hidden' || node.type === 'range') return '';
                out = document.createElement('span');
                out.dataset.blank = '';
                out.textContent = ['checkbox','radio'].includes(node.type) ? '○ ' : '______';
            } else if (tag === 'img') {
                const url = new URL(node.getAttribute('src') || '', pageUrl);
                if (url.origin !== location.origin) return '';
                out = document.createElement('img'); out.src = url.href; out.alt = node.alt;
            } else {
                out = document.createElement(/^(?:p|div|section|h[1-6]|ul|ol|li|table|tbody|thead|tr|td|th|b|strong|em|br|span|label)$/.test(tag) ? tag : 'span');
                for (const child of node.childNodes) out.append(copy(child));
            }
            if (key) out.dataset.question = key;
            return out;
        }
        return {body:copy(source), keys};
    }
    function attach(page,data) {
        const split = page.querySelector('[data-split]'), history = page.querySelector('[data-history]');
        const scroll = page.querySelector('.li-scroll'), workspace = document.createElement('div');
        workspace.className = 'li-workspace'; scroll.before(workspace); workspace.append(scroll);
        let panel, generation = 0;
        async function show(open, withHistory) {
            const ticket = ++generation;
            panel?.remove(); panel = null;
            page.classList.remove('reader-answer-open');
            split.setAttribute('aria-pressed',String(open)); history.setAttribute('aria-pressed',String(withHistory));
            if (!open) return;
            panel = document.createElement('aside'); panel.id = 'reader-answer-panel'; panel.setAttribute('aria-label','题目与作答');
            const header = document.createElement('header'), heading = document.createElement('h3'), close = document.createElement('button');
            heading.textContent = '题目'; close.type = 'button'; close.textContent = '关闭分屏'; close.onclick = () => show(false,false);
            header.append(heading,close);
            const status = document.createElement('p'); status.className = 'reader-answer-status';
            const {body,keys} = questions(data.doc,data.pageUrl);
            [...body.querySelectorAll('p,li,td,th,label')].forEach((node, index) => { node.dataset.qscope = String(index); });
            panel.append(header,status,body); workspace.append(panel); page.classList.add('reader-answer-open');
            if (!withHistory) return;
            status.textContent = '正在读取最近作答…';
            let details = {}, answers = {};
            try {
                const session = await fetch('/api/status').then(r => r.json());
                async function read(store,key) {
                    const query = new URLSearchParams({stores:store});
                    if (key) query.set('key',key);
                    const response = await fetch('/api/state?' + query,{headers:{'X-IELTS-User':session.user.id}});
                    if (!response.ok) throw Error();
                    return (await response.json()).data[store] || [];
                }
                const id = new URLSearchParams(location.search).get('examId');
                const time = r => new Date(r.completedAt || r.endTime || r.timestamp || r.date || 0).getTime() || 0;
                const rows = (await read('practiceSummaries')).filter(x => id && String(x.data?.examId) === id && x.data.type !== 'reading').sort((a,b)=>time(b.data)-time(a.data));
                const row = rows[0];
                const record = row && (await read('practiceDetails',row.recordId))[0]?.data;
                details = record?.scoreInfo?.details || record?.answerComparison || {};
                answers = record?.answers || {};
                status.textContent = record ? '最近一次作答' : '暂无历史作答，显示正确答案。';
            } catch (_) { status.textContent = '历史作答读取失败，可再次点击重试。'; }
            if (ticket !== generation || !panel.isConnected) return;
            const saved = Array.isArray(details) ? details : Object.entries(details).map(([key, value]) => Object.assign({ questionId: key }, value));
            const items = [];
            const seen = [];
            saved.forEach(entry => {
                const key = questionKey(entry.question || entry.questionId);
                if (!key) return;
                seen.push(key);
                items.push({ key, user: answerText(entry.userAnswer ?? answers['q' + key] ?? answers[key]) || '—', answer: answerText(entry.correctAnswer ?? keys[key]) || '暂无', ok: entry.isCorrect });
            });
            Object.entries(keys).forEach(([key, value]) => {
                if (seen.some(item => item === key || covers(key, item) || covers(item, key))) return;
                items.push({ key, user: answerText(answers['q' + key] ?? answers[key]) || '—', answer: answerText(value) || '暂无' });
            });
            const marked = [...panel.querySelectorAll('[data-question]')];
            function anchor(key) {
                const nodes = marked.filter(node => node.dataset.question === key || covers(node.dataset.question, key));
                const top = nodes.filter(node => !nodes.some(other => other !== node && other.contains(node)));
                return top[top.length - 1] || null;
            }
            const buckets = new Map();
            items.forEach(item => {
                const host = anchor(item.key);
                const bucket = buckets.get(host) || [];
                bucket.push(item);
                buckets.set(host, bucket);
            });
            [...buckets.entries()].sort((a, b) => {
                const left = Number((a[1][0].key.match(/\d+/) || [999])[0]);
                const right = Number((b[1][0].key.match(/\d+/) || [999])[0]);
                return left - right;
            }).forEach(([host, rows]) => {
                const box = document.createElement('div');
                box.className = 'reader-question-feedback';
                rows.sort((a, b) => Number(a.key) - Number(b.key)).forEach(item => {
                    const note = document.createElement('span');
                    note.className = 'reader-inline-answer';
                    if (typeof item.ok === 'boolean') note.dataset.correct = String(item.ok);
                    const label = document.createElement('strong');
                    label.textContent = '第 ' + item.key.replace('-', '–') + ' 题';
                    const user = document.createElement('span');
                    user.textContent = '你的作答：' + item.user;
                    const correct = document.createElement('span');
                    correct.textContent = '正确答案：' + item.answer;
                    note.append(label, user, correct);
                    box.append(note);
                });
                if (!host) { box.classList.add('reader-answer-unmapped'); panel.append(box); return; }
                if (String(host.dataset.question).includes('-')) host.after(box);
                else {
                    const block = host.closest('label,p,li,td,th') || host;
                    if (block.matches('td,th')) block.append(box);
                    else block.after(box);
                }
            });
        }
        split.onclick = () => show(!panel,false);
        history.onclick = () => show(true,history.getAttribute('aria-pressed') !== 'true');
    }
    window.ListeningQuestionPanel = {attach};
})();
