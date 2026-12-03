(() => {
    document.addEventListener('wheel', (event) => {
        if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.shiftKey
            || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
        const row = event.target.closest?.('.practice-nav .part-nav-questions');
        if (!row || row.scrollWidth <= row.clientWidth) return;
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1;
        const previous = row.scrollLeft;
        row.scrollLeft += event.deltaY * unit;
        if (row.scrollLeft !== previous) event.preventDefault();
    }, { passive: false });
})();
