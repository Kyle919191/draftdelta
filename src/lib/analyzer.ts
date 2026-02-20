export type DiffKind = "unchanged" | "added" | "modified" | "moved";
export type RubricTag = "claim" | "evidence" | "structure" | "originality";
export type TagPolarity = "plus" | "minus" | "neutral";
export type TagImpact = {
  tag: RubricTag;
  polarity: TagPolarity;
};

export type DiffSpan = {
  kind: DiffKind;
  text: string;
  tags: RubricTag[];
  tagImpacts: TagImpact[];
  primaryTag: RubricTag | null;
  sourceText?: string;
  sourceIndex?: number;
  paragraphIndex: number;
  sentenceIndex: number;
  isHeading: boolean;
};

export type ChunkSummary = {
  index: number;
  intensity: number;
  tags: RubricTag[];
  sentiment: number;
  tagScores: Record<RubricTag, number>;
  summary: string;
};

export type DiffStats = {
  added: number;
  deleted: number;
  modified: number;
  moved: number;
  byTag: Record<RubricTag, number>;
  wordsA: number;
  wordsB: number;
};

export type AnalyzeResult = {
  spans: DiffSpan[];
  removed: string[];
  chunks: ChunkSummary[];
  stats: DiffStats;
  outlines: { before: string[]; after: string[] };
  examplesByTag: Record<RubricTag, Array<{ before?: string; after?: string; added?: string }>>;
};

type Sentence = {
  id: string;
  text: string;
  norm: string;
  paragraphIndex: number;
  sentenceIndex: number;
  globalIndex: number;
  isHeading: boolean;
};

type AnalyzeOptions = {
  treatHeadingsAsStructure: boolean;
  granularity: "sentence" | "paragraph";
};

const CLAIM_WORDS = ["therefore", "thus", "this shows", "i argue", "we claim", "should", "must", "proves"];
const EVIDENCE_WORDS = ["according to", "data", "study", "research", "report", "evidence", "statistic"];
const STRUCTURE_WORDS = ["first", "second", "however", "in conclusion", "on the other hand", "finally"];
const ORIGINALITY_WORDS = ["for example", "imagine", "consider", "in my view", "my perspective"];
const FILLER_WORDS = [
  "very",
  "really",
  "a lot",
  "thing",
  "stuff",
  "good",
  "bad",
  "in today's world",
  "everyone knows",
];

export function analyzeDrafts(draftA: string, draftB: string, options: AnalyzeOptions): AnalyzeResult {
  const normalizedA = normalizeDraft(draftA);
  const normalizedB = normalizeDraft(draftB);

  const paragraphsA = splitParagraphs(normalizedA);
  const paragraphsB = splitParagraphs(normalizedB);

  const sentencesA = toSentences(paragraphsA);
  const sentencesB = toSentences(paragraphsB);

  const outlines = {
    before: buildOutline(paragraphsA),
    after: buildOutline(paragraphsB),
  };

  if (sentencesA.length === 0 && sentencesB.length === 0) {
    return emptyResult(outlines);
  }

  const useParagraphFallback = sentencesA.length * sentencesB.length > 50000;
  const left = useParagraphFallback ? toSentences(paragraphsA.map((p) => p.text)) : sentencesA;
  const right = useParagraphFallback ? toSentences(paragraphsB.map((p) => p.text)) : sentencesB;

  const matchMap = lcsMatchMap(left.map((s) => s.norm), right.map((s) => s.norm));
  const matchedA = new Set<number>(Object.values(matchMap));
  const matchedB = new Set<number>(Object.keys(matchMap).map(Number));

  const unmatchedA = left.filter((_, idx) => !matchedA.has(idx));
  const unmatchedB = right.filter((_, idx) => !matchedB.has(idx));

  const modifiedMap = buildModifiedMap(unmatchedA, unmatchedB);
  const usedAForModified = new Set<number>(Object.values(modifiedMap));

  const spans: DiffSpan[] = right.map((sentence, indexB) => {
    const matchedIdxA = matchMap[indexB];
    if (typeof matchedIdxA === "number") {
      const source = left[matchedIdxA];
      const moved = source.paragraphIndex !== sentence.paragraphIndex;
      const tags = moved && options.treatHeadingsAsStructure ? (["structure"] as RubricTag[]) : [];
      return {
        kind: moved ? "moved" : "unchanged",
        text: sentence.text,
        sourceText: source.text,
        sourceIndex: source.globalIndex,
        tags,
        tagImpacts: tags.map((tag) => ({ tag, polarity: "neutral" as TagPolarity })),
        primaryTag: tags[0] ?? null,
        paragraphIndex: sentence.paragraphIndex,
        sentenceIndex: sentence.sentenceIndex,
        isHeading: sentence.isHeading,
      };
    }

    const modifiedIdxA = modifiedMap[sentence.globalIndex];
    if (typeof modifiedIdxA === "number") {
      const source = left.find((s) => s.globalIndex === modifiedIdxA);
      const impacts = source ? classifyModifiedImpacts(source, sentence, left, options) : [];
      const tags = impacts.map((impact) => impact.tag);
      return {
        kind: "modified",
        text: sentence.text,
        sourceText: source?.text,
        sourceIndex: source?.globalIndex,
        tags,
        tagImpacts: impacts,
        primaryTag: pickPrimaryTag(impacts),
        paragraphIndex: sentence.paragraphIndex,
        sentenceIndex: sentence.sentenceIndex,
        isHeading: sentence.isHeading,
      };
    }

    const impacts = classifyAddedImpacts(sentence, left, options);
    const tags = impacts.map((impact) => impact.tag);
    return {
      kind: "added",
      text: sentence.text,
      tags,
      tagImpacts: impacts,
      primaryTag: pickPrimaryTag(impacts),
      paragraphIndex: sentence.paragraphIndex,
      sentenceIndex: sentence.sentenceIndex,
      isHeading: sentence.isHeading,
    };
  });

  const removed = unmatchedA
    .filter((s) => !usedAForModified.has(s.globalIndex))
    .map((s) => s.text)
    .filter(Boolean);

  const stats = buildStats(normalizedA, normalizedB, spans, removed.length);
  const chunks = buildChunks(spans, removed.length, options.granularity);
  const examplesByTag = buildExamplesByTag(spans);

  return { spans, removed, chunks, stats, outlines, examplesByTag };
}

function buildStats(textA: string, textB: string, spans: DiffSpan[], deleted: number): DiffStats {
  const byTag: Record<RubricTag, number> = {
    claim: 0,
    evidence: 0,
    structure: 0,
    originality: 0,
  };

  let added = 0;
  let modified = 0;
  let moved = 0;
  for (const span of spans) {
    if (span.kind === "added") added += 1;
    if (span.kind === "modified") modified += 1;
    if (span.kind === "moved") moved += 1;
    for (const tag of span.tags) byTag[tag] += 1;
  }

  return {
    added,
    deleted,
    modified,
    moved,
    byTag,
    wordsA: wordCount(textA),
    wordsB: wordCount(textB),
  };
}

function buildChunks(spans: DiffSpan[], deletedCount: number, granularity: "sentence" | "paragraph"): ChunkSummary[] {
  if (spans.length === 0) return [];
  const groups = new Map<number, DiffSpan[]>();

  spans.forEach((span, idx) => {
    const key = granularity === "sentence" ? idx : span.paragraphIndex;
    const bucket = groups.get(key) ?? [];
    bucket.push(span);
    groups.set(key, bucket);
  });

  const maxKey = Math.max(...Array.from(groups.keys()));
  const chunks: ChunkSummary[] = [];

  for (let i = 0; i <= maxKey; i += 1) {
    const bucket = groups.get(i) ?? [];
    const added = bucket.filter((s) => s.kind === "added").length;
    const modified = bucket.filter((s) => s.kind === "modified").length;
    const structural = bucket.filter((s) => s.kind === "moved" || s.tags.includes("structure")).length;
    const deleted = deletedCount > 0 && i === maxKey ? deletedCount : 0;
    const denom = Math.max(1, bucket.length);
    const raw = (0.6 * added + 0.6 * deleted + 0.4 * modified + structural) / denom;
    const intensity = clamp(raw);
    const tags = uniqueTags(bucket);
    const positive = bucket.flatMap((span) => span.tagImpacts).filter((impact) => impact.polarity === "plus").length;
    const negative = bucket.flatMap((span) => span.tagImpacts).filter((impact) => impact.polarity === "minus").length;
    const sentiment = positive + negative === 0 ? 0 : (positive - negative) / (positive + negative);
    const tagScores = buildChunkTagScores(bucket);
    chunks.push({
      index: i,
      intensity,
      tags,
      sentiment,
      tagScores,
      summary: `Chunk ${i + 1}: +${added} / -${deleted} / ~${modified}, positive tags: ${positive}, negative tags: ${negative}, claim=${tagScores.claim.toFixed(2)}, evidence=${tagScores.evidence.toFixed(2)}, structure=${tagScores.structure.toFixed(2)}, originality=${tagScores.originality.toFixed(2)}`,
    });
  }
  return chunks;
}

function buildChunkTagScores(bucket: DiffSpan[]): Record<RubricTag, number> {
  const result: Record<RubricTag, number> = {
    claim: 0,
    evidence: 0,
    structure: 0,
    originality: 0,
  };

  const counts: Record<RubricTag, { plus: number; minus: number; neutral: number }> = {
    claim: { plus: 0, minus: 0, neutral: 0 },
    evidence: { plus: 0, minus: 0, neutral: 0 },
    structure: { plus: 0, minus: 0, neutral: 0 },
    originality: { plus: 0, minus: 0, neutral: 0 },
  };

  for (const span of bucket) {
    for (const impact of span.tagImpacts) {
      if (impact.polarity === "plus") counts[impact.tag].plus += 1;
      else if (impact.polarity === "minus") counts[impact.tag].minus += 1;
      else counts[impact.tag].neutral += 1;
    }
  }

  (["claim", "evidence", "structure", "originality"] as RubricTag[]).forEach((tag) => {
    const { plus, minus, neutral } = counts[tag];
    const denom = plus + minus + neutral;
    if (denom === 0) {
      result[tag] = 0;
      return;
    }
    result[tag] = clampSigned((plus - minus) / denom);
  });

  return result;
}

function buildExamplesByTag(spans: DiffSpan[]): Record<RubricTag, Array<{ before?: string; after?: string; added?: string }>> {
  const result: Record<RubricTag, Array<{ before?: string; after?: string; added?: string }>> = {
    claim: [],
    evidence: [],
    structure: [],
    originality: [],
  };

  for (const span of spans) {
    if (span.kind === "unchanged") continue;
    for (const tag of span.tagImpacts.map((impact) => impact.tag)) {
      if (result[tag].length >= 3) continue;
      if (span.kind === "modified") {
        result[tag].push({ before: span.sourceText, after: span.text });
      } else {
        result[tag].push({ added: span.text });
      }
    }
  }
  return result;
}

function classifyAddedImpacts(sentence: Sentence, sourceSentences: Sentence[], options: AnalyzeOptions): TagImpact[] {
  const scores = scoreSentenceByTag(sentence, sourceSentences, options);
  return buildImpactsFromScores(scores);
}

function classifyModifiedImpacts(
  before: Sentence,
  after: Sentence,
  sourceSentences: Sentence[],
  options: AnalyzeOptions
): TagImpact[] {
  const beforeScores = scoreSentenceByTag(before, sourceSentences, options);
  const afterScores = scoreSentenceByTag(after, sourceSentences, options);
  const impacts: TagImpact[] = [];
  (["claim", "evidence", "structure", "originality"] as RubricTag[]).forEach((tag) => {
    const delta = afterScores[tag] - beforeScores[tag];
    if (Math.abs(delta) < 0.45 && afterScores[tag] >= 1) {
      impacts.push({ tag, polarity: "neutral" });
      return;
    }
    if (delta >= 0.45) impacts.push({ tag, polarity: "plus" });
    else if (delta <= -0.45) impacts.push({ tag, polarity: "minus" });
  });
  return impacts;
}

function scoreSentenceByTag(sentence: Sentence, sourceSentences: Sentence[], options: AnalyzeOptions): Record<RubricTag, number> {
  const text = sentence.text.toLowerCase();
  const words = tokenize(text);
  const joined = words.join(" ");

  let claim = scoreFromKeywords(joined, CLAIM_WORDS);
  let evidence = scoreFromKeywords(joined, EVIDENCE_WORDS);
  let structure = scoreFromKeywords(joined, STRUCTURE_WORDS);
  let originality = 0;

  const originalityKeywordHits = scoreFromKeywords(joined, ORIGINALITY_WORDS);
  const fillerHits = scoreFromKeywords(joined, FILLER_WORDS);

  if (/\b\d+(\.\d+)?%?\b/.test(text) || /\[[^\]]+\]/.test(text) || /\([^)]*\d{4}[^)]*\)/.test(text)) evidence += 1;
  if (/https?:\/\//.test(text)) evidence += 1;
  if (/\b(should|must|need to|ought)\b/.test(text)) claim += 1;
  if (sentence.isHeading && options.treatHeadingsAsStructure) structure += 2;
  if (claim >= 1 && evidence === 0) evidence -= 0.75;

  const novelty = maxSimilarityToSource(sentence.norm, sourceSentences.map((s) => s.norm));
  if (novelty < 0.15 && words.length > 7 && fillerHits === 0) originality += 1;
  if (novelty > 0.85) originality -= 0.75;
  if (originalityKeywordHits > 0 && words.length > 7) originality += 0.5;
  if (fillerHits > 0) {
    claim -= 0.5;
    originality -= 0.5;
  }
  if (words.length > 35 && evidence === 0) {
    claim -= 0.5;
    originality -= 0.25;
  }

  return { claim, evidence, structure, originality };
}

function buildImpactsFromScores(scores: Record<RubricTag, number>): TagImpact[] {
  const impacts: TagImpact[] = [];
  (["claim", "evidence", "structure", "originality"] as RubricTag[]).forEach((tag) => {
    const score = scores[tag];
    if (score >= 1) impacts.push({ tag, polarity: "plus" });
    else if (score <= -0.75) impacts.push({ tag, polarity: "minus" });
    else if (score >= 0.5) impacts.push({ tag, polarity: "neutral" });
  });
  return impacts;
}

function pickPrimaryTag(impacts: TagImpact[]): RubricTag | null {
  if (impacts.length === 0) return null;
  const positive = impacts.find((impact) => impact.polarity === "plus");
  if (positive) return positive.tag;
  return impacts[0].tag;
}

function scoreFromKeywords(text: string, words: string[]): number {
  return words.reduce((acc, word) => (text.includes(word) ? acc + 1 : acc), 0);
}

function normalizeDraft(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\t/g, " ").replace(/[ \u00A0]+/g, " ").trim();
}

function splitParagraphs(text: string): Array<{ text: string }> {
  if (!text.trim()) return [];
  return text
    .split(/\n\s*\n/g)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((textItem) => ({ text: textItem }));
}

function toSentences(paragraphs: Array<{ text: string }> | string[]): Sentence[] {
  const normalizedParagraphs = paragraphs.map((p) => (typeof p === "string" ? p : p.text));
  const hasSegmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter !== "undefined";
  const segmenter = hasSegmenter ? new Intl.Segmenter("en", { granularity: "sentence" }) : null;

  const sentences: Sentence[] = [];
  let globalIndex = 0;
  normalizedParagraphs.forEach((paragraph, paragraphIndex) => {
    const lineBasedHeading = detectHeading(paragraph);
    const segments = segmenter
      ? Array.from(segmenter.segment(paragraph)).map((segment) => segment.segment.trim())
      : paragraph.split(/(?<=[.!?])\s+/g).map((segment) => segment.trim());

    const cleanSegments = segments.filter(Boolean);
    if (cleanSegments.length === 0) {
      sentences.push({
        id: `${paragraphIndex}-0`,
        text: paragraph,
        norm: normalizeCompare(paragraph),
        paragraphIndex,
        sentenceIndex: 0,
        globalIndex: globalIndex++,
        isHeading: lineBasedHeading,
      });
      return;
    }

    cleanSegments.forEach((segment, sentenceIndex) => {
      sentences.push({
        id: `${paragraphIndex}-${sentenceIndex}`,
        text: segment,
        norm: normalizeCompare(segment),
        paragraphIndex,
        sentenceIndex,
        globalIndex: globalIndex++,
        isHeading: sentenceIndex === 0 ? lineBasedHeading || detectHeading(segment) : false,
      });
    });
  });
  return sentences;
}

function normalizeCompare(text: string): string {
  return text.toLowerCase().replace(/[^\w\s]/g, "").replace(/\s+/g, " ").trim();
}

function lcsMatchMap(a: string[], b: string[]): Record<number, number> {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      if (a[i - 1] === b[j - 1]) dp[i][j] = dp[i - 1][j - 1] + 1;
      else dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }

  const map: Record<number, number> = {};
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      map[j - 1] = i - 1;
      i -= 1;
      j -= 1;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return map;
}

function buildModifiedMap(unmatchedA: Sentence[], unmatchedB: Sentence[]): Record<number, number> {
  const usedA = new Set<number>();
  const result: Record<number, number> = {};
  for (const bItem of unmatchedB) {
    let bestA: Sentence | null = null;
    let bestScore = 0;
    for (const aItem of unmatchedA) {
      if (usedA.has(aItem.globalIndex)) continue;
      const score = jaccardSimilarity(tokenize(aItem.norm), tokenize(bItem.norm));
      if (score > bestScore) {
        bestScore = score;
        bestA = aItem;
      }
    }
    if (bestA && bestScore > 0.65) {
      result[bItem.globalIndex] = bestA.globalIndex;
      usedA.add(bestA.globalIndex);
    }
  }
  return result;
}

function tokenize(text: string): string[] {
  return text.split(/\s+/g).map((w) => w.trim()).filter((w) => w.length > 1);
}

function jaccardSimilarity(aTokens: string[], bTokens: string[]): number {
  if (aTokens.length === 0 || bTokens.length === 0) return 0;
  const a = new Set(aTokens);
  const b = new Set(bTokens);
  const intersection = Array.from(a).filter((token) => b.has(token)).length;
  const union = new Set([...Array.from(a), ...Array.from(b)]).size;
  return union === 0 ? 0 : intersection / union;
}

function maxSimilarityToSource(target: string, source: string[]): number {
  if (source.length === 0) return 0;
  let best = 0;
  for (const text of source) {
    const score = jaccardSimilarity(tokenize(target), tokenize(text));
    if (score > best) best = score;
  }
  return best;
}

function detectHeading(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#")) return true;
  if (trimmed.length <= 80 && trimmed.endsWith(":")) return true;
  if (trimmed.length <= 60 && /^[A-Z0-9\s-]+$/.test(trimmed) && /[A-Z]/.test(trimmed)) return true;
  return false;
}

function buildOutline(paragraphs: Array<{ text: string }>): string[] {
  return paragraphs.map((p) => {
    const lines = p.text.split("\n").map((line) => line.trim()).filter(Boolean);
    const heading = lines.find((line) => detectHeading(line));
    if (heading) return heading.replace(/^#+\s*/, "");
    return truncate(lines[0] ?? p.text, 90);
  });
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function wordCount(text: string): number {
  return text.trim() ? text.trim().split(/\s+/g).length : 0;
}

function uniqueTags(spans: DiffSpan[]): RubricTag[] {
  const set = new Set<RubricTag>();
  for (const span of spans) {
    span.tagImpacts.forEach((impact) => set.add(impact.tag));
  }
  return Array.from(set);
}

function emptyResult(outlines: { before: string[]; after: string[] }): AnalyzeResult {
  return {
    spans: [],
    removed: [],
    chunks: [],
    stats: {
      added: 0,
      deleted: 0,
      modified: 0,
      moved: 0,
      wordsA: 0,
      wordsB: 0,
      byTag: { claim: 0, evidence: 0, structure: 0, originality: 0 },
    },
    outlines,
    examplesByTag: { claim: [], evidence: [], structure: [], originality: [] },
  };
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

function clampSigned(value: number): number {
  return Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0));
}
