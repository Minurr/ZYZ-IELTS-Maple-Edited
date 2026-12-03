(async function () {
    'use strict';
    const params = new URLSearchParams(location.search);
    const userId = params.get('teacherUser'), recordId = params.get('teacherRecord');
    if (!userId || !recordId) return;
    const panel = document.createElement('section');
    panel.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#f3f6f3;display:flex;flex-direction:column';
    const bar = document.createElement('header');
    bar.style.cssText = 'padding:12px 20px;display:flex;flex-wrap:wrap;gap:10px 20px;align-items:center;background:#245940;color:white';
    const back = document.createElement('a');
    back.href='/teacher';back.textContent='返回教师后台';back.style.color='white';
    const status = document.createElement('span');status.textContent='学生作答加载中，请稍等…';
    bar.append(back,status);panel.append(bar);document.body.append(panel);
    try {
        const response = await fetch('/api/admin/data?user='+encodeURIComponent(userId), {headers:{'X-IELTS-User':window.IELTS_ACCOUNT?.id || ''}});
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '无法读取学生记录');
        const student = data.users[0];
        const practice = new Map((student.practice || []).map(row => [String(row.id), row]));
        const details = new Map((student.details || []).map(row => [String(row.recordId), row]));
        const annotationsByRecord = new Map((student.annotations || []).map(row => [String(row.recordId), row]));
        function joinRecord(id) {
            const summary = practice.get(id);
            if (!summary) throw new Error('这条练习记录已不存在');
            const detail = details.get(id) || {};
            const {suiteEntries: entryAnnotations, ...annotations} = annotationsByRecord.get(id) || {};
            // The annotation map is keyed by examId. It must never replace the ordered detail array.
            const record = {...summary, ...detail, ...annotations, id};
            if (Array.isArray(detail.suiteEntries) && detail.suiteEntries.length) {
                const indexed = Array.isArray(entryAnnotations)
                    ? Object.fromEntries(entryAnnotations.map(entry => [entry.examId, entry]))
                    : entryAnnotations || {};
                record.suiteEntries = detail.suiteEntries.map((entry, index) => {
                    const info = summary.suiteEntrySummaries?.[index] || {};
                    const paperId = entry.examId || entry.metadata?.examId || info.examId;
                    return {...info, ...entry, ...(indexed[paperId] || {}), examId: paperId,
                        metadata: {...summary.metadata, ...info.metadata, ...entry.metadata}};
                });
            }
            return record;
        }
        const group = (student.examHistoryGroups || []).find(item => item.id === recordId);
        const record = group
            ? {id: group.id, title: group.title, suiteEntries: group.recordIds.map(joinRecord)}
            : joinRecord(recordId);
        const deadline = Date.now()+60000;
        while (!window.AppLazyLoader?.ensureGroup) {
            if (Date.now()>deadline) throw new Error('题库加载超时，请刷新重试');
            await new Promise(resolve=>setTimeout(resolve,200));
        }
        await window.AppLazyLoader.ensureGroup('browse-runtime');
        while (!window.app?.isInitialized || !window.app?.openPracticeRecordReplay || !window.resolveExamForPracticeRecord) {
            if (Date.now()>deadline) throw new Error('题库加载超时，请刷新重试');
            await new Promise(resolve=>setTimeout(resolve,200));
        }
        const frame = document.createElement('iframe');
        frame.title = '学生作答只读回放';frame.style.cssText='flex:1;width:100%;border:0;background:white';
        panel.append(frame);
        const app = window.app;
        const session = await app.openPracticeRecordReplay(record,{teacherReview:true,reuseWindow:frame.contentWindow});
        status.textContent=student.name+' · '+(record.title||record.examId)+' · 只读作答回放';
        if (session.entries.length > 1) {
            const parts = document.createElement('select');
            parts.setAttribute('aria-label', '选择回放篇目');
            parts.style.cssText='max-width:min(45vw,320px);min-width:0';
            session.entries.forEach((entry,index) => parts.add(new Option((index+1)+' · '+entry.title, String(index))));
            parts.onchange = async () => {
                const targetIndex = Number(parts.value);
                const current = session.entries[session.currentIndex];
                if (targetIndex === session.currentIndex || !current) return;
                parts.disabled = true;
                try {
                    await app.handleReviewReplayNavigate(current.examId,
                        {reviewSessionId:session.sessionId,targetIndex},frame.contentWindow);
                } catch (error) {
                    status.textContent=error.message || '篇目加载失败，请重试';
                } finally {
                    parts.value = String(session.currentIndex);
                    parts.disabled = false;
                }
            };
            window.addEventListener('message', event => {
                if (event.source === frame.contentWindow && event.origin === location.origin) {
                    setTimeout(() => { if (!parts.disabled) parts.value = String(session.currentIndex); }, 0);
                }
            });
            bar.append(parts);
        }
    } catch (error) {
        status.textContent=error.message+'；请返回后台重试。';
    }
})();
