(function () {
    'use strict';
    window.renderHomeworkAnswers = function (host, task, answer, comment, verdicts = []) {
        const el = (tag, value) => {
            const node = document.createElement(tag);
            node.textContent = value;
            return node;
        };
        host.replaceChildren();
        const translation = task.kind === 'translation';
        const lines = task.prompt.split(/\r?\n/);
        const numbered = translation && lines.every((q,i) => q.startsWith((i+1) + '. '));
        const questions = numbered ? lines : [task.prompt];
        const answers = numbered ? answer.split('\n') : [answer];
        const reviews = new Map();
        if (translation && comment) {
            for (const match of comment.matchAll(/^第(\d+)题[　 \t]+([\s\S]*?)(?=^第\d+题[　 \t]+|(?![\s\S]))/gm)) {
                reviews.set(Number(match[1]), match[2].trim());
            }
        }
        questions.forEach((question,i) => {
            const section = document.createElement('section');
            section.style.cssText = 'padding:14px 0;border-bottom:1px solid #ddd;white-space:pre-wrap;overflow-wrap:anywhere';
            const prefix = (i+1) + '. ';
            const value = answers[i] || '';
            section.append(el('strong',question));
            if (translation && typeof verdicts[i] === 'boolean') {
                const correct = verdicts[i];
                const badge = el('span', correct ? '✓ 正确' : '× 错误');
                badge.style.cssText = 'display:inline-block;margin-left:10px;padding:2px 8px;border-radius:4px;font-size:13px;font-weight:600;' +
                    (correct ? 'color:#145734;background:#e0f4e8' : 'color:#94252c;background:#ffe6e7');
                section.append(badge);
            }
            if (task.imageId && !translation) {
                const image = document.createElement('img');
                image.alt = '作业题图';
                image.src = '/writing-image/' + encodeURIComponent(task.imageId);
                image.style.cssText = 'display:block;max-width:100%;max-height:400px';
                section.append(image);
            }
            section.append(el('p',(translation ? '译文　' : '作答　') + ((numbered && value.startsWith(prefix) ? value.slice(prefix.length) : value) || '未作答')));
            if (reviews.has(i+1)) section.append(el('p','AI 反馈　' + reviews.get(i+1)));
            host.append(section);
        });
        if (comment && !reviews.size) host.append(el('p',comment));
    };
})();
