"use client";

import { useMemo, useState } from "react";

type RubricTag = "claim" | "evidence" | "structure" | "originality";
type DiffKind = "unchanged" | "added" | "modified" | "moved";

type ApiResult = {
  diff: {
    spans: Array<{
      kind: DiffKind;
      text: string;
      tags: RubricTag[];
      primaryTag: RubricTag | null;
      sourceText?: string;
    }>;
    removed: string[];
    chunks: Array<{
      index: number;
      intensity: number;
      tags: RubricTag[];
      summary: string;
    }>;
    stats: {
      added: number;
      deleted: number;
      modified: number;
      moved: number;
      wordsA: number;
      wordsB: number;
      byTag: Record<RubricTag, number>;
    };
    outlines: { before: string[]; after: string[] };
    examplesByTag: Record<string, unknown[]>;
  };
  llmSummary: {
    overall: {
      most_improvement: string;
      still_missing: string;
    };
    rubric: Record<
      string,
      {
        rating: string;
        summary: string;
        next_step: string;
      }
    >;
  };
};

const defaultRubricText = `{
  "clarity": "thesis clear, sentences precise, minimal ambiguity",
  "evidence": "claims supported with data/examples/citations; evidence integrated",
  "structure": "logical flow, strong transitions, clear sections",
  "originality": "independent synthesis, novel examples, avoids generic filler"
}`;

const tabKeys = ["heatmap", "summary", "raw"] as const;
type TabKey = (typeof tabKeys)[number];

export default function Home() {
  const [draftA, setDraftA] = useState("");
  const [draftB, setDraftB] = useState("");
  const [rubricText, setRubricText] = useState(defaultRubricText);
  const [treatHeadingsAsStructure, setTreatHeadingsAsStructure] = useState(true);
  const [granularity, setGranularity] = useState<"sentence" | "paragraph">("sentence");
  const [activeTab, setActiveTab] = useState<TabKey>("heatmap");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApiResult | null>(null);

  async function analyze() {
    setError(null);
    setIsLoading(true);
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          draftA,
          draftB,
          rubricText,
          options: { treatHeadingsAsStructure, granularity },
        }),
      });
      if (!res.ok) {
        const payload = (await res.json()) as { error?: string };
        throw new Error(payload.error || "Request failed");
      }
      const payload = (await res.json()) as ApiResult;
      setResult(payload);
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Unknown error";
      setError(message);
      setResult(null);
    } finally {
      setIsLoading(false);
    }
  }

  const sortedRubric = useMemo(() => {
    if (!result) return [];
    return ["clarity", "evidence", "structure", "originality"].map((key) => ({
      key,
      value: result.llmSummary.rubric[key],
    }));
  }, [result]);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto grid max-w-[1400px] grid-cols-1 gap-5 p-4 md:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h1 className="mb-4 text-xl font-semibold">Draft Delta Analyzer</h1>

          <label className="mb-1 block text-sm font-medium">Draft A (before)</label>
          <textarea
            className="mb-3 h-44 w-full rounded-lg border border-slate-300 p-3 text-sm outline-none focus:border-slate-500"
            value={draftA}
            onChange={(event) => setDraftA(event.target.value)}
            placeholder="Paste the earlier draft..."
          />

          <label className="mb-1 block text-sm font-medium">Draft B (after)</label>
          <textarea
            className="mb-3 h-44 w-full rounded-lg border border-slate-300 p-3 text-sm outline-none focus:border-slate-500"
            value={draftB}
            onChange={(event) => setDraftB(event.target.value)}
            placeholder="Paste the revised draft..."
          />

          <div className="mb-1 flex items-center justify-between">
            <label className="block text-sm font-medium">Rubric editor</label>
            <button
              type="button"
              className="text-xs text-slate-600 underline"
              onClick={() => setRubricText(defaultRubricText)}
            >
              Reset default
            </button>
          </div>
          <textarea
            className="mb-3 h-36 w-full rounded-lg border border-slate-300 p-3 font-mono text-xs outline-none focus:border-slate-500"
            value={rubricText}
            onChange={(event) => setRubricText(event.target.value)}
          />

          <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg bg-slate-100 p-3 text-sm">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={treatHeadingsAsStructure}
                onChange={(event) => setTreatHeadingsAsStructure(event.target.checked)}
              />
              Treat headings as structure cues
            </label>
            <label className="inline-flex items-center gap-2">
              Diff level
              <select
                className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
                value={granularity}
                onChange={(event) => setGranularity(event.target.value as "sentence" | "paragraph")}
              >
                <option value="sentence">Sentence-level</option>
                <option value="paragraph">Paragraph-level</option>
              </select>
            </label>
          </div>

          <button
            type="button"
            onClick={analyze}
            disabled={isLoading}
            className="w-full rounded-lg bg-slate-900 px-4 py-2 font-medium text-white disabled:opacity-60"
          >
            {isLoading ? "Analyzing..." : "Analyze"}
          </button>
          {error ? <p className="mt-2 text-sm text-red-600">{error}</p> : null}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-4 flex items-center gap-2 border-b border-slate-200 pb-3">
            {tabKeys.map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`rounded-md px-3 py-1 text-sm capitalize ${
                  activeTab === tab ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"
                }`}
              >
                {tab === "raw" ? "Raw Diff (debug)" : tab}
              </button>
            ))}
          </div>

          {!result ? (
            <p className="text-sm text-slate-500">Run analysis to view outputs.</p>
          ) : (
            <>
              {activeTab === "heatmap" ? <HeatmapTab result={result} /> : null}
              {activeTab === "summary" ? <SummaryTab result={result} rubricItems={sortedRubric} /> : null}
              {activeTab === "raw" ? (
                <pre className="max-h-[68vh] overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-green-200">
                  {JSON.stringify(result.diff, null, 2)}
                </pre>
              ) : null}
            </>
          )}
        </section>
      </div>
    </main>
  );
}

function HeatmapTab({ result }: { result: ApiResult }) {
  return (
    <div className="space-y-4">
      <div>
        <p className="mb-2 text-sm font-medium">Change density bar</p>
        <div className="flex h-6 items-stretch gap-1 rounded-md border border-slate-200 p-1">
          {result.diff.chunks.length === 0 ? (
            <div className="w-full text-center text-xs text-slate-500">No chunks</div>
          ) : (
            result.diff.chunks.map((chunk) => (
              <div
                key={chunk.index}
                className="flex-1 rounded-sm bg-emerald-500"
                style={{ opacity: 0.2 + chunk.intensity * 0.8 }}
                title={chunk.summary}
              />
            ))
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs text-slate-700">
        <Stat label="Words A" value={result.diff.stats.wordsA} />
        <Stat label="Words B" value={result.diff.stats.wordsB} />
        <Stat label="Added" value={result.diff.stats.added} />
        <Stat label="Deleted" value={result.diff.stats.deleted} />
        <Stat label="Modified" value={result.diff.stats.modified} />
        <Stat label="Moved" value={result.diff.stats.moved} />
      </div>

      <div className="max-h-[52vh] space-y-2 overflow-auto rounded-lg border border-slate-200 p-2">
        {result.diff.spans.map((span, idx) => (
          <div key={`${span.kind}-${idx}`} className={`rounded-md border p-2 text-sm ${kindClass(span.kind)}`}>
            <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded bg-slate-900 px-2 py-0.5 text-white">{span.kind.toUpperCase()}</span>
              {span.tags.map((tag) => (
                <span key={tag} className="rounded bg-white/80 px-2 py-0.5 font-semibold text-slate-800">
                  [{tag.toUpperCase()}]
                </span>
              ))}
            </div>
            <p>{span.text}</p>
            {span.kind === "modified" && span.sourceText ? (
              <p className="mt-1 rounded bg-white/70 p-1 text-xs text-slate-700">Before: {span.sourceText}</p>
            ) : null}
          </div>
        ))}
      </div>

      <details className="rounded-lg border border-slate-200 p-2">
        <summary className="cursor-pointer text-sm font-medium">Removed sentences ({result.diff.removed.length})</summary>
        <div className="mt-2 space-y-1">
          {result.diff.removed.map((text, idx) => (
            <p key={`${text.slice(0, 20)}-${idx}`} className="rounded bg-red-100 p-2 text-sm text-red-800">
              {text}
            </p>
          ))}
        </div>
      </details>
    </div>
  );
}

function SummaryTab({
  result,
  rubricItems,
}: {
  result: ApiResult;
  rubricItems: Array<{ key: string; value: { rating: string; summary: string; next_step: string } }>;
}) {
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <p className="text-sm">
          <span className="font-semibold">Most improvement came from:</span>{" "}
          {result.llmSummary.overall.most_improvement}
        </p>
        <p className="mt-2 text-sm">
          <span className="font-semibold">Still missing:</span> {result.llmSummary.overall.still_missing}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3">
        {rubricItems.map((item) => (
          <div key={item.key} className="rounded-lg border border-slate-200 p-3">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="font-semibold capitalize">{item.key}</h3>
              <span className="rounded-md bg-slate-900 px-2 py-0.5 text-xs text-white">{item.value.rating}</span>
            </div>
            <p className="text-sm text-slate-700">{item.value.summary}</p>
            <p className="mt-2 text-sm">
              <span className="font-medium">Next revision action:</span> {item.value.next_step}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

function kindClass(kind: DiffKind): string {
  if (kind === "added") return "border-green-300 bg-green-100";
  if (kind === "modified") return "border-amber-300 bg-amber-100";
  if (kind === "moved") return "border-blue-300 bg-blue-100";
  return "border-slate-200 bg-white";
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 p-2">
      <p className="text-slate-500">{label}</p>
      <p className="font-semibold">{value}</p>
    </div>
  );
}
