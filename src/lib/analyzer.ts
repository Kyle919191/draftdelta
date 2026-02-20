export type DiffKind = "unchanged" | "added" | "modified" | "moved";
export type RubricTag = "claim" | "evidence" | "structure" | "originality";

export type DiffSpan = {
  kind: DiffKind;
  text: string;
  tags: RubricTag[];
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
        primaryTag: tags[0] ?? null,
        paragraphIndex: sentence.paragraphIndex,
        sentenceIndex: sentence.sentenceIndex,
        isHeading: sentence.isHeading,
      };
    }

    const modifiedIdxA = modifiedMap[sentence.globalIndex];
    if (typeof modifiedIdxA === "number") {
      const source = left.find((s) => s.globalIndex === modifiedIdxA);
      const tags = source ? classifyTags(sentence, left, options) : [];
      return {
        kind: "modified",
        text: sentence.text,
        sourceText: source?.text,
        sourceIndex: source?.globalIndex,
        tags,
        primaryTag: pickPrimaryTag(tags),
        paragraphIndex: sentence.paragraphIndex,
        sentenceIndex: sentence.sentenceIndex,
        isHeading: sentence.isHeading,
      };
    }

    const tags = classifyTags(sentence, left, options);
    return {
      kind: "added",
      text: sentence.text,
      tags,
      primaryTag: pickPrimaryTag(tags),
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
    chunks.push({
      index: i,
      intensity,
      tags,
      summary: `Chunk ${i + 1}: +${added} / -${deleted} / ~${modified}, tags: ${tags.join(", ") || "none"}`,
    });
  }
  return chunks;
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
    for (const tag of span.tags) {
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

function classifyTags(sentence: Sentence, sourceSentences: Sentence[], options: AnalyzeOptions): RubricTag[] {
  const text = sentence.text.toLowerCase();
  const words = tokenize(text);
  const joined = words.join(" ");

  let claim = scoreFromKeywords(joined, CLAIM_WORDS);
  let evidence = scoreFromKeywords(joined, EVIDENCE_WORDS);
  let structure = scoreFromKeywords(joined, STRUCTURE_WORDS);
  let originality = scoreFromKeywords(joined, ORIGINALITY_WORDS);

  if (/\b\d+(\.\d+)?%?\b/.test(text) || /\[[^\]]+\]/.test(text) || /\([^)]*\d{4}[^)]*\)/.test(text)) evidence += 1;
  if (/https?:\/\//.test(text)) evidence += 1;
  if (/\b(should|must|need to|ought)\b/.test(text)) claim += 1;
  if (sentence.isHeading && options.treatHeadingsAsStructure) structure += 2;

  const novelty = maxSimilarityToSource(sentence.norm, sourceSentences.map((s) => s.norm));
  if (novelty < 0.25 && words.length > 5) originality += 1;

  const tags: RubricTag[] = [];
  if (claim >= 1) tags.push("claim");
  if (evidence >= 1) tags.push("evidence");
  if (structure >= 1) tags.push("structure");
  if (originality >= 1) tags.push("originality");

  return tags;
}

function pickPrimaryTag(tags: RubricTag[]): RubricTag | null {
  return tags.length > 0 ? tags[0] : null;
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
    span.tags.forEach((tag) => set.add(tag));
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
