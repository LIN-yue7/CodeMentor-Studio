"""Describe the last 200 project observations with explicit numerators and denominators."""
from collections import Counter
from datetime import datetime, timezone
from io import BytesIO
from zipfile import ZipFile, ZIP_DEFLATED
from xml.etree import ElementTree as ET

AXES = ('语法复查', '入口执行', '用例验证', '边界与数据', '控制与作用域', '类型与接口')
TOPIC_AXIS = {
    'index':3, 'key':3, 'division':3, 'range':3, 'alias':3, 'iterator':3,
    'return':4, 'condition':4, 'default':4, 'name':4, 'indent':4, 'syntax':4,
    'attribute':5, 'integer':5, 'types':5, 'split':5, 'precision':5, 'identity':5, 'eof':5, 'import':5,
}


def summarize(name, events):
    counts = [[0, 0] for _ in AXES]
    errors = Counter()
    for e in events:
        kind, concept = e.get('kind', ''), e.get('concept', '')
        if kind in ('syntax-error', 'syntax-rechecked'):
            counts[0][kind == 'syntax-error'] += 1
            if kind == 'syntax-error':
                errors[e['message']] += 1
        if kind.startswith('execution-'):
            state = e.get('run_status')
            if state in ('completed', 'runtime-error', 'syntax-error'):
                counts[1][state != 'completed'] += 1
            totals = e.get('totals') or {}
            counts[2][0] += totals.get('passed', 0)
            counts[2][1] += totals.get('failed', 0)
        if kind == 'practice-first-answer' and concept in TOPIC_AXIS:
            correct = e.get('attempt', {}).get('correct')
            if isinstance(correct, bool):
                counts[TOPIC_AXIS[concept]][not correct] += 1
                if not correct:
                    errors[concept] += 1
    return dict(project=name, created=datetime.now(timezone.utc).isoformat(), events=len(events),
                axes=[dict(label=label, positive=a, total=a+b) for label,(a,b) in zip(AXES,counts)],
                errors=[dict(label=k,count=v) for k,v in errors.most_common(12)])


def word_report(data):
    ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    def tag(s): return '{'+ns+'}'+s
    doc = ET.Element(tag('document'))
    body = ET.SubElement(doc,tag('body'))
    def para(text):
        line = ET.SubElement(body,tag('p'))
        ET.SubElement(ET.SubElement(line,tag('r')),tag('t')).text = text
    para(data['project']+' · 学习诊断报告')
    para('生成时间 '+data['created']+'，统计最近 '+str(data['events'])+' 条项目记录。')
    para('各维度展示可核对的观察比例。没有记录的维度暂不评分。')
    for axis in data['axes']:
        para(f"{axis['label']}　{axis['positive']} / {axis['total']}" if axis['total'] else axis['label']+'　尚无记录')
    para('易错概念')
    for item in data['errors']: para(f"{item['label']}　{item['count']} 次")
    if not data['errors']: para('尚无已记录的误区。')
    buf = BytesIO()
    with ZipFile(buf,'w',ZIP_DEFLATED) as archive:
        archive.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        archive.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        archive.writestr('word/document.xml',ET.tostring(doc,encoding='utf-8',xml_declaration=True))
    return buf.getvalue()
