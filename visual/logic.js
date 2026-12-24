// 오프라인용 JS. 원본 TS의 형식 표기와 모듈 문법을 제거했다.
(() => {
'use strict';

// src/utils/agentInsights.ts
const CONFLICT_PAIRS = [
  ["허용", "금지"],
  ["포함", "제외"],
  ["공개", "비공개"],
  ["유지", "삭제"],
  ["진행", "중단"],
  ["도입", "폐기"],
  ["사용", "미사용"],
  ["활성화", "비활성화"],
  ["enable", "disable"],
  ["allow", "forbid"],
];

const NEGATION_PATTERN = /(?:하지\s*않|하지\s*말|않(?:는|기로|는다|다)?|아니|금지|제외|중단|취소|폐기|비공개|비활성화|미사용|없(?:는|다)?|\b(?:no|not|never|without|disable|forbid)\b)/giu;

function deriveAgentInsights(
  previous,
  latest,
) {
  const decisionLifecycle = deriveDecisionLifecycle(previous, latest);
  const contradictions = detectContradictionCandidates(latest);
  const counts = {
    new: 0,
    changed: 0,
    stable: 0,
    resolved: 0,
  };
  decisionLifecycle.forEach((item) => {
    counts[item.status] += 1;
  });
  return { decisionLifecycle, contradictions, counts };
}

function deriveDecisionLifecycle(
  previous,
  latest,
) {
  const before = previous?.decisions ?? [];
  const after = latest.decisions ?? [];
  const usedBefore = new Set();
  const lifecycle = [];

  after.forEach((current, currentIndex) => {
    const match = findPreviousDecision(current, before, usedBefore);
    if (!match) {
      lifecycle.push(toLifecycleItem(current, currentIndex, latest, "new"));
      return;
    }
    usedBefore.add(match.index);
    const changedFields = changedDecisionFields(match.item, current);
    lifecycle.push({
      ...toLifecycleItem(current, currentIndex, latest, changedFields.length > 0 ? "changed" : "stable"),
      previousId: decisionIdentity(match.item, match.index),
      previousIndex: match.index,
      previousObservedAt: previous?.summary.generatedAt,
      changedFields,
    });
  });

  before.forEach((item, previousIndex) => {
    if (usedBefore.has(previousIndex)) return;
    lifecycle.push({
      id: decisionIdentity(item, previousIndex),
      status: "resolved",
      label: item.decision,
      previousId: decisionIdentity(item, previousIndex),
      previousIndex,
      previousObservedAt: previous?.summary.generatedAt,
      changedFields: [],
      agentConfidence: item.agentConfidence,
    });
  });
  return lifecycle;
}

function detectContradictionCandidates(
  result,
) {
  const candidates = [];
  for (let leftIndex = 0; leftIndex < result.decisions.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < result.decisions.length; rightIndex += 1) {
      const left = result.decisions[leftIndex];
      const right = result.decisions[rightIndex];
      const conflict = contradictionReason(left.decision, right.decision);
      if (!conflict) continue;
      const leftDecisionId = decisionIdentity(left, leftIndex);
      const rightDecisionId = decisionIdentity(right, rightIndex);
      candidates.push({
        id: `contradiction_${stableKey([leftDecisionId, rightDecisionId].sort().join("\u0000"))}`,
        leftDecisionId,
        rightDecisionId,
        leftLabel: left.decision,
        rightLabel: right.decision,
        reason: conflict.reason,
        confidence: conflict.confidence,
        evidence: uniqueEvidence([...(left.evidence ?? []), ...(right.evidence ?? [])]),
      });
    }
  }
  return candidates;
}

function findPreviousDecision(
  current,
  previous,
  used,
) {
  const available = previous
    .map((item, index) => ({ item, index }))
    .filter(({ index }) => !used.has(index));
  const explicit = current.id
    ? available.find(({ item }) => item.id === current.id)
    : undefined;
  if (explicit) return explicit;

  const normalized = canonicalText(current.decision);
  const exact = available.find(({ item }) => canonicalText(item.decision) === normalized);
  if (exact) return exact;

  const similar = available
    .map((candidate) => ({
      ...candidate,
      similarity: textSimilarity(candidate.item.decision, current.decision),
    }))
    .sort((left, right) => right.similarity - left.similarity)[0];
  return similar && similar.similarity >= 0.64 ? similar : undefined;
}

function toLifecycleItem(
  item,
  currentIndex,
  result,
  status,
) {
  const id = decisionIdentity(item, currentIndex);
  return {
    id,
    status,
    label: item.decision,
    currentId: id,
    currentIndex,
    observedAt: result.summary.generatedAt,
    changedFields: [],
    agentConfidence: item.agentConfidence,
  };
}

function changedDecisionFields(previous, latest) {
  const changed = [];
  if (canonicalText(previous.decision) !== canonicalText(latest.decision)) changed.push("decision");
  if (canonicalText(previous.reason) !== canonicalText(latest.reason)) changed.push("reason");
  if (previous.status !== latest.status) changed.push("status");
  return changed;
}

function contradictionReason(left, right) {
  for (const [positive, negative] of CONFLICT_PAIRS) {
    const leftOrientation = orientation(left, positive, negative);
    const rightOrientation = orientation(right, positive, negative);
    if (leftOrientation === 0 || rightOrientation === 0 || leftOrientation === rightOrientation) continue;
    const leftContext = removeTerms(left, positive, negative);
    const rightContext = removeTerms(right, positive, negative);
    const contextSimilarity = textSimilarity(leftContext, rightContext);
    if (contextSimilarity >= 0.32 && hasSharedContextToken(leftContext, rightContext)) {
      return {
        reason: `같은 맥락에서 '${positive}'와 '${negative}'가 함께 감지되었습니다. 원문 근거를 확인해 주세요.`,
        confidence: Math.min(0.95, Math.round((0.72 + contextSimilarity * 0.2) * 100) / 100),
      };
    }
  }

  const leftNegative = hasNegation(left);
  const rightNegative = hasNegation(right);
  if (leftNegative === rightNegative) return undefined;
  const similarity = textSimilarity(stripNegation(left), stripNegation(right));
  if (similarity < 0.7) return undefined;
  return {
    reason: "매우 비슷한 결정 문장에서 상반된 부정 표현이 감지되었습니다. 확정 전에 원문 근거를 확인해 주세요.",
    confidence: Math.min(0.88, Math.round((0.55 + similarity * 0.28) * 100) / 100),
  };
}

function orientation(value, positive, negative) {
  const normalized = value.toLocaleLowerCase("ko-KR");
  if (normalized.includes(negative)) return -1;
  if (normalized.includes(positive)) return 1;
  return 0;
}

function removeTerms(value, ...terms) {
  return terms.reduce(
    (current, term) => current.split(term).join(" "),
    value.toLocaleLowerCase("ko-KR"),
  );
}

function hasSharedContextToken(left, right) {
  const ignored = new Set(["mvp", "기능", "기능은", "기능을", "한다", "하기로", "결정", "결정한다"]);
  const tokens = (value) => new Set(
    value
      .normalize("NFKC")
      .toLocaleLowerCase("ko-KR")
      .split(/[^\p{L}\p{N}]+/gu)
      .map((item) => item.trim())
      .filter((item) => item.length >= 2 && !ignored.has(item)),
  );
  const leftTokens = tokens(left);
  const rightTokens = tokens(right);
  return [...leftTokens].some((item) => rightTokens.has(item));
}

function hasNegation(value) {
  NEGATION_PATTERN.lastIndex = 0;
  return NEGATION_PATTERN.test(value);
}

function stripNegation(value) {
  NEGATION_PATTERN.lastIndex = 0;
  return value.replace(NEGATION_PATTERN, " ");
}

function decisionIdentity(item, index) {
  return item.id || `decision_${stableKey(canonicalText(item.decision) || String(index))}`;
}

function textSimilarity(left, right) {
  const leftValue = canonicalText(left);
  const rightValue = canonicalText(right);
  if (!leftValue || !rightValue) return 0;
  if (leftValue === rightValue) return 1;
  const leftParts = ngrams(leftValue, 2);
  const rightParts = ngrams(rightValue, 2);
  let overlap = 0;
  leftParts.forEach((value) => {
    if (rightParts.has(value)) overlap += 1;
  });
  return (2 * overlap) / (leftParts.size + rightParts.size);
}

function ngrams(value, size) {
  if (value.length <= size) return new Set([value]);
  return new Set(Array.from({ length: value.length - size + 1 }, (_, index) => (
    value.slice(index, index + size)
  )));
}

function canonicalText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase("ko-KR")
    .replace(/[\p{P}\p{S}\s]+/gu, "");
}

function stableKey(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function uniqueEvidence(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.sourceRecordId}\u0000${item.quote}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// src/utils/analysisComparison.ts (정규화와 키 생성은 위 함수 공유)
function compareAnalyses(
  previous,
  latest,
) {
  if (!previous || !latest) return [];
  const before = toSnapshot(previous);
  const after = toSnapshot(latest);
  const beforeById = new Map(before.map((item) => [item.id, item]));
  const afterById = new Map(after.map((item) => [item.id, item]));
  const changes = [];

  for (const item of after) {
    const old = beforeById.get(item.id);
    if (!old) changes.push({ id: item.id, label: item.label, kind: "added" });
    else if (old.fingerprint !== item.fingerprint) {
      changes.push({ id: item.id, label: item.label, kind: "changed" });
    }
  }
  for (const item of before) {
    if (!afterById.has(item.id)) {
      changes.push({ id: item.id, label: item.label, kind: "resolved" });
    }
  }
  return changes;
}

function toSnapshot(result) {
  return [
    ...result.decisions.map((item) => ({
      id: `decision:${stableKey(canonicalText(item.decision))}`,
      label: item.decision,
      fingerprint: JSON.stringify([
        canonicalText(item.decision),
        canonicalText(item.reason),
        item.status,
      ]),
    })),
    ...result.questions.map((item) => ({
      id: `question:${stableKey(canonicalText(item.question))}`,
      label: item.question,
      fingerprint: JSON.stringify([
        canonicalText(item.question),
        canonicalText(item.reason),
        canonicalText(item.ownerHint),
      ]),
    })),
    ...result.participants.map((item) => ({
      id: `perspective:${stableKey(canonicalText(item.actor))}`,
      label: `관점 · ${item.actor}`,
      fingerprint: JSON.stringify([
        canonicalText(item.actor),
        canonicalText(item.role),
        canonicalText(item.focus),
        canonicalText(item.concern),
        canonicalText(item.question),
      ]),
    })),
  ];
}


// src/utils/thoughtGraph.ts (배치는 화면에서 두 시점을 같은 행에 정렬)
const MAX_THOUGHT_NODES = 100;
const MAX_THOUGHT_EDGES = 180;


const kindForMapNode = {
  topic: "topic",
  person: "perspective",
  role: "perspective",
  decision: "decision",
  question: "question",
};

function buildThoughtGraph(
  input,
  options = {},
) {
  if (!("knowledgeMap" in input)) return buildFromKnowledgeMap(input);

  const result = input;
  const insights = deriveAgentInsights(options.previousResult, result);
  const lifecycleByCurrentIndex = new Map(
    insights.decisionLifecycle
      .filter((item) => item.currentIndex !== undefined)
      .map((item) => [item.currentIndex, item]),
  );
  const contradictionIdsByLabel = new Map();
  insights.contradictions.forEach((candidate) => {
    for (const label of [candidate.leftLabel, candidate.rightLabel]) {
      const key = normalize(label);
      contradictionIdsByLabel.set(key, [
        ...(contradictionIdsByLabel.get(key) ?? []),
        candidate.id,
      ]);
    }
  });
  const map = result.knowledgeMap ?? { nodes: [], links: [] };
  const topicNode = map.nodes.find((node) => node.type === "topic");
  const root = {
    id: thoughtId("topic", topicNode?.id || result.projectTitle || "project"),
    kind: "topic",
    label: result.projectTitle || topicNode?.label || "프로젝트 맥락",
    summary:
      topicNode?.summary ||
      result.summary?.overview?.[0] ||
      "기록에서 확인한 생각을 한곳에 연결한 중심 주제입니다.",
    evidence: topicNode?.evidence ?? [],
    agentConfidence: topicNode?.agentConfidence,
    observedAt: result.summary?.generatedAt,
  };

  const participants = (result.participants ?? []).map((item, index) => ({
    id: thoughtId("perspective", item.id || `${item.actor}-${index}`),
    kind: "perspective",
    label: item.actor || `참여자 ${index + 1}`,
    summary: joinSummary([item.role, item.focus, item.concern]),
    evidence: item.evidence ?? [],
    agentConfidence: item.agentConfidence,
    observedAt: result.summary?.generatedAt,
  }));
  const decisions = (result.decisions ?? []).map((item, index) => {
    const lifecycle = lifecycleByCurrentIndex.get(index);
    return {
      id: thoughtId("decision", item.id || `${item.decision}-${index}`),
      kind: "decision",
      label: item.decision || `결정 ${index + 1}`,
      summary: joinSummary([statusLabel(item.status), item.reason]),
      evidence: item.evidence ?? [],
      agentConfidence: item.agentConfidence,
      lifecycle: lifecycle?.status,
      observedAt: lifecycle?.observedAt ?? result.summary?.generatedAt,
      previousObservedAt: lifecycle?.previousObservedAt,
      contradictionIds: contradictionIdsByLabel.get(normalize(item.decision)),
    };
  });
  const resolvedDecisions = insights.decisionLifecycle.flatMap((lifecycle) => {
    if (lifecycle.status !== "resolved" || lifecycle.previousIndex === undefined) return [];
    const previous = options.previousResult?.decisions[lifecycle.previousIndex];
    if (!previous) return [];
    return [{
      id: thoughtId("decision", `resolved-${lifecycle.previousId || lifecycle.id}`),
      kind: "decision",
      label: previous.decision,
      summary: joinSummary(["이전 분석 이후 해결되었거나 더 이상 감지되지 않음", previous.reason]),
      evidence: previous.evidence ?? [],
      agentConfidence: previous.agentConfidence,
      lifecycle: "resolved",
      observedAt: lifecycle.previousObservedAt,
      previousObservedAt: lifecycle.previousObservedAt,
    }];
  });
  const questions = (result.questions ?? []).map((item, index) => ({
    id: thoughtId("question", item.id || `${item.question}-${index}`),
    kind: "question",
    label: item.question || `질문 ${index + 1}`,
    summary: joinSummary([item.reason, item.ownerHint ? `확인: ${item.ownerHint}` : ""]),
    evidence: item.evidence ?? [],
    agentConfidence: item.agentConfidence,
    observedAt: result.summary?.generatedAt,
  }));
  const terms = (result.keyTerms ?? []).map((item, index) => ({
    id: thoughtId("term", item.id || `${item.term}-${index}`),
    kind: "term",
    label: item.term || `핵심어 ${index + 1}`,
    summary: item.meaning || "분석에서 반복해 확인된 핵심 개념입니다.",
    evidence: item.evidence ?? [],
    agentConfidence: item.agentConfidence,
    observedAt: result.summary?.generatedAt,
  }));

  const nodes = [root, ...participants, ...decisions, ...resolvedDecisions, ...questions, ...terms];
  const mappedIds = mapMapNodes(map.nodes, root, participants, decisions, questions);
  const additionalNodes = [];

  map.nodes.forEach((node, index) => {
    if (mappedIds.has(node.id)) return;
    const id = thoughtId(kindForMapNode[node.type], `map-${node.id || index}`);
    mappedIds.set(node.id, id);
    additionalNodes.push({
      id,
      kind: kindForMapNode[node.type],
      label: node.label || `연결된 생각 ${index + 1}`,
      summary: node.summary || "분석 지식맵에서 확인된 연결 정보입니다.",
      evidence: node.evidence ?? [],
      agentConfidence: node.agentConfidence,
      lifecycle: node.lifecycle,
      observedAt: node.observedAt ?? result.summary?.generatedAt,
      previousObservedAt: node.previousObservedAt,
      contradictionIds: node.contradictionIds,
    });
  });
  nodes.push(...additionalNodes);

  const edges = [];
  map.links.forEach((link) => {
    const from = mappedIds.get(link.from);
    const to = mappedIds.get(link.to);
    if (from && to && from !== to) addEdge(edges, from, to, link.relation || "연결");
  });

  for (const node of nodes) {
    if (node.id === root.id) continue;
    if (edges.some((edge) => (
      (edge.from === root.id && edge.to === node.id) ||
      (edge.from === node.id && edge.to === root.id)
    ))) continue;
    addEdge(edges, root.id, node.id, defaultRelation(node.kind));
  }

  return capThoughtGraph({ nodes, edges });
}

function buildFromKnowledgeMap(map) {
  const nodes = map.nodes.map((node, index) => ({
    id: thoughtId(kindForMapNode[node.type], node.id || `${node.label}-${index}`),
    kind: kindForMapNode[node.type],
    label: node.label || `연결된 생각 ${index + 1}`,
    summary: node.summary || "분석 지식맵에서 확인된 연결 정보입니다.",
    evidence: node.evidence ?? [],
    agentConfidence: node.agentConfidence,
    lifecycle: node.lifecycle,
    observedAt: node.observedAt,
    previousObservedAt: node.previousObservedAt,
    contradictionIds: node.contradictionIds,
  }));
  const idMap = new Map(map.nodes.map((node, index) => [node.id, nodes[index].id]));
  const edges = [];
  map.links.forEach((link) => {
    const from = idMap.get(link.from);
    const to = idMap.get(link.to);
    if (from && to && from !== to) addEdge(edges, from, to, link.relation || "연결");
  });
  return capThoughtGraph({ nodes, edges });
}

function capThoughtGraph(graph) {
  const unique = uniqueNodes(graph.nodes);
  const root = unique.find((node) => node.kind === "topic");
  const remaining = unique.filter((node) => node.id !== root?.id);
  const buckets = (["perspective", "term", "decision", "question", "topic"])
    .map((kind) => remaining.filter((node) => node.kind === kind));
  const prioritizedNodes = root ? [root] : [];

  while (prioritizedNodes.length < MAX_THOUGHT_NODES && buckets.some((bucket) => bucket.length > 0)) {
    for (const bucket of buckets) {
      const next = bucket.shift();
      if (next) prioritizedNodes.push(next);
      if (prioritizedNodes.length === MAX_THOUGHT_NODES) break;
    }
  }
  const nodes = prioritizedNodes.slice(0, MAX_THOUGHT_NODES);
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edgeIds = new Set();
  const edges = graph.edges.filter((edge) => {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to) || edge.from === edge.to) return false;
    if (edgeIds.has(edge.id)) return false;
    edgeIds.add(edge.id);
    return true;
  }).slice(0, MAX_THOUGHT_EDGES);
  return { nodes, edges };
}

function mapMapNodes(
  mapNodes,
  root,
  participants,
  decisions,
  questions,
) {
  const result = new Map();
  const used = new Set();
  const pools = {
    person: participants,
    role: participants,
    decision: decisions,
    question: questions,
  };

  mapNodes.forEach((node) => {
    if (node.type === "topic") {
      result.set(node.id, root.id);
      return;
    }
    const pool = pools[node.type] ?? [];
    const match = pool.find((candidate) => !used.has(candidate.id) && nodeMatches(node, candidate))
      ?? pool.find((candidate) => !used.has(candidate.id));
    if (match) {
      result.set(node.id, match.id);
      used.add(match.id);
    }
  });
  return result;
}

function nodeMatches(node, candidate) {
  const nodeValues = [node.label, node.summary].map(normalize).filter(Boolean);
  const candidateValues = [candidate.label, candidate.summary].map(normalize).filter(Boolean);
  return nodeValues.some((left) => candidateValues.some((right) => (
    left === right || (left.length >= 4 && right.includes(left)) || (right.length >= 4 && left.includes(right))
  )));
}

function thoughtId(kind, value) {
  const compact = String(value)
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `brain-${kind}-${compact || "unknown"}`;
}

function addEdge(edges, from, to, relation) {
  const key = `${from}\u0000${to}\u0000${relation}`;
  if (edges.some((edge) => edge.id === key)) return;
  edges.push({ id: key, from, to, relation });
}

function uniqueNodes(nodes) {
  const seen = new Set();
  return nodes.filter((node) => {
    if (seen.has(node.id)) return false;
    seen.add(node.id);
    return true;
  });
}

function normalize(value) {
  return String(value || "").toLocaleLowerCase("ko-KR").replace(/[^\p{L}\p{N}]+/gu, "");
}

function joinSummary(values) {
  return values.map((value) => value?.trim()).filter(Boolean).join(" · ") || "구조화된 생각입니다.";
}

function statusLabel(status) {
  return { confirmed: "확정", tentative: "검토 중", unclear: "불명확" }[status];
}

function defaultRelation(kind) {
  return {
    topic: "중심 주제",
    perspective: "관점 제공",
    decision: "결정으로 구체화",
    question: "확인 필요",
    term: "핵심 개념",
  }[kind];
}

// src/data/sampleAnalysis.ts (비교 대상 외 핵심어, 온보딩 등은 제외)
const sampleInput = `프로젝트명: 캠퍼스 공모전 서비스 기획

오늘 회의에서 우리 팀은 대학생 공모전 준비 과정에 흩어진 회의록, 자료 조사, 멘토 피드백을 한곳에서 이해할 수 있게 만드는 서비스를 논의했다.

민지는 첫 화면에서 사용자가 무엇을 입력해야 하는지 바로 이해해야 한다고 말했다. 서준은 단순한 회의 요약처럼 보이면 차별점이 약하므로 결정 배경과 미해결 질문을 함께 보여줘야 한다고 제안했다. 현우는 발표 때 지식맵이 중요하지만 노드가 많으면 복잡해질 수 있다고 우려했다.

팀은 MVP에서 메신저 자동 연동과 실시간 녹음은 제외하고, 사용자가 직접 붙여 넣은 기록을 분석하기로 결정했다. 다음 회의까지 입력 화면, 분석 결과, 신규 팀원 온보딩 요약을 준비하기로 했다.

아직 지식맵 노드 수 제한, 개인정보 안내 위치, 발표용 예시 데이터 범위는 결정되지 않았다.`;

const evidence = (quote) => [{
  sourceRecordId: "sample-meeting",
  sourceTitle: "공모전 기획 회의",
  quote,
}];

const sampleAnalysis = {
  projectTitle: "캠퍼스 공모전 서비스 기획",
  summary: {
    projectTitle: "캠퍼스 공모전 서비스 기획",
    overview: [
      "팀 기록이 여러 곳에 흩어져 공동 맥락을 잃는 문제를 해결한다.",
      "결정 배경, 참여자 관점, 미해결 질문을 원문 근거와 연결한다.",
      "MVP는 사용자가 직접 붙여 넣은 텍스트 분석에 집중한다.",
    ],
    sourceLength: sampleInput.length,
    generatedAt: "2026-07-11T00:00:00.000Z",
  },
  keyTerms: [],
  decisions: [
    {
      id: "decision-direct-input",
      decision: "MVP는 사용자가 직접 텍스트를 붙여 넣는 방식으로 시작한다.",
      reason: "자동 연동과 실시간 녹음은 초기 구현 범위를 크게 늘린다.",
      status: "confirmed",
      evidence: evidence("팀은 MVP에서 메신저 자동 연동과 실시간 녹음은 제외하고, 사용자가 직접 붙여 넣은 기록을 분석하기로 결정했다."),
    },
    {
      id: "decision-result-scope",
      decision: "분석 결과는 결정 배경과 미해결 질문을 중심으로 구성한다.",
      reason: "일반 회의 요약과 구분되는 핵심 가치이기 때문이다.",
      status: "confirmed",
    },
    {
      id: "decision-privacy-copy",
      decision: "개인정보 안내 문구 위치는 다음 회의에서 확정한다.",
      reason: "원문 저장 전에 민감정보 취급을 명확히 알려야 한다.",
      status: "tentative",
    },
  ],
  participants: [
    {
      id: "participant-minji",
      actor: "민지",
      role: "사용자 흐름",
      focus: "첫 화면의 입력 행동을 쉽게 이해시키기",
      concern: "사용자가 무엇을 넣어야 하는지 모르면 이탈할 수 있음",
      question: "샘플 입력을 어느 시점에 보여줄 것인가?",
      evidence: evidence("민지는 첫 화면에서 사용자가 무엇을 입력해야 하는지 바로 이해해야 한다고 말했다."),
    },
    {
      id: "participant-seojun",
      actor: "서준",
      role: "서비스 차별화",
      focus: "요약을 넘어 결정 배경과 질문을 보여주기",
      concern: "기존 회의 요약 도구와 차이가 약해질 수 있음",
      question: "결정 배경을 한 화면에서 어떻게 강조할 것인가?",
    },
    {
      id: "participant-hyunwoo",
      actor: "현우",
      role: "시각화",
      focus: "사람, 주제, 결정, 질문을 지식맵으로 연결하기",
      concern: "노드가 많아지면 맵을 이해하기 어려워질 수 있음",
      question: "MVP 지식맵의 노드 수를 몇 개로 제한할 것인가?",
    },
  ],
  questions: [
    { id: "question-node-limit", question: "지식맵 노드 수를 어떻게 제한할 것인가?", reason: "복잡도가 핵심 맥락보다 먼저 보일 수 있다.", ownerHint: "시각화 담당" },
    { id: "question-privacy", question: "개인정보 주의 문구를 어디에 배치할 것인가?", reason: "원문 저장 전에 이용자가 위험을 인지해야 한다.", ownerHint: "사용자 흐름 담당" },
    { id: "question-demo-data", question: "발표용 예시 데이터는 어떤 프로젝트로 통일할 것인가?", reason: "시연이 하나의 상황에 집중되어야 이해하기 쉽다.", ownerHint: "서비스 차별화 담당" },
  ],
  knowledgeMap: {
    nodes: [
      { id: "topic", label: "공동 맥락 손실", type: "topic", summary: "기록이 흩어져 팀이 서로 다른 이해를 갖는 문제" },
      { id: "decision", label: "직접 입력 MVP", type: "decision", summary: "초기 범위를 텍스트 붙여넣기 분석으로 제한" },
      { id: "person-seojun", label: "서준", type: "person", summary: "서비스 차별화와 발표 메시지 담당" },
      { id: "person-hyunwoo", label: "현우", type: "person", summary: "지식맵 시각화와 화면 흐름 담당" },
      { id: "question", label: "남은 질문", type: "question", summary: "노드 수, 개인정보 안내, 예시 데이터" },
    ],
    links: [
      { from: "topic", to: "decision", relation: "MVP 범위로 축소" },
      { from: "person-seojun", to: "topic", relation: "차별화 제안" },
      { from: "person-hyunwoo", to: "question", relation: "시각화 위험 제기" },
      { from: "decision", to: "question", relation: "다음 검증 필요" },
    ],
  },
};

// 실험용 후속 회의. 인용은 발언 단위 레코드에서만 찾는다.
const [direct, , privacy] = sampleAnalysis.decisions;
const reworded = "첫 버전은 이용자가 글을 복사해 붙여넣는 방식으로 출발한다.";
const speeches = [
  {
    actor: "민지", opinion: "입력하기 전에 개인정보 안내가 보여야 해요.",
    decision: "개인정보 안내 문구 위치는 입력창 위로 확정한다.",
    id: privacy.id, reason: privacy.reason,
    focus: "입력보다 먼저 개인정보 안내 보여주기",
  },
  {
    actor: "서준", opinion: "결정 배경과 질문을 계속 보여줘요.",
    decision: direct.decision, reason: direct.reason,
    focus: sampleAnalysis.participants[1].focus,
  },
  {
    actor: "현우", opinion: "발표 때 누가 제안했는지 알아야 해요.",
    decision: "발표용 지식맵에서 실명 표시를 허용한다.",
    reason: "제안자를 표시해 발표 때 출처를 밝힌다.",
    focus: "발표에서 제안자의 이름 보여주기",
    question: sampleAnalysis.questions[0],
  },
  {
    actor: "팀장", decision: "발표용 지식맵에서 실명 표시를 금지한다.",
    reason: "외부 발표에서 신원을 보호한다.",
    question: { id: "question-alias", question: "발표 때 가명을 쓸까요?",
      reason: "발표용 이름 표기 기준이 필요하다.", ownerHint: "팀장" },
  },
];

function initial(alternate = false) {
  return speeches.map((item, index) => {
    const original = alternate && index === 1 ? reworded : item.decision;
    return { included: true, original, decision: original };
  });
}

function locate(records, ref) {
  const record = records.find(item => item.id === ref?.sourceRecordId);
  if (!record || !ref.quote?.trim()) return null;
  const start = record.text.indexOf(ref.quote);
  if (start < 0 || start !== record.text.lastIndexOf(ref.quote)) return null;
  return { record, start, end: start + ref.quote.length, quote: ref.quote };
}

function meeting(inputs) {
  const records = [{ id: "sample-meeting", text: sampleInput, title: "이전 회의" }];
  const latest = {
    projectTitle: sampleAnalysis.projectTitle, summary: { generatedAt: "2026-07-18T00:00:00.000Z" },
    participants: [], decisions: [], questions: [], keyTerms: [],
    knowledgeMap: { nodes: [{ id: "topic", type: "topic", label: sampleAnalysis.projectTitle }], links: [] },
  };
  inputs.forEach(({ included, decision, original }, i) => {
    const item = speeches[i];
    const id = "line-" + i;
    const title = "발언 " + (i + 1) + " · " + item.actor;
    const text = [item.opinion, original, item.question?.question].filter(Boolean).join(" ");
    const record = { id, title, text, included };
    records.push(record);
    if (!included) return;
    const cite = quote => [{ sourceRecordId: id, sourceTitle: title, quote }];
    if (item.focus) {
      const person = sampleAnalysis.participants[i];
      latest.participants.push({ ...person, focus: item.focus, evidence: cite(item.opinion) });
    }
    if (decision.trim()) {
      latest.decisions.push({
        ...(item.id ? { id: item.id } : {}), decision, reason: item.reason, status: "confirmed",
        // 편집한 요약에 원문 인용을 자동으로 붙이지 않는다.
        evidence: decision === original ? cite(original) : [],
      });
    }
    if (item.question) latest.questions.push({ ...item.question, evidence: cite(item.question.question) });
  });
  return { records, latest };
}

// 결정은 생애 주기, 의견과 질문은 compareAnalyses의 키와 지문으로 짝짓는다.
function experiment(inputs = initial()) {
  const { records, latest } = meeting(inputs);
  const insights = deriveAgentInsights(sampleAnalysis, latest);
  const graphs = [buildThoughtGraph(sampleAnalysis), buildThoughtGraph(latest, { previousResult: sampleAnalysis })];
  const changes = compareAnalyses(sampleAnalysis, latest);
  const rows = [];
  const snapshots = [sampleAnalysis, latest];
  const indexed = graphs.map((graph, side) => {
    const root = graph.nodes.find(n => n.kind === "topic");
    const groups = {};
    for (const n of graph.nodes) {
      if (n.lifecycle === "resolved") continue; // 이전 열에 한 번만 표시
      const edge = graph.edges.find(e => (e.from === root.id && e.to === n.id) ||
        (e.from === n.id && e.to === root.id));
      const list = groups[n.kind] ??= [];
      const index = list.length;
      const citation = locate(records, n.evidence[0]);
      list.push({ ...n, side, edge, index, citation, key: side + "-" + n.kind + "-" + index,
        text: n.kind === "perspective" ? n.label + " · " + snapshots[side].participants[index].focus : n.label });
    }
    return groups;
  });
  const [before, after] = indexed;
  for (const item of insights.decisionLifecycle) {
    const left = before.decision[item.previousIndex];
    const right = after.decision?.[item.currentIndex];
    const similarity = left && right ? textSimilarity(left.label, right.label) : undefined;
    const matchedBy = left && right && (
      latest.decisions[right.index].id === item.previousId ? "ID 일치" :
      canonicalText(left.label) === canonicalText(right.label) ? "정규화한 문장 일치" : "유사도 기준 통과"
    );
    rows.push({ kind: "decision", left, right, status: item.status, similarity, item, matchedBy });
  }
  for (const kind of ["perspective", "question"]) {
    const key = node => kind + ":" + stableKey(canonicalText(node.label));
    const previous = new Map(before[kind].map(n => [key(n), n]));
    for (const right of after[kind] ?? []) {
      const id = key(right);
      const left = previous.get(id);
      const status = !left ? "new" : changes.some(c => c.id === id && c.kind === "changed") ? "changed" : "stable";
      rows.push({ kind, left, right, status });
      previous.delete(id);
    }
    for (const left of previous.values()) rows.push({ kind, left, status: "resolved" });
  }
  const nodes = rows.flatMap(row => [row.left, row.right].filter(Boolean));
  // 같은 문장이 여러 번 등장해도 원본의 쌍 순서와 각 결정의 위치를 보존한다.
  const conflicts = [];
  for (let i = 0; i < latest.decisions.length; i++) {
    for (let j = i + 1; j < latest.decisions.length; j++) {
      if (contradictionReason(latest.decisions[i].decision, latest.decisions[j].decision)) {
        conflicts.push({ candidate: insights.contradictions[conflicts.length],
          pair: [after.decision[i], after.decision[j]] });
      }
    }
  }
  const directScore = textSimilarity(direct.decision, inputs[1].decision);
  return { records, latest, insights, rows, nodes, graphs, directScore, conflicts };
}

globalThis.ModuLab = { initial, experiment, sampleAnalysis, sampleInput, speeches, locate, reworded,
  textSimilarity, deriveDecisionLifecycle, detectContradictionCandidates, deriveAgentInsights, compareAnalyses };
})();
