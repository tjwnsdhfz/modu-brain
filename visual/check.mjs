import assert from 'node:assert/strict';
import console from 'node:console';
import { readFileSync } from 'node:fs';
import * as modules from 'node:module';
import process from 'node:process';
import { URL } from 'node:url';
import vm from 'node:vm';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const context = vm.createContext({});
vm.runInContext(read('logic.js'), context, { filename: 'logic.js' });
const lab = context.ModuLab;
const plain = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => assert.deepEqual(plain(a), plain(b));
const base = lab.experiment();
const alt = lab.experiment(lab.initial(true));
const before = lab.sampleAnalysis;
const counts = x => x.insights.counts;
same(counts(base), { new: 2, changed: 1, stable: 1, resolved: 1 });
same(counts(alt), { new: 3, changed: 1, stable: 0, resolved: 2 });
assert.equal(base.insights.contradictions.length, 1);
assert.match(base.insights.contradictions[0].reason, /허용.*금지/);
assert.equal(alt.directScore, 20 / 49);
assert.equal(alt.latest.decisions[1].id, undefined);
assert.equal(alt.rows[1].status, 'new');
assert.ok(alt.rows.some(r => r.item?.previousIndex === 0 && r.status === 'resolved'));
assert.equal(base.rows[0].similarity, 2 / 3);
same(base.rows[0].item.changedFields, ['decision', 'status']);
same(base.rows.filter(r => r.kind === 'perspective').map(r => r.status), ['changed', 'stable', 'changed']);
same(base.rows.filter(r => r.kind === 'question').map(r => r.status), ['stable', 'new', 'resolved', 'resolved']);
assert.equal(base.nodes.filter(n => !n.side && !n.citation && n.kind === 'decision').length, 2);

const ranges = {
  '0-decision-0': [0, 261, 324], '0-perspective-0': [0, 106, 151],
  '1-decision-0': [1, 25, 52], '1-decision-1': [2, 20, 54],
  '1-decision-2': [3, 22, 44], '1-decision-3': [4, 0, 22],
  '1-perspective-0': [1, 0, 24], '1-perspective-1': [2, 0, 19], '1-perspective-2': [3, 0, 21],
  '1-question-0': [3, 45, 67], '1-question-1': [4, 23, 36],
};
for (const node of base.nodes) {
  const position = ranges[node.key];
  if (!position) assert.equal(node.citation, null);
  else {
    const [i, start, end] = position;
    assert.equal(node.citation.record, base.records[i]);
    same([node.citation.start, node.citation.end], [start, end]);
    assert.equal(base.records[i].text.slice(start, end), node.evidence[0].quote);
  }
}
assert.equal(alt.rows[1].right.citation.end, 53);
for (const quote of ['', '원문과 다른 문장', '민지']) {
  assert.equal(lab.locate([{ id: 'a', text: '민지와 민지' }], { sourceRecordId: 'a', quote }), null);
}
assert.equal(lab.locate(base.records, { sourceRecordId: 'wrong', quote: '민지는' }), null);

const decision = (text, id) => ({ decision: text, id, reason: '이유', status: 'confirmed' });
const snap = (...items) => ({ decisions: items, summary: {} });
const boundary = [];
// 왼쪽 12쌍, 공통 8쌍. 오른쪽의 서로 다른 두 글자 묶음 수를 12, 13, 14로 바꾼다.
for (const [tail, score, expected] of [
  ['qrst', 16 / 24, ['changed']], ['qrstu', 0.64, ['changed']], ['qrstuv', 16 / 26, ['new', 'resolved']],
]) {
  const left = 'abcdefghijklm';
  const right = 'abcdefghi' + tail;
  assert.equal(lab.textSimilarity(left, right), score);
  const pair = [snap(decision(left)), snap(decision(right))];
  boundary.push(pair);
  same(lab.deriveDecisionLifecycle(...pair).map(item => item.status), expected);
}
assert.equal(lab.textSimilarity('Ａ b!', 'ab'), 1);
assert.equal(lab.textSimilarity('…', ' '), 0);
const explicit = [snap(decision('가나다', 'A'), decision('라마바', 'B')), snap(decision('라마바', 'A'))];
assert.equal(lab.deriveDecisionLifecycle(...explicit)[0].previousIndex, 0);
boundary.push(explicit);
const reuse = [snap(decision('가나다')), snap(decision('가나다'), decision('가나다'))];
same(lab.deriveDecisionLifecycle(...reuse).map(d => d.status), ['stable', 'new']);
boundary.push(reuse);
console.log('인용 11개 위치·근거 누락 7개, 유사도 16/24·16/25·16/26, ID 우선·중복 연결 방지 확인');

const cases = [];
for (const alternate of [false, true]) {
  for (let mask = 0; mask < 16; mask++) {
    const args = lab.initial(alternate);
    args.forEach((a, i) => { a.included = Boolean(mask & (1 << i)); });
    const r = lab.experiment(args);
    cases.push(r);
    const [a, b, c, d] = args.map(x => Number(x.included));
    const stable = alternate ? 0 : b;
    same(counts(r), { new: c + d + (alternate ? b : 0), changed: a, stable, resolved: 3 - a - stable });
    assert.equal(r.insights.contradictions.length, c * d);
    assert.equal(r.nodes.length, 9 + 2*a + 2*b + 3*c + 2*d);
    for (const node of r.nodes) {
      assert.ok(node.edge);
      if (!node.evidence.length) { assert.equal(node.citation, null); continue; }
      const { record, start, end, quote } = node.citation;
      assert.equal(quote, node.evidence[0].quote);
      assert.equal(record.text.slice(start, end), quote);
      assert.equal(record.id, node.evidence[0].sourceRecordId);
      assert.notEqual(record.included, false);
    }
  }
}
const scope = before.decisions.find(item => item.id === 'decision-result-scope').decision;
const edits = ['   ', '입력창을 없앤다.', 'MVP는 사용자가 직접 텍스트를 붙여 넣는 방식으로 시작한다!',
  '발표용 지식맵에서 실명 표시를 금지한다.', scope, scope.replace('구성한다', '정리한다')];
for (const edit of edits) {
  const args = lab.initial();
  args[1].decision = edit;
  const r = lab.experiment(args);
  cases.push(r);
  assert.equal(r.records[2].text, base.records[2].text);
  assert.equal(r.latest.decisions.length, edit.trim() ? 4 : 3);
  if (edit.trim()) assert.equal(r.rows[1].right.citation, null);
}
console.log(`기본·반례 발언 조합 32건 및 문장 편집 ${edits.length}건 확인`);

const ts = modules.stripTypeScriptTypes;
function fromSource(name, names, imports = {}) {
  const code = ts(read('../src/' + name + '.ts')).replace(/^import .*$/gm, '').replace(/^export /gm, '');
  return vm.runInNewContext(code + '\n;({' + names + '})', imports);
}
if (process.features.typescript || ts) {
  const original = process.features.typescript ? await import('../src/utils/agentInsights.ts')
    : fromSource('utils/agentInsights', 'deriveAgentInsights,deriveDecisionLifecycle,detectContradictionCandidates');
  for (const pair of boundary) same(lab.deriveDecisionLifecycle(...pair), original.deriveDecisionLifecycle(...pair));
  for (const r of cases) {
    same(r.insights, original.deriveAgentInsights(before, r.latest));
    same(r.insights.contradictions, original.detectContradictionCandidates(r.latest));
  }
  console.log(`원본 agentInsights.ts 대조 통과 · 회의 ${cases.length}건 및 경계·우선순위 ${boundary.length}건`);
  if (ts) {
    const sample = fromSource('data/sampleAnalysis', 'sampleInput,sampleAnalysis');
    assert.equal(sample.sampleInput, lab.sampleInput);
    for (const key of ['summary', 'projectTitle', 'participants', 'decisions', 'questions', 'knowledgeMap']) {
      same(sample.sampleAnalysis[key], before[key]);
    }
    const graph = fromSource('utils/thoughtGraph', 'buildThoughtGraph', { deriveAgentInsights: original.deriveAgentInsights });
    const comparison = fromSource('utils/analysisComparison', 'compareAnalyses');
    for (const r of cases) {
      same(r.graphs[0], graph.buildThoughtGraph(before));
      same(r.graphs[1], graph.buildThoughtGraph(r.latest, { previousResult: before }));
      same(lab.compareAnalyses(before, r.latest), comparison.compareAnalyses(before, r.latest));
    }
    console.log('원본 표본·thoughtGraph.ts·analysisComparison.ts 대조 통과');
  }
} else console.log('Node의 TypeScript 형식 제거 미지원 · 원본 TS 대조 생략');

// 실제 app.js의 이벤트를 렌더러 없이 실행한다. CSS 배치 검사는 별도다.
const html = read('index.html');
assert.doesNotMatch(html, /type=["']module|https?:|\bfetch\s*\(/i);
assert.match(html, /src="logic\.js"[^]*src="app\.js"/);
assert.ok(html.includes('바깥쪽 선은 회의 주제 ‘' + before.projectTitle + '’'));
const style = read('style.css');
assert.match(style, /min-height: 44px/);
assert.match(style, /prefers-reduced-motion: reduce/);
assert.match(style, /max-width: 620px/);
assert.doesNotMatch(style, /@import|url\(/i);
let focused;
class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.events = {};
    this.attributes = {};
    this.className = '';
  }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  set textContent(s) { this.replaceChildren(s); }
  get textContent() { return this.children.map(c => typeof c === 'string' ? c : c.textContent).join(''); }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, fn) { this.events[name] = fn; }
  click() { this.events.click(); }
  focus() { focused = this; }
  scrollIntoView() {}
  all() { return [this, ...this.children.flatMap(c => c instanceof Element ? c.all() : [])]; }
}
const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element('div')]));
const get = key => elements[key];
const items = (key, cls) => get(key).all().filter(e => e.className.split(' ').includes(cls));
context.document = { createElement: tag => new Element(tag), getElementById: get };
vm.runInContext(read('app.js'), context, { filename: 'app.js' });
const initialCounts = get('counts').textContent;
assert.equal(initialCounts, '결정 변화신규 2건변경 1건유지 1건해결 1건');
assert.equal(get('error').hidden, true);
const mark = () => [...get('original').all(), ...get('lines').all()].filter(e => e.tag === 'mark').map(e => e.textContent);
const activeNodes = () => items('diagram', 'node').filter(e => e.attributes['aria-pressed'] === 'true');
const quotes = () => [...items('original', 'quote'), ...items('lines', 'quote')];
assert.equal(get('original').textContent, lab.sampleInput);
assert.equal(quotes().length, 11);
items('diagram', 'related')[0].click();
same(mark(), [lab.speeches[0].opinion]);
items('diagram', 'related')[0].click();
same(mark(), [lab.speeches[0].decision]);
for (const cls of ['node', 'arm']) {
  const targets = items('diagram', cls);
  assert.equal(targets.length, base.nodes.length);
  targets.forEach((b, i) => {
    b.click();
    const cite = base.nodes[i].citation;
    same(mark(), cite ? [cite.quote] : []);
    assert.equal(activeNodes().length, 1);
    const trace = items('diagram', 'trace').find(e => !e.hidden);
    const relation = '주제와의 관계 · ' + base.nodes[i].edge.relation;
    assert.ok(trace.textContent.includes(relation));
    if (cls === 'arm') assert.ok(b.attributes['aria-label'].includes(relation));
    if (cite) {
      const source = quotes().find(e => e.textContent === cite.quote);
      assert.ok(trace.textContent.includes((cite.start + 1) + '–' + cite.end + '번째 글자'));
      trace.all().find(e => e.className === 'back').click();
      assert.equal(focused, source);
      source.click();
      assert.equal(focused, items('diagram', 'node')[i]);
      assert.equal(activeNodes()[0], focused);
    }
  });
}
items('diagram', 'link').forEach((b, i) => {
  b.click();
  const row = base.rows[i];
  same(mark().sort(), [row.left, row.right].flatMap(n => n?.citation ? [n.citation.quote] : []).sort());
});
get('toggle').click();
assert.match(get('counts').textContent, /변경 0건유지 1건해결 2건/);
assert.equal(items('diagram', 'node').length, 16);
items('lines', 'include').slice(1).forEach(b => b.click());
assert.equal(items('diagram', 'node').length, 9);
assert.equal(get('conflict-count').textContent, '0쌍');
get('alternate').click();
assert.match(get('counts').textContent, /신규 3건변경 1건유지 0건해결 2건/);
assert.match(get('outcome').textContent, /이전 직접 입력 결정과 유사도 0\.408 .*신규.*해결/);
const editor = get('lines').all().find(e => e.id === 'edit-1');
editor.value = scope;
editor.events.input();
for (const minji of [true, false]) {
  if (!minji) get('toggle').click();
  const outcome = get('outcome').textContent;
  assert.ok(outcome.includes(scope));
  assert.match(outcome, /정규화한 문장 일치 · 유사도 1\.000 · 이유 변경/);
  assert.doesNotMatch(outcome, /0\.083|직접 입력/);
}
editor.value = scope.replace('구성한다', '정리한다');
editor.events.input();
assert.ok(get('outcome').textContent.includes(scope));
assert.ok(get('outcome').textContent.includes('유사도 기준 통과 · 유사도 ' +
  lab.textSimilarity(scope, editor.value).toFixed(3) + ' · 문장·이유 변경'));
get('toggle').click();
editor.value = lab.speeches[1].decision;
editor.events.input();
assert.ok(get('outcome').textContent.includes(before.decisions[0].decision));
assert.match(get('outcome').textContent, /서준 · 유지 .*정규화한 문장 일치 · 유사도 1\.000 · 세 항목 동일/);
assert.equal(get('counts').textContent, initialCounts);
assert.match(activeNodes()[0].textContent, /근거 없음/);
assert.equal(mark().length, 0);
editor.value = lab.speeches[3].decision;
editor.events.input();
assert.equal(get('conflict-count').textContent, '2쌍');
items('conflicts', 'check')[0].click();
same(mark(), []);
items('conflicts', 'check')[3].click();
same(mark(), [lab.speeches[3].decision]);
editor.value = '';
editor.events.input();
assert.match(get('counts').textContent, /유지 0건해결 2건/);
get('reset').click();
assert.equal(get('counts').textContent, initialCounts);
assert.equal(get('lines').all().find(e => e.id === 'edit-1').value, lab.speeches[1].decision);
assert.equal(get('conflict-count').textContent, '1쌍');
items('conflicts', 'check')[1].click();
same(mark(), [lab.speeches[3].decision]);
console.log('화면 모의 검사 통과 · 노드 18개, 주제 연결선 18개, 비교선 12개, 원문 왕복·편집·발언 제외·초기화 (브라우저 배치 미검사)');
console.log('서준의 연결 대상별 설명 확인 · 분석 결과 결정 1.000(이유 변경), 직접 입력 결정 1.000(유지), 반례 0.408(신규·해결)');

const svg = read('preview.svg');
assert.doesNotMatch(svg, /\bhref\s*=|<script|<image|url\(|@import/i);
for (const [id, r] of [['base', base], ['alternate', alt]]) {
  const { new: added, changed, stable, resolved } = counts(r);
  const value = '신규 ' + added + '건 · 변경 ' + changed + '건 · 유지 ' + stable + '건 · 해결 ' + resolved + '건';
  assert.ok(svg.includes('id="' + id + '">' + value + '</text>'));
}
const cite = base.rows[0].right.citation;
for (const s of [cite.quote, base.rows[0].left.text, (cite.start + 1) + '–' + cite.end + '번째 글자',
  '상충 후보 ' + base.insights.contradictions.length + '쌍', alt.directScore.toFixed(3) + ' &lt; 0.64',
  base.rows[1].left.text, lab.reworded]) assert.ok(svg.includes(s), s);
console.log('preview.svg의 두 집계·문장·인용 위치·상충 후보·유사도 확인 완료');
