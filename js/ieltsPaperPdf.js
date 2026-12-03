(function (root) {
    'use strict';

    const PAGE_W = 595.28;
    const PAGE_H = 841.89;
    const MARGIN = 48;
    const CONTENT_W = PAGE_W - MARGIN * 2 - 8;

    function isNwExam(exam) {
        const id = String(exam && (exam.id || exam.examId) || '');
        const title = String(exam && exam.title || '').trim();
        return /^d-(listen|read)-/.test(id) || /-NW$/.test(title);
    }

    function paperTitle(value) {
        return String(value || 'IELTS').replace(/-NW\s*$/i, '').trim() || 'IELTS';
    }

    function encodeWinAnsi(value) {
        const mapped = String(value || '')
            .replace(/\u2018|\u2019|\u2032/g, "'")
            .replace(/\u201c|\u201d/g, '"')
            .replace(/\u2013|\u2014/g, '-')
            .replace(/\u2026/g, '...')
            .replace(/\u00a0/g, ' ')
            .replace(/\u2022/g, '*')
            .replace(/\u00d7/g, 'x');
        const bytes = [];
        for (const ch of mapped) {
            const code = ch.codePointAt(0);
            if (code === 9) bytes.push(32);
            else if (code >= 32 && code <= 126) bytes.push(code);
            else if (code >= 160 && code <= 255) bytes.push(code);
            else bytes.push(63);
        }
        return bytes;
    }

    function pdfHex(value) {
        return '<' + encodeWinAnsi(value).map((byte) => byte.toString(16).padStart(2, '0')).join('') + '>';
    }

    function measure(text, size, bold) {
        if (typeof document !== 'undefined') {
            const canvas = measure.canvas || (measure.canvas = document.createElement('canvas'));
            const context = canvas.getContext('2d');
            context.font = (bold ? 'bold ' : '') + size + 'px Helvetica, Arial, sans-serif';
            return context.measureText(text).width;
        }
        return String(text || '').length * size * (bold ? 0.52 : 0.48);
    }

    function wrap(text, size, bold, width) {
        const source = String(text || '').replace(/[ \t]+/g, ' ').trim();
        if (source.includes('\n')) return source.split('\n').flatMap(line => wrap(line, size, bold, width));
        if (!source) return [''];
        const words = source.split(' ').flatMap(word => {
            if(measure(word,size,bold)<=width)return [word];
            const pieces=[];let part='';for(const ch of word){if(part&&measure(part+ch,size,bold)>width){pieces.push(part);part='';}part+=ch;}if(part)pieces.push(part);return pieces;
        });
        const lines = [];
        let line = '';
        words.forEach((word) => {
            const next = line ? line + ' ' + word : word;
            if (line && measure(next, size, bold) > width) {
                lines.push(line);
                line = word;
            } else {
                line = next;
            }
        });
        if (line) lines.push(line);
        return lines;
    }

    function richLines(runs, text, size, bold, width) {
        const lines=[], line=[];let used=0, pending=false;
        const finish=()=>{if(line.length)lines.push(line.splice(0));used=0;pending=false;};
        for(const run of runs||[{text,bold}]) {
            const strong=bold||run.bold;
            const tokens=String(run.text||'').split(/(\n|[\t \r]+)/);
            for(const token of tokens){
                if(!token)continue;
                if(token==='\n'){finish();continue;}
                if(/^\s+$/.test(token)){pending=true;continue;}
                const pieces=[];
                if(measure(token,size,strong)>width){let part='';for(const ch of token){if(part&&measure(part+ch,size,strong)>width){pieces.push(part);part='';}part+=ch;}if(part)pieces.push(part);}else pieces.push(token);
                for(const piece of pieces){
                    let prefix=pending&&line.length?' ':'';
                    if(line.length&&used+measure(prefix+piece,size,strong)>width){finish();prefix='';}
                    const value=prefix+piece;line.push({text:value,bold:strong});used+=measure(value,size,strong);pending=false;
                }
            }
        }
        finish();return lines.length?lines:[[]];
    }

    function htmlBlocks(html) {
        const doc = new DOMParser().parseFromString(html || '', 'text/html');
        const blocks = [];
        doc.querySelectorAll('script,style,button').forEach(node => node.remove());
        function textOf(node) {
            if (node.nodeType === 3) return node.textContent;
            if (node.nodeType !== 1) return '';
            const tag = node.tagName;
            if (tag === 'BR') return '\n';
            if (['INPUT','SELECT','TEXTAREA'].includes(tag)) {
                if (['radio','checkbox','hidden'].includes(node.type)) return '';
                const number = node.getAttribute('data-q') || (node.name || '').replace(/^q/, '') || node.getAttribute('placeholder') || '';
                return ' ' + (/^\d+$/.test(number) ? '(' + number + ') ' : '') + '________ ';
            }
            if (tag === 'IMG') return '';
            const text = Array.from(node.childNodes).map(textOf).join('');
            return ['P','DIV','LI'].includes(tag) ? text + '\n' : text;
        }
        function runsOf(node, bold = false) {
            if(node.nodeType===3)return [{text:node.textContent,bold}];
            if(node.nodeType!==1)return [];
            const tag=node.tagName;
            bold=bold||['B','STRONG','TH'].includes(tag)||/^(bold|[6-9]00)$/.test(node.style?.fontWeight||'');
            if(['INPUT','SELECT','TEXTAREA','BR'].includes(tag))return [{text:textOf(node),bold}];
            if(tag==='IMG')return [];
            const runs=Array.from(node.childNodes).flatMap(child=>runsOf(child,bold));
            if(['P','DIV','LI'].includes(tag))runs.push({text:'\n',bold});
            return runs;
        }
        const clean = node => textOf(node).split('\n').map(line => line.replace(/\s+/g,' ').trim()).filter(Boolean).join('\n');
        function visit(node) {
            if (node.nodeType === 3) {
                const text = node.textContent.trim();
                if (text) blocks.push({type:'text',text});
                return;
            }
            if (node.nodeType !== 1) return;
            const tag = node.tagName;
            if (tag === 'IMG') { if(node.getAttribute('src')) blocks.push({type:'image',url:node.getAttribute('src')}); return; }
            if (tag === 'TABLE') {
                const rows = Array.from(node.rows).map(row => Array.from(row.cells).map(cell => ({
                    text: clean(cell), runs:runsOf(cell), colspan: Math.max(1,cell.colSpan), rowspan: Math.max(1,cell.rowSpan), bold:cell.tagName==='TH'
                })));
                node.querySelectorAll('img').forEach(visit);
                const columnCounts=rows.map(row=>row.reduce((n,c)=>n+c.colspan,0));
                const instruction=(node.closest('.group,.question-group')||node.parentElement)?.textContent||'';
                const tableTask=/complete\s+(?:the\s+)?(?:following\s+)?table/i.test(instruction)
                    || node.querySelector('th') || (Math.max(0,...columnCounts)>=3 && rows.filter(row=>row.length>=3).length>=2);
                if(rows.length && tableTask) blocks.push({type:'table',rows});
                else rows.forEach(row=>{const text=row.map(c=>c.text).filter(Boolean).join('   ');if(text)blocks.push({type:'text',text,runs:row.flatMap((c,i)=>(i?[{text:'   ',bold:false}]:[]).concat(c.runs))});});
                return;
            }
            // Walk containers once; do not extract the same paragraph again from its descendants.
            if (node.querySelector('table,p,div,section,article,h1,h2,h3,h4,label,ul,ol')) {
                let inline = [];
                const flush = () => {const text=inline.map(r=>r.text).join('').replace(/\s+/g,' ').trim();if(text)blocks.push({type:'text',text,runs:inline});inline=[];};
                Array.from(node.childNodes).forEach(child=>{
                    if(child.nodeType===1 && /^(TABLE|P|DIV|SECTION|ARTICLE|H[1-6]|LABEL|UL|OL|IMG)$/.test(child.tagName)){flush();visit(child);}
                    else inline.push(...runsOf(child));
                });flush();return;
            }
            const text = clean(node);
            if(text) blocks.push({type:/^H[1-3]$/.test(tag)?'title':tag==='H4'?'heading':tag==='LABEL'||tag==='LI'?'option':'text',text:/^H[1-3]$/.test(tag)?paperTitle(text):text,runs:/^H[1-4]$/.test(tag)?undefined:runsOf(node)});
            node.querySelectorAll('img').forEach(visit);
        }
        Array.from(doc.body.childNodes).forEach(visit);
        return arrangePaper(blocks);
    }

    function arrangePaper(blocks) {
        const out = [];
        const plain = (block) => String(block.text || '').replace(/\s+/g, ' ').trim();
        const letterOnly = (group) => group.length > 0 && group.every((item) => /^[A-Z]$/.test(plain(item)));
        const signature = (group) => group.map(plain).join('\n');
        const isStem = (block) => !!block && (block.type === 'text' || block.type === 'heading') && /^\d{1,2}\b/.test(plain(block));
        function addBlank(block) {
            if (!block || /_{3,}/.test(block.text || '')) return;
            block.text = String(block.text || '').replace(/\s+$/, '') + '  ________';
            const runs = Array.isArray(block.runs) && block.runs.length ? block.runs.slice() : [{ text: block.text, bold: false }];
            runs.push({ text: '  ________', bold: false });
            block.runs = runs;
        }
        let index = 0;
        while (index < blocks.length) {
            if (blocks[index].type !== 'option') {
                out.push(blocks[index]);
                index += 1;
                continue;
            }
            let end = index;
            while (end < blocks.length && blocks[end].type === 'option') end += 1;
            const group = blocks.slice(index, end);
            const prev = out[out.length - 1];
            if (letterOnly(group) && isStem(prev)) {
                addBlank(prev);
                index = end;
                continue;
            }
            const sign = signature(group);
            const later = [];
            let cursor = end;
            while (isStem(prev) && cursor < blocks.length) {
                const between = [];
                let next = cursor;
                while (next < blocks.length && blocks[next].type !== 'option') {
                    between.push(blocks[next]);
                    next += 1;
                }
                if (!between.length || !isStem(between[0]) || next >= blocks.length) break;
                let finish = next;
                while (finish < blocks.length && blocks[finish].type === 'option') finish += 1;
                if (signature(blocks.slice(next, finish)) !== sign) break;
                later.push(between);
                cursor = finish;
            }
            if (later.length && isStem(prev)) {
                out.pop();
                if (!letterOnly(group)) group.forEach((item) => out.push(item));
                [prev].concat(...later).forEach((item) => {
                    if (isStem(item)) addBlank(item);
                    out.push(item);
                });
                index = cursor;
                continue;
            }
            group.forEach((item) => out.push(item));
            index = end;
        }
        return dropNumberedDuplicates(out);
    }

    function dropNumberedDuplicates(blocks) {
        const seen = new Set();
        const kept = [];
        blocks.forEach((block) => {
            const text = String(block.text || '');
            for (const match of text.matchAll(/\((\d{1,2})\)/g)) seen.add(match[1]);
            const only = text.replace(/\s+/g, ' ').trim().match(/^(\d{1,2})(?:\s+_+)?$/);
            if (only && seen.has(only[1]) && (block.type === 'text' || block.type === 'heading')) return;
            kept.push(block);
        });
        return kept;
    }

    function questionSpan(html) {
        const numbers = [...String(html || '').matchAll(/\b(?:name|data-q)=["']q?(\d+(?:[_-]\d+)*)/gi)].flatMap(match => match[1].split(/[_-]/).map(Number));
        if (!numbers.length) return '';
        return 'Questions ' + Math.min.apply(null, numbers) + '-' + Math.max.apply(null, numbers);
    }

    function sectionLabel(exam) {
        const category = String(exam.category || '').toUpperCase();
        const part = category.match(/P([1-4])/);
        return part ? 'SECTION ' + part[1] : 'SECTION';
    }

    function answerLines(answerKey) {
        const rows = [];
        const seen = new Set();
        function add(name, value) {
            const text = String(name || '').trim().replace(/\s+/g, '');
            const range = text.match(/^(?:q)?(\d+)[-_–—](\d+)$/i);
            const single = text.match(/^(?:q)?(\d+)$/i);
            const key = range ? range[1] + '-' + range[2] : single ? single[1] : '';
            if (!key || seen.has(key)) return;
            let printed = Array.isArray(value) ? value.map((item) => String(item || '').trim()).filter(Boolean).join(', ') : String(value || '');
            printed = printed.split('|').map((item) => item.trim()).filter(Boolean).join(' / ');
            if (!printed) return;
            seen.add(key);
            rows.push({ key, text: printed });
        }
        const grouped = answerKey && (answerKey.text || answerKey.single || answerKey.multiple || answerKey.matching);
        if (grouped) ['text', 'single', 'multiple', 'matching'].forEach((bucket) => Object.entries(answerKey[bucket] || {}).forEach(([name, value]) => add(name, value)));
        else Object.entries(answerKey || {}).forEach(([name, value]) => add(name, value));
        rows.sort((left, right) => Number(left.key.split('-')[0]) - Number(right.key.split('-')[0]));
        return rows.map((row) => ({ type: 'text', text: row.key.replace('-', '–') + '    ' + row.text }));
    }

    function withAnswers(blocks, answerKey) {
        const answers = answerLines(answerKey);
        if (!answers.length) return blocks;
        return blocks.concat([{ type: 'break' }, { type: 'heading', text: 'Answer Key' }], answers);
    }

    async function listeningBlocks(exam) {
        const pageUrl = root.buildResourcePath ? root.buildResourcePath(exam, 'html') : '';
        if (!pageUrl) throw new Error('找不到听力题目');
        const response = await fetch(pageUrl, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('听力题目加载失败');
        const html = await response.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const markup = doc.querySelector('#question-markup');
        const body = markup ? markup.innerHTML : '';
        if (!body.trim()) throw new Error('这份听力没有可生成的题目');
        let answerKey = {};
        const config = doc.querySelector('#exam-config');
        if (config) {
            try { answerKey = JSON.parse(config.textContent).answerKey || {}; } catch (_) {}
        }
        const base = new URL(pageUrl, root.location.href);
        return {
            kind: 'listening',
            title: paperTitle(exam.title || doc.title),
            blocks: withAnswers([
                { type: 'heading', text: sectionLabel(exam) },
                { type: 'heading', text: questionSpan(body) || 'Questions' },
                { type: 'title', text: paperTitle(exam.title || doc.title) }
            ].concat(htmlBlocks(body).filter((item) => item.type !== 'title' || paperTitle(item.text) !== paperTitle(exam.title || doc.title)).map((item) => {
                if (item.type === 'image') item.url = new URL(item.url, base).href;
                return item;
            })), answerKey)
        };
    }

    function extractRegisteredJson(text) {
        const at = text.indexOf('.register(');
        const start = text.indexOf('{', at);
        if (start < 0) throw new Error('阅读题目数据无法读取');
        let depth = 0;
        let quote = '';
        for (let index = start; index < text.length; index += 1) {
            const ch = text[index];
            if (quote) {
                if (ch === '\\') { index += 1; continue; }
                if (ch === quote) quote = '';
                continue;
            }
            if (ch === '"' || ch === "'") { quote = ch; continue; }
            if (ch === '{') depth += 1;
            else if (ch === '}') {
                depth -= 1;
                if (depth === 0) return JSON.parse(text.slice(start, index + 1));
            }
        }
        throw new Error('阅读题目数据无法读取');
    }

    async function readingBlocks(exam) {
        const id = String(exam.id || exam.examId || '');
        const manifest = root.__READING_EXAM_MANIFEST__ || {};
        const entry = manifest[id] || {};
        const script = String(entry.script || ('./' + id + '.js')).replace(/^\.\//, '');
        const url = new URL('assets/generated/reading-exams/' + script, root.location.href).href;
        const response = await fetch(url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('阅读题目加载失败');
        const data = extractRegisteredJson(await response.text());
        const passage = (data.passage && data.passage.blocks || []).map((block) => block.html || '').join('');
        const questions = (data.questionGroups || []).map((group) => (group.leadHtml || '') + (group.bodyHtml || '')).join('');
        const part = String((data.meta && data.meta.category) || exam.category || 'P1').match(/[1-3]/);
        return {
            kind: 'reading',
            title: paperTitle((data.meta && data.meta.title) || exam.title),
            blocks: withAnswers([
                { type: 'heading', text: 'READING PASSAGE ' + (part ? part[0] : '1') }
            ].concat(htmlBlocks(passage)).concat([{ type: 'heading', text: questionSpan(questions) || 'Questions' }]).concat(htmlBlocks(questions)), data.answerKey)
        };
    }

    async function jpegOf(url, maxWidth) {
        const image = new Image();
        image.decoding = 'async';
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = reject;
            image.src = url;
        });
        const scale = Math.min(1, maxWidth / Math.max(1, image.naturalWidth || image.width));
        const width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
        const height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
        ctx.drawImage(image, 0, 0, width, height);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
        return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height };
    }

    function buildPdf(model, images) {
        const pages = [];
        let ops = [];
        let y = 0;
        const styleOf = (type) => {
            if (type === 'title') return { size: 15, bold: true, gap: 16, before: 8 };
            if (type === 'heading') return { size: 12, bold: true, gap: 16, before: 10 };
            if (type === 'option') return { size: 11, bold: false, gap: 15, before: 1, indent: 16 };
            return { size: 11, bold: false, gap: 15, before: 6, indent: 0 };
        };
        function command(value) { ops.push(value); }
        function drawText(x, top, text, size, bold) {
            const font = bold ? '/F2' : '/F1';
            command('BT ' + font + ' ' + size + ' Tf 1 0 0 1 ' + x.toFixed(2) + ' ' + (PAGE_H - top).toFixed(2) + ' Tm ' + pdfHex(text) + ' Tj ET');
        }
        function drawRich(x,top,line,size) {
            for(const run of line){drawText(x,top,run.text,size,run.bold);x+=measure(run.text,size,run.bold);}
        }
        function openPage(pageNumber) {
            ops = [];
            pages.push(ops);
            drawText(MARGIN, 34, 'IELTS Practice', 13, true);
            const label = model.kind === 'listening' ? 'Listening' : 'Academic Reading';
            drawText(PAGE_W - MARGIN - measure(label, 11, true), 34, label, 11, true);
            command(MARGIN + ' ' + (PAGE_H - 46).toFixed(2) + ' m ' + (PAGE_W - MARGIN).toFixed(2) + ' ' + (PAGE_H - 46).toFixed(2) + ' l S');
            y = 64;
            if (pageNumber === 1) {
                drawText(MARGIN, y, 'Candidate Name ____________________', 11, false);
                drawText(MARGIN + 270, y, 'Candidate Number __________', 11, false);
                y += 28;
            }
        }
        function closePages() {
            pages.forEach((page, index) => {
                const label = String(index + 1);
                const x = (PAGE_W - measure(label, 10, false)) / 2;
                page.push('BT /F1 10 Tf 1 0 0 1 ' + x.toFixed(2) + ' 28 Tm ' + pdfHex(label) + ' Tj ET');
                const site = window.location.host;
                const siteX = PAGE_W - MARGIN - measure(site, 7, false);
                page.push('0.45 g BT /F1 7 Tf 1 0 0 1 ' + siteX.toFixed(2) + ' 16 Tm ' + pdfHex(site) + ' Tj ET 0 g');
            });
        }
        openPage(1);
        model.blocks.forEach((block, blockIndex) => {
            if (block.type === 'break') {
                openPage(pages.length + 1);
                return;
            }
            if (block.type === 'image') {
                const image = images.get(block.url);
                if (!image) return;
                const maxH = 470;
                const scale = Math.min(CONTENT_W / image.width, maxH / image.height, 1);
                const width = image.width * scale;
                const height = image.height * scale;
                if (y + height > PAGE_H - 56) openPage(pages.length + 1);
                const bottom = PAGE_H - (y + height);
                command('q ' + width.toFixed(2) + ' 0 0 ' + height.toFixed(2) + ' ' + MARGIN.toFixed(2) + ' ' + bottom.toFixed(2) + ' cm /' + image.name + ' Do Q');
                y += height + 12;
                return;
            }
            if (block.type === 'table') {
                const cells = [], occupied = [];
                let columns = 1;
                block.rows.forEach((row, ri) => {
                    occupied[ri] = occupied[ri] || [];
                    let col=0;
                    row.forEach(cell => {
                        while(occupied[ri][col]) col++;
                        const cs=cell.colspan||1,rs=Math.min(cell.rowspan||1,block.rows.length-ri);
                        cells.push({...cell,row:ri,col,cs,rs});
                        for(let r=ri;r<ri+rs;r++){occupied[r]=occupied[r]||[];for(let c=col;c<col+cs;c++)occupied[r][c]=true;}
                        col+=cs;columns=Math.max(columns,col);
                    });
                });
                const cw=CONTENT_W/columns, heights=block.rows.map(()=>28);
                cells.forEach(cell=>{cell.lines=richLines(cell.runs,cell.text,10,cell.bold,cw*cell.cs-14);cell.height=cell.lines.length*14+14;if(cell.rs===1)heights[cell.row]=Math.max(heights[cell.row],cell.height);});
                cells.filter(cell=>cell.rs>1).forEach(cell=>{const have=heights.slice(cell.row,cell.row+cell.rs).reduce((a,b)=>a+b,0);if(have<cell.height)heights[cell.row+cell.rs-1]+=cell.height-have;});
                y+=8;
                // Keep rows connected by merged cells on the same page.
                for(let first=0;first<heights.length;){
                    let end=first+1;
                    for(let r=first;r<end;r++) cells.filter(c=>c.row===r).forEach(c=>{end=Math.max(end,c.row+c.rs);});
                    const total=heights.slice(first,end).reduce((a,b)=>a+b,0);
                    if(total>PAGE_H-132) {
                        // Oversized merged tables use labelled cell blocks rather than clipping.
                        cells.filter(c=>c.row>=first&&c.row<end).forEach(c=>{c.lines.forEach(line=>{if(y+15>PAGE_H-56)openPage(pages.length+1);drawRich(MARGIN+7,y+10,line,10);y+=14;});y+=8;});
                    } else {
                        if(y+total>PAGE_H-56)openPage(pages.length+1);
                        const top=y;
                        cells.filter(c=>c.row>=first&&c.row<end).forEach(c=>{
                            const cy=top+heights.slice(first,c.row).reduce((a,b)=>a+b,0),h=heights.slice(c.row,c.row+c.rs).reduce((a,b)=>a+b,0),x=MARGIN+c.col*cw;
                            command('q 0.65 G 0.5 w '+x.toFixed(2)+' '+(PAGE_H-cy-h).toFixed(2)+' '+(cw*c.cs).toFixed(2)+' '+h.toFixed(2)+' re S Q');
                            c.lines.forEach((line,i)=>drawRich(x+7,cy+17+i*14,line,10));
                        });y+=total;
                    }first=end;
                }
                y+=10;return;
            }
            const style = styleOf(block.type);
            const lines = richLines(block.runs, block.text, style.size, style.bold, CONTENT_W - (style.indent || 0));
            const next = model.blocks[blockIndex+1];
            let keepNext = ['title','heading'].includes(block.type) && next?.type !== 'break' ? 36 : 0;
            if(next?.type==='option' && block.type!=='option'){for(let i=blockIndex+1;i<model.blocks.length&&model.blocks[i].type==='option';i++){const option=model.blocks[i];keepNext+=richLines(option.runs,option.text,11,false,CONTENT_W-16).length*15+1;}keepNext=Math.min(keepNext,250);}
            const height = style.before + lines.length * style.gap;
            if (y + Math.min(height, 90) + keepNext > PAGE_H - 56) openPage(pages.length + 1);
            y += style.before;
            lines.forEach((line) => {
                if (y + style.gap > PAGE_H - 56) openPage(pages.length + 1);
                drawRich(MARGIN + (style.indent || 0), y + style.size, line, style.size);
                y += style.gap;
            });
        });
        closePages();

        const objects = [];
        function add(body) { objects.push(body); return objects.length; }
        const font1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
        const font2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
        const imageIds = [];
        images.forEach((image) => {
            imageIds.push(add('<< /Type /XObject /Subtype /Image /Width ' + image.width + ' /Height ' + image.height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + image.bytes.length + ' >>\nstream\n'));
            image.stream = image.bytes;
        });
        const pageIds = [];
        const contentIds = pages.map((page, index) => {
            const stream = page.join('\n');
            const contentId = add('<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream');
            const resources = ['/Font << /F1 ' + font1 + ' 0 R /F2 ' + font2 + ' 0 R >>'];
            if (imageIds.length) {
                const names = [];
                let cursor = 0;
                images.forEach((image) => {
                    names.push('/' + image.name + ' ' + imageIds[cursor] + ' 0 R');
                    cursor += 1;
                });
                resources.push('/XObject << ' + names.join(' ') + ' >>');
            }
            pageIds.push(add('<< /Type /Page /Parent PAGES 0 R /MediaBox [0 0 ' + PAGE_W + ' ' + PAGE_H + '] /Contents ' + contentId + ' 0 R /Resources << ' + resources.join(' ') + ' >> >>'));
            return contentId;
        });
        void contentIds;
        const pagesId = add('<< /Type /Pages /Count ' + pageIds.length + ' /Kids [' + pageIds.map((id) => id + ' 0 R').join(' ') + '] >>');
        objects[pagesId - 1] = objects[pagesId - 1];
        objects.forEach((body, index) => {
            if (typeof body === 'string') objects[index] = body.replace('Parent PAGES 0 R', 'Parent ' + pagesId + ' 0 R');
        });
        const catalog = add('<< /Type /Catalog /Pages ' + pagesId + ' 0 R >>');

        const chunks = [latin1('%PDF-1.4\n')];
        const offsets = [0];
        objects.forEach((body, index) => {
            offsets.push(byteLength(chunks));
            const header = (index + 1) + ' 0 obj\n';
            if (typeof body === 'string' && body.endsWith('stream\n')) {
                const image = [...images.values()][imageIds.indexOf(index + 1)];
                chunks.push(latin1(header + body), image.stream, latin1('\nendstream\nendobj\n'));
            } else {
                chunks.push(latin1(header + body + '\nendobj\n'));
            }
        });
        const xref = byteLength(chunks);
        let table = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
        for (let index = 1; index < offsets.length; index += 1) {
            table += String(offsets[index]).padStart(10, '0') + ' 00000 n \n';
        }
        chunks.push(latin1(table + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root ' + catalog + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF'));
        return concat(chunks);
    }

    function latin1(value) {
        const out = new Uint8Array(value.length);
        for (let index = 0; index < value.length; index += 1) out[index] = value.charCodeAt(index) & 255;
        return out;
    }

    function byteLength(chunks) {
        return chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    }

    function concat(chunks) {
        const out = new Uint8Array(byteLength(chunks));
        let offset = 0;
        chunks.forEach((chunk) => { out.set(chunk, offset); offset += chunk.length; });
        return out;
    }

    async function download(exam) {
        const model = String(exam.type || '').toLowerCase() === 'listening' || String(exam.id || '').indexOf('d-listen-') === 0
            ? await listeningBlocks(exam)
            : await readingBlocks(exam);
        const images = new Map();
        let imageCount = 0;
        for (const block of model.blocks) {
            if (block.type !== 'image' || images.has(block.url)) continue;
            try {
                imageCount += 1;
                const jpeg = await jpegOf(block.url, CONTENT_W * 2.5);
                jpeg.name = 'Im' + imageCount;
                images.set(block.url, jpeg);
            } catch (_) {
                throw new Error('题目图片加载失败，请重试下载，避免导出缺图试卷');
            }
        }
        const bytes = buildPdf(model, images);
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = paperTitle(model.title).replace(/[\\/:*?"<>|]+/g, ' ') + '.pdf';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    root.IeltsPaperPdf = { isNwExam, download, buildPdf, htmlBlocks, extractRegisteredJson, answerLines };
})(typeof window !== 'undefined' ? window : globalThis);
