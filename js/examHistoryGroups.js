(function () {
    'use strict';
    window.countPracticePassages = function (record) {
        for (const entries of [record?.suiteEntrySummaries, record?.suiteEntries]) {
            if (!Array.isArray(entries)) continue;
            const count = entries.filter(entry => entry && typeof entry === 'object').length;
            if (count) return count;
        }
        return 1;
    };
    window.groupPublishedExamHistory = function (records, groups) {
        if (!groups?.length) return records;
        const byId = new Map(records.map(record => [String(record.id), record]));
        const grouped = new Map();
        const claimed = new Set();
        for (const group of groups) {
            const parts = group.recordIds.map(id => byId.get(id)).filter(record => record && !claimed.has(String(record.id)));
            if (!parts.length) continue;
            const latest = parts.reduce((a,b) => new Date(a.date || a.completedAt || 0) > new Date(b.date || b.completedAt || 0) ? a : b);
            const total = parts.reduce((sum, part) => sum + (Number(part.totalQuestions) || 0), 0);
            const correct = parts.reduce((sum, part) => sum + (Number(part.correctAnswers) || 0), 0);
            const record = {...latest, id: group.id, title: group.title + ' · 考试套题',
                type: group.subject, totalQuestions: total, correctAnswers: correct,
                percentage: total ? correct * 100 / total : 0,
                duration: parts.reduce((sum, part) => sum + (Number(part.duration) || 0),0),
                publishedSuiteRecords: parts.map(part => String(part.id)), suiteEntrySummaries: parts};
            // The first matching row keeps the existing newest-first ordering.
            const first = records.find(item => record.publishedSuiteRecords.includes(String(item.id)));
            grouped.set(String(first.id), record);
            parts.forEach(part => claimed.add(String(part.id)));
        }
        return records.flatMap(record => grouped.has(String(record.id)) ? [grouped.get(String(record.id))]
            : claimed.has(String(record.id)) ? [] : [record]);
    };
})();
