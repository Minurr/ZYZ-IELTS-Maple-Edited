"""Word documents for graded essays, including every comment, replacement and deletion."""
from datetime import datetime, timezone
import io
import re
import zipfile

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'


def xml_text(value):
    text = str(value or '')
    return (text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
            .replace('"', '&quot;'))


def normalize_marks(raw, length):
    marks = []
    if not isinstance(raw, list):
        return marks
    for item in raw[:300]:
        if not isinstance(item, dict):
            continue
        kind = item.get('kind')
        if kind not in ('comment', 'replace', 'delete'):
            kind = 'comment'
        try:
            start, end = int(item.get('from')), int(item.get('to'))
        except (TypeError, ValueError):
            continue
        start, end = max(0, start), min(length, end)
        if end <= start:
            continue
        marks.append(dict(
            id=len(marks), kind=kind, **{'from': start, 'to': end},
            note=str(item.get('note') or '')[:500],
            replacement=str(item.get('replacement') or '')[:2000],
        ))
    return marks


def kind_label(kind):
    return {'comment': '批注', 'replace': '替换', 'delete': '删除'}.get(kind, '批注')


def comment_lines(mark, essay):
    quote = essay[mark['from']:mark['to']]
    lines = [kind_label(mark['kind']), '原文：' + quote]
    if mark['kind'] == 'replace':
        lines.append('改为：' + (mark['replacement'] or '（未填写替换内容）'))
    elif mark['kind'] == 'delete':
        lines.append('处理：整段删除，原文仍保留并加删除线。')
    if mark['note']:
        lines.append('说明：' + mark['note'])
    return lines


class Document:
    def __init__(self):
        self.parts = ['<w:body>']
        self.open = False

    def close_p(self):
        if self.open:
            self.parts.append('</w:p>')
            self.open = False

    def ensure(self):
        if not self.open:
            self.parts.append('<w:p>')
            self.open = True

    def run(self, text, bold=False, strike=False, color=None, highlight=False):
        buffer = []

        def flush():
            if not buffer:
                return
            self.ensure()
            props = []
            if bold:
                props.append('<w:b/>')
            if strike:
                props.append('<w:strike/>')
            if color:
                props.append('<w:color w:val="%s"/>' % color)
            if highlight:
                props.append('<w:highlight w:val="yellow"/>')
            style = '<w:rPr>%s</w:rPr>' % ''.join(props) if props else ''
            self.parts.append('<w:r>%s<w:t xml:space="preserve">%s</w:t></w:r>' % (style, xml_text(''.join(buffer))))
            buffer.clear()

        for char in str(text or ''):
            if char == '\n':
                flush()
                self.close_p()
            elif char == '\r' or (ord(char) < 32 and char != '\t'):
                continue
            else:
                buffer.append(char)
        flush()

    def paragraph(self, text, bold=False):
        self.close_p()
        self.run(text, bold=bold)
        self.close_p()

    def marker(self, xml):
        self.ensure()
        self.parts.append(xml)

    def finish(self):
        self.close_p()
        self.parts.append(
            '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
            '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body>'
        )
        return ''.join(self.parts)


def build_marked_docx(essay, marks, info):
    essay = str(essay or '')
    marks = normalize_marks(marks, len(essay))
    info = info or {}
    doc = Document()
    doc.paragraph(info.get('title') or '作文批改', bold=True)
    meta = [info.get('student') or '', info.get('kind') or '', info.get('when') or '']
    doc.paragraph(' · '.join(item for item in meta if item))
    scores = info.get('scores') or {}
    labels = [('总分', 'overall'), ('TA/TR', 'ta'), ('CC', 'cc'), ('LR', 'lr'), ('GRA', 'gra')]
    score_text = '　'.join('%s %s' % (label, scores[key]) for label, key in labels if scores.get(key) is not None)
    doc.paragraph(score_text or '尚未给出小分')
    if info.get('comment'):
        doc.paragraph('总评', bold=True)
        doc.paragraph(info['comment'])
    doc.paragraph('作文正文', bold=True)

    cuts = sorted({0, len(essay), *(mark['from'] for mark in marks), *(mark['to'] for mark in marks)})
    if not essay:
        doc.paragraph('（这份作答没有内容）')
    for index, pos in enumerate(cuts):
        ending = sorted((mark for mark in marks if mark['to'] == pos), key=lambda mark: mark['to'] - mark['from'])
        for mark in ending:
            doc.marker('<w:commentRangeEnd w:id="%d"/>' % mark['id'])
            doc.marker(
                '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr>'
                '<w:commentReference w:id="%d"/></w:r>' % mark['id']
            )
            if mark['kind'] == 'replace' and mark['replacement']:
                doc.run(mark['replacement'], color='1B7F4E')
        starting = sorted((mark for mark in marks if mark['from'] == pos), key=lambda mark: mark['to'] - mark['from'], reverse=True)
        for mark in starting:
            doc.marker('<w:commentRangeStart w:id="%d"/>' % mark['id'])
        if index + 1 >= len(cuts):
            continue
        chunk = essay[pos:cuts[index + 1]]
        covering = [mark for mark in marks if mark['from'] <= pos and mark['to'] >= cuts[index + 1]]
        strike = any(mark['kind'] in ('delete', 'replace') for mark in covering)
        comment_only = bool(covering) and not strike
        doc.run(chunk, strike=strike, color='A33B32' if strike else None, highlight=comment_only)

    author = xml_text(info.get('teacher') or '教师')
    initials = xml_text((info.get('teacher') or '师')[:1])
    comments = ['<w:comments xmlns:w="%s">' % W]
    now = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    for mark in marks:
        comments.append('<w:comment w:id="%d" w:author="%s" w:date="%s" w:initials="%s">' % (mark['id'], author, now, initials))
        for line in comment_lines(mark, essay):
            comments.append('<w:p><w:r><w:t xml:space="preserve">%s</w:t></w:r></w:p>' % xml_text(line))
        comments.append('</w:comment>')
    comments.append('</w:comments>')

    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="%s">%s</w:document>' % (W, doc.finish())
    )
    content_types = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>
</Types>'''
    rels = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>'''
    document_rels = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>
</Relationships>'''
    styles = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="%s"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="21"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:rPr><w:sz w:val="16"/><w:color w:val="5B7F6A"/></w:rPr></w:style></w:styles>''' % W
    blob = io.BytesIO()
    with zipfile.ZipFile(blob, 'w', compression=zipfile.ZIP_DEFLATED) as package:
        package.writestr('[Content_Types].xml', content_types)
        package.writestr('_rels/.rels', rels)
        package.writestr('word/document.xml', document)
        package.writestr('word/styles.xml', styles)
        package.writestr('word/comments.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + ''.join(comments))
        package.writestr('word/_rels/document.xml.rels', document_rels)
    return blob.getvalue()


def download_name(title, student):
    raw = '%s-%s-批改.docx' % (student or '学生', title or '作文')
    cleaned = re.sub(r'[\\/:*?"<>|\r\n]+', ' ', raw).strip()
    return cleaned[:80] or '作文批改.docx'
