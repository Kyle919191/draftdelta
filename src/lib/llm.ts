import { GoogleGenerativeAI } from "@google/generative-ai";
import type { AnalyzeResult, RubricTag } from "@/lib/analyzer";

export type RubricDefinition = {
  clarity: string;
  evidence: string;
  structure: string;
  originality: string;
};

export type RubricEvaluation = {
  rating: "Low" | "Medium" | "High";
  summary: string;
  next_step: string;
};

export type LlmSummary = {
  overall: {
    most_improvement: string;
    still_missing: string;
  };
  rubric: {
    clarity: RubricEvaluation;
    evidence: RubricEvaluation;
    structure: RubricEvaluation;
    originality: RubricEvaluation;
  };
};

export const DEFAULT_RUBRIC: RubricDefinition = {
  clarity: "thesis clear, sentences precise, minimal ambiguity",
  evidence: "claims supported with data/examples/citations; evidence integrated",
  structure: "logical flow, strong transitions, clear sections",
  originality: "independent synthesis, novel examples, avoids generic filler",
};

export function parseRubricText(rubricText?: string): RubricDefinition {
  if (!rubricText?.trim()) return DEFAULT_RUBRIC;

  try {
    const parsed = JSON.parse(rubricText) as Partial<Record<keyof RubricDefinition, string>>;
    return {
      clarity: parsed.clarity?.trim() || DEFAULT_RUBRIC.clarity,
      evidence: parsed.evidence?.trim() || DEFAULT_RUBRIC.evidence,
      structure: parsed.structure?.trim() || DEFAULT_RUBRIC.structure,
      originality: parsed.originality?.trim() || DEFAULT_RUBRIC.originality,
    };
  } catch {
    const lines = rubricText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const map = { ...DEFAULT_RUBRIC };
    for (const line of lines) {
      const [rawKey, ...rest] = line.split(":");
      if (!rawKey || rest.length === 0) continue;
      const key = rawKey.toLowerCase().trim() as keyof RubricDefinition;
      const value = rest.join(":").trim();
      if (key in map && value) map[key] = value;
    }
    return map;
  }
}

export async function generateRubricSummary(
  analysis: AnalyzeResult,
  rubric: RubricDefinition
): Promise<LlmSummary> {
  if (isNoMeaningfulChanges(analysis)) {
    return {
      overall: {
        most_improvement: "No meaningful changes detected between Draft A and Draft B.",
        still_missing: "Add or revise claims, evidence, structure, or originality-focused content to make progress.",
      },
      rubric: {
        clarity: {
          rating: "Low",
          summary: "The revision does not materially alter clarity signals.",
          next_step: "Rewrite the thesis and at least two topic sentences for sharper intent.",
        },
        evidence: {
          rating: "Low",
          summary: "No substantial evidence-related edits were detected.",
          next_step: "Add one concrete statistic or citation tied directly to the core claim.",
        },
        structure: {
          rating: "Low",
          summary: "Overall organization appears unchanged.",
          next_step: "Add transitions and explicit section cues to improve flow.",
        },
        originality: {
          rating: "Low",
          summary: "The draft does not yet show new synthesis or examples.",
          next_step: "Insert one original example or comparison that supports your argument.",
        },
      },
    };
  }

  const report = {
    stats: analysis.stats,
    outline_before: analysis.outlines.before,
    outline_after: analysis.outlines.after,
    examples: analysis.examplesByTag,
  };

  const fallback = fallbackSummary(analysis);
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return fallback;

  try {
    const client = new GoogleGenerativeAI(apiKey);
    const model = client.getGenerativeModel({ model: "gemini-2.0-flash" });
    const prompt = buildPrompt(rubric, report);
    const response = await model.generateContent(prompt);
    const parsed = safeParseSummary(response.response.text());
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function buildPrompt(
  rubric: RubricDefinition,
  report: {
    stats: AnalyzeResult["stats"];
    outline_before: string[];
    outline_after: string[];
    examples: Record<RubricTag, Array<{ before?: string; after?: string; added?: string }>>;
  }
): string {
  return [
    "You are an expert writing coach.",
    "Use only the provided change report and rubric; do not invent changes.",
    "Return strict JSON with this schema:",
    JSON.stringify(
      {
        overall: {
          most_improvement: "...",
          still_missing: "...",
        },
        rubric: {
          clarity: { rating: "Low|Medium|High", summary: "...", next_step: "..." },
          evidence: { rating: "Low|Medium|High", summary: "...", next_step: "..." },
          structure: { rating: "Low|Medium|High", summary: "...", next_step: "..." },
          originality: { rating: "Low|Medium|High", summary: "...", next_step: "..." },
        },
      },
      null,
      2
    ),
    "Keep each rubric summary to 1-2 sentences and next_step to one actionable sentence.",
    `Rubric:\n${JSON.stringify(rubric, null, 2)}`,
    `Change report:\n${JSON.stringify(report, null, 2)}`,
  ].join("\n\n");
}

function safeParseSummary(text: string): LlmSummary | null {
  const json = extractJson(text);
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as LlmSummary;
    return normalizeSummary(parsed);
  } catch {
    return null;
  }
}

function extractJson(text: string): string | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  return text.slice(start, end + 1);
}

function normalizeSummary(input: LlmSummary): LlmSummary {
  const normalized = {
    overall: {
      most_improvement: input.overall?.most_improvement || "Improvement appears strongest in targeted revision areas.",
      still_missing: input.overall?.still_missing || "Further revision is needed to strengthen weaker rubric dimensions.",
    },
    rubric: {
      clarity: normalizeEval(input.rubric?.clarity),
      evidence: normalizeEval(input.rubric?.evidence),
      structure: normalizeEval(input.rubric?.structure),
      originality: normalizeEval(input.rubric?.originality),
    },
  };
  return normalized;
}

function normalizeEval(input?: Partial<RubricEvaluation>): RubricEvaluation {
  const rawRating = input?.rating?.toLowerCase();
  const rating: RubricEvaluation["rating"] =
    rawRating === "high" ? "High" : rawRating === "medium" ? "Medium" : "Low";

  return {
    rating,
    summary: input?.summary || "Insufficient signal to provide a confident evaluation.",
    next_step: input?.next_step || "Revise this category with one concrete, text-level improvement.",
  };
}

function fallbackSummary(analysis: AnalyzeResult): LlmSummary {
  const byTag = analysis.stats.byTag;
  const sorted = Object.entries(byTag).sort((a, b) => b[1] - a[1]);
  const top = sorted[0]?.[0] ?? "structure";
  const low = sorted[sorted.length - 1]?.[0] ?? "evidence";

  return {
    overall: {
      most_improvement: `Most improvement came from ${top}-related revisions (${byTag[top as RubricTag]} tagged changes).`,
      still_missing: `Still missing stronger ${low} development; this category shows the fewest revision signals.`,
    },
    rubric: {
      clarity: categoryFromSignals("clarity", analysis),
      evidence: categoryFromSignals("evidence", analysis),
      structure: categoryFromSignals("structure", analysis),
      originality: categoryFromSignals("originality", analysis),
    },
  };
}

function categoryFromSignals(category: keyof RubricDefinition, analysis: AnalyzeResult): RubricEvaluation {
  const stats = analysis.stats;
  const tagScore = category === "clarity" ? stats.modified + stats.moved : stats.byTag[category];
  const rating: RubricEvaluation["rating"] = tagScore >= 5 ? "High" : tagScore >= 2 ? "Medium" : "Low";

  const summaryMap: Record<keyof RubricDefinition, string> = {
    clarity: `Clarity signals are ${rating.toLowerCase()} based on ${stats.modified} rewritten and ${stats.moved} moved sentences.`,
    evidence: `Evidence-related edits are ${rating.toLowerCase()} with ${stats.byTag.evidence} tagged changes.`,
    structure: `Structure changes are ${rating.toLowerCase()} with ${stats.byTag.structure} structural tags and ${stats.moved} moves.`,
    originality: `Originality appears ${rating.toLowerCase()} with ${stats.byTag.originality} novelty-tagged additions or rewrites.`,
  };
  const actionMap: Record<keyof RubricDefinition, string> = {
    clarity: "Tighten one thesis sentence and simplify two long sentences for directness.",
    evidence: "Attach one citation or concrete example to each major claim paragraph.",
    structure: "Add transition phrases between paragraphs and make section goals explicit.",
    originality: "Add one unique example or analogy that is specific to your argument.",
  };

  return {
    rating,
    summary: summaryMap[category],
    next_step: actionMap[category],
  };
}

function isNoMeaningfulChanges(analysis: AnalyzeResult): boolean {
  const { added, modified, moved, deleted } = analysis.stats;
  return added + modified + moved + deleted === 0;
}
