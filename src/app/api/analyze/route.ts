import { NextResponse } from "next/server";
import { analyzeDrafts } from "@/lib/analyzer";
import { DEFAULT_RUBRIC, generateRubricSummary, parseRubricText } from "@/lib/llm";

type AnalyzeRequest = {
  draftA?: string;
  draftB?: string;
  rubricText?: string;
  options?: {
    treatHeadingsAsStructure?: boolean;
    granularity?: "sentence" | "paragraph";
  };
};

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as AnalyzeRequest;
    const draftA = body.draftA?.trim() ?? "";
    const draftB = body.draftB?.trim() ?? "";
    if (!draftA || !draftB) {
      return NextResponse.json({ error: "Both draftA and draftB are required." }, { status: 400 });
    }

    const rubric = parseRubricText(body.rubricText) ?? DEFAULT_RUBRIC;
    const analysis = analyzeDrafts(draftA, draftB, {
      treatHeadingsAsStructure: body.options?.treatHeadingsAsStructure ?? true,
      granularity: body.options?.granularity ?? "sentence",
    });

    const llmSummary = await generateRubricSummary(analysis, rubric);

    return NextResponse.json({
      diff: {
        spans: analysis.spans,
        removed: analysis.removed,
        chunks: analysis.chunks,
        stats: analysis.stats,
        outlines: analysis.outlines,
        examplesByTag: analysis.examplesByTag,
      },
      llmSummary,
    });
  } catch {
    return NextResponse.json({ error: "Analysis failed. Please try again." }, { status: 500 });
  }
}
