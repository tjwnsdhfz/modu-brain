/* global document */
(() => {
  'use strict';
  const lab = globalThis.ModuLab;
  const $ = id => document.getElementById(id);
  const labels = { new: '신규', changed: '변경', stable: '유지', resolved: '해결' };
  const kinds = { decision: '결정', perspective: '의견', question: '질문' };
  const fields = { decision: '문장', reason: '이유', status: '상태' };
  const side = ['이전', '다음'];
  let inputs = lab.initial();
  let result;
  const views = new Map();
  const editors = [];
  const traces = [];

  function el(tag, cls, text) {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text != null) element.textContent = text;
    return element;
  }
  function button(cls, text, action) {
    const b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', action);
    return b;
  }
  function jump(target) {
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  }
  function explain(row) {
    if (row.status === 'resolved') return '이전 분석에만 있음 · 실제 해결 여부는 알 수 없습니다.';
    if (row.status === 'new') return '연결된 이전 항목이 없습니다.';
    if (row.kind !== 'decision') return row.kind === 'perspective' ? '같은 이름의 참여자 관점 비교' : '같은 질문 문장의 이유와 담당 비교';
    const changed = row.item.changedFields.map(key => fields[key]).join('·');
    return row.matchedBy +
      ' · 유사도 ' + row.similarity.toFixed(3) + ' · ' + (changed ? changed + ' 변경' : '세 항목 동일');
  }
  function select(nodes, goToGraph = false) {
    const keys = new Set(nodes.map(node => node.key));
    for (const [key, view] of views) {
      const active = keys.has(key);
      for (const b of [view.node, view.arm, view.source]) {
        if (b) b.setAttribute('aria-pressed', String(active));
      }
      if (view.source) {
        const quote = view.data.citation.quote;
        view.source.replaceChildren(active ? el('mark', '', quote) : quote);
      }
    }
    for (const { row, trace, link } of traces) {
      const selected = [row.left, row.right].filter(n => n && keys.has(n.key));
      link.setAttribute('aria-pressed', String(selected.length > 0));
      trace.hidden = !selected.length;
      trace.replaceChildren();
      if (!selected.length) continue;
      trace.append(el('strong', '', labels[row.status] + ' · ' + explain(row)));
      for (const n of selected) {
        const cite = n.citation;
        const line = el('div', 'proof');
        line.append(el('p', '', side[n.side] + ' · 주제와의 관계 · ' + n.edge.relation +
          (n.kind === 'decision' ? ' · ' + n.summary : '')));
        if (!cite) {
          line.append(el('p', 'missing', '근거 없음 · 해당 항목에 정확히 일치하는 인용이 없습니다.'));
        } else {
          const range = cite.record.title + ' · ' + (cite.start + 1) + '–' + cite.end + '번째 글자';
          line.append(el('p', 'range', range), el('q', '', cite.quote),
            button('back', '원문 위치로', () => jump(views.get(n.key).source)));
          if (n.side) {
            for (const other of result.rows) {
              const target = other.right;
              if (target !== n && target?.citation?.record === cite.record) {
                line.append(button('back related', '같은 발언의 ' + kinds[target.kind] + ' · ' +
                  labels[other.status], () => select([target], true)));
              }
            }
          }
        }
        trace.append(line);
      }
    }
    if (goToGraph && nodes[0]) jump(views.get(nodes[0].key).node);
  }

  function branch(n, sideIndex) {
    if (!n) return el('div', 'absent', sideIndex ? '다음 회의에 없음' : '이전 회의에 없음');
    const box = el('div', 'branch side' + sideIndex);
    const arm = button('arm', '', () => select([n]));
    arm.title = '주제와의 관계 · ' + n.edge.relation;
    arm.setAttribute('aria-label', side[sideIndex] + ' 회의 · ' + arm.title + ' · ' + n.text);
    const node = button('node', '', () => select([n]));
    const source = n.citation ? (n.side ? n.citation.record.title : '기록 인용') : '근거 없음';
    node.append(el('span', 'meta' + (n.citation ? '' : ' missing'), side[sideIndex] + ' · ' + source),
      el('span', 'sentence', n.text));
    box.append(arm, node);
    views.set(n.key, { data: n, node, arm });
    return box;
  }
  function drawGraph() {
    const diagram = $('diagram');
    diagram.replaceChildren();
    traces.length = 0;
    views.clear();
    let group;
    for (const row of result.rows) {
      const title = kinds[row.kind];
      if (group !== row.kind) {
        group = row.kind;
        const heading = el('h3', 'columns');
        heading.append(el('span', '', '이전 회의'), el('strong', '', title), el('span', '', '다음 회의'));
        diagram.append(heading);
      }
      const line = el('div', 'pair ' + row.status);
      const pair = [row.left, row.right].filter(Boolean);
      const link = button('link', '', () => select(pair));
      link.setAttribute('aria-label', title + ' ' + labels[row.status] + ' · ' + pair.map(n => n.text).join(' → '));
      link.append(el('span', '', labels[row.status]));
      line.append(branch(row.left, 0), link, branch(row.right, 1));
      const trace = el('div', 'trace');
      trace.setAttribute('aria-live', 'polite');
      diagram.append(line, trace);
      traces.push({ row, trace, link });
    }
    $('conflict-count').textContent = result.conflicts.length + '쌍';
    const box = $('conflicts');
    box.replaceChildren();
    for (const { candidate, pair } of result.conflicts) {
      box.append(el('p', '', candidate.reason));
      for (const n of pair) {
        const origin = n.citation?.record.title ?? '근거 없음';
        box.append(button('check', origin + ' · ' + n.label, () => select([n], true)));
      }
    }
  }

  function buildInputs() {
    $('lines').replaceChildren();
    editors.length = 0;
    inputs.forEach((input, i) => {
      const part = el('div', 'speech');
      const heading = el('div', 'speech-head');
      const include = button('include', '', () => toggle(i));
      heading.append(el('strong', '', (i + 1) + ' · ' + lab.speeches[i].actor), include);
      const words = el('div', 'words');
      const edit = el('details');
      const summary = el('summary', '', '결정 문장 편집');
      const textarea = el('textarea');
      textarea.id = 'edit-' + i;
      textarea.rows = 3;
      textarea.maxLength = 72;
      textarea.value = input.decision;
      const label = el('label', '', lab.speeches[i].actor + '의 분석 문장');
      label.htmlFor = textarea.id;
      const help = el('p', '', '72자 이내 · 원문과 다르면 근거 없음, 비우면 결정만 제외됩니다.');
      help.id = 'help-' + i;
      const feedback = el('p', 'feedback');
      feedback.setAttribute('aria-live', 'polite');
      const local = button('local', '', () => jump($('counts')));
      textarea.setAttribute('aria-describedby', help.id);
      textarea.addEventListener('input', () => {
        input.decision = textarea.value;
        update(i);
      });
      edit.append(summary, label, textarea, help, feedback);
      part.append(heading, words, edit, local);
      $('lines').append(part);
      editors.push({ include, words, textarea, feedback, local });
    });
  }
  function writeRecord(record, container) {
    container.replaceChildren();
    let pos = 0;
    const links = result.nodes.filter(n => n.citation?.record === record)
      .sort((a, b) => a.citation.start - b.citation.start);
    for (const n of links) {
      const { start, end, quote } = n.citation;
      if (start > pos) container.append(record.text.slice(pos, start));
      const source = button('quote', quote, () => select([n], true));
      source.setAttribute('aria-label', kinds[n.kind] + '로 이동 · ' + quote);
      views.get(n.key).source = source;
      container.append(source);
      pos = end;
    }
    if (pos < record.text.length) container.append(record.text.slice(pos));
  }
  function update(preferred = 0) {
    result = lab.experiment(inputs);
    drawGraph();
    writeRecord(result.records[0], $('original'));
    const active = inputs.filter(x => x.included).length;
    let chosen;
    let seojunRow;
    let index = 0;
    editors.forEach(({ include, words, textarea, feedback, local }, i) => {
      const { included, decision, original } = inputs[i];
      const record = result.records[i + 1];
      include.textContent = included ? '포함됨' : '제외됨';
      include.setAttribute('aria-pressed', String(included));
      include.setAttribute('aria-label', record.title + ' 포함');
      textarea.disabled = !included;
      words.className = included ? 'words' : 'words muted';
      writeRecord(record, words);
      let message = included ? '빈 문장 · 결정 제외' : '제외된 발언입니다. 포함하면 편집할 수 있습니다.';
      if (included && decision.trim()) {
        const row = result.rows.find(row => row.kind === 'decision' && row.right?.index === index);
        index++;
        message = labels[row.status] + ' · ' + (decision === original ? '원문 일치' : '근거 없음');
        if (i === 1) seojunRow = row;
        if (i === preferred) chosen = row.right;
      }
      feedback.textContent = message;
      local.hidden = i !== preferred;
      local.textContent = '결정 변화 보기 · ' + message;
    });
    $('toggle').textContent = inputs[0].included ? '민지 발언 제외' : '민지 발언 포함';
    const { counts } = result.insights;
    $('counts').replaceChildren(el('strong', '', '결정 변화'));
    for (const [key, value] of Object.entries(counts)) {
      $('counts').append(el('span', key, labels[key] + ' ' + value + '건'));
    }
    const direct = inputs[1];
    const privacy = result.rows.find(row => row.item?.previousId === 'decision-privacy-copy');
    let message = '민지의 발언을 빼면 개인정보 안내 결정과 민지의 의견이 이전 회의에만 남습니다.';
    if (!active) message = '모든 발언이 빠졌습니다. 발언을 다시 포함하거나 초기화하세요.';
    else if (seojunRow && (preferred === 1 || direct.decision !== lab.speeches[1].decision)) {
      if (seojunRow.left) {
        message = '서준 · ' + labels[seojunRow.status] + ' · 이전 결정 “' + seojunRow.left.text +
          '” · ' + explain(seojunRow);
      } else {
        message = '서준 · ID 없음 · 이전 직접 입력 결정과 유사도 ' + result.directScore.toFixed(3) +
          ' (기준 0.64) · 신규';
        const split = result.rows.some(row => row.status === 'resolved' && row.item?.previousId === 'decision-direct-input');
        if (direct.decision === lab.reworded && split) {
          message += ' · 뜻은 같아도 새 표현은 신규, 이전 표현은 해결로 갈라집니다.';
        }
      }
    } else if (!inputs[0].included || !inputs[0].decision.trim()) {
      message = '개인정보 안내 결정 · ' + labels[privacy.status] + ' · ' + explain(privacy);
    } else if (inputs[0].decision !== inputs[0].original) {
      message = '민지의 결정 · ' + explain(privacy);
    }
    $('outcome').textContent = '발언 ' + active + '/' + inputs.length + '개 포함 · ' + message;
    const defaultNode = chosen || result.nodes.find(n => n.side) || result.rows[0].left;
    select([defaultNode]);
  }
  function toggle(i) {
    inputs[i].included = !inputs[i].included;
    update(i);
  }
  function start(alternate) {
    inputs = lab.initial(alternate);
    buildInputs();
    update(alternate ? 1 : 0);
  }
  $('reset').addEventListener('click', () => start(false));
  $('toggle').addEventListener('click', () => toggle(0));
  $('alternate').addEventListener('click', () => start(true));
  start(false);
  $('error').hidden = true;
})();

