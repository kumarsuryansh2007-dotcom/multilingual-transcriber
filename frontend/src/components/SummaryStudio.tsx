"use client";

import { Loader2 } from "lucide-react";
import { useState } from "react";
import SummaryCard from "@/components/SummaryCard";
import { requestSummary } from "@/lib/api";
import { downloadTextFile, summaryToMarkdown, summaryToText } from "@/lib/export-transcript";
import type { SummaryLanguage, SummaryResult, SummaryStyle, TranscriptSegment } from "@/types/transcript";
import { SINGLE_LANGUAGES, SUMMARY_STYLES } from "@/types/transcript";

interface SummaryStudioProps {
  segments: TranscriptSegment[];
  jobId?: string | null;
  summary: SummaryResult | null;
  summaryLanguage: SummaryLanguage;
  summaryStyle: SummaryStyle;
  onSummaryLanguage: (value: SummaryLanguage) => void;
  onSummaryStyle: (value: SummaryStyle) => void;
  onSummary: (summary: SummaryResult) => void;
}

const fieldClass =
  "h-8 w-full rounded-md border border-white/10 bg-[#141414] px-2 text-[13px] text-[#ececec] outline-none focus:border-white/30";

export function SummaryStudio({
  segments,
  jobId = null,
  summary,
  summaryLanguage,
  summaryStyle,
  onSummaryLanguage,
  onSummaryStyle,
  onSummary,
}: SummaryStudioProps) {
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const canSummarize = segments.length > 0 && !isSummarizing;

  const generate = async () => {
    setError(null);
    setIsSummarizing(true);
    try {
      const result = await requestSummary({
        jobId,
        segments: jobId ? undefined : segments,
        summaryLanguage,
        summaryStyle,
      });
      onSummary(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Summarization failed.");
    } finally {
      setIsSummarizing(false);
    }
  };

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden border-t border-white/10 bg-[#111111] lg:border-l lg:border-t-0">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
        <h2 className="text-[13px] font-medium text-[#ececec]">Summary</h2>
        {summary && (
          <div className="flex items-center gap-1 text-[12px] text-[#8a8a8a]">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(summaryToText(summary)).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                });
              }}
              className="rounded-md px-2 py-1 hover:bg-white/5 hover:text-white"
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              onClick={() => downloadTextFile("summary.md", summaryToMarkdown(summary), "text/markdown")}
              className="rounded-md px-2 py-1 hover:bg-white/5 hover:text-white"
            >
              MD
            </button>
            <button
              type="button"
              onClick={() => downloadTextFile("summary.json", JSON.stringify(summary, null, 2), "application/json")}
              className="rounded-md px-2 py-1 hover:bg-white/5 hover:text-white"
            >
              JSON
            </button>
          </div>
        )}
      </div>

      <div className="space-y-3 px-4 py-3">
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="mb-1 block text-[11px] text-[#6f6f6f]">Language</span>
            <select
              value={summaryLanguage}
              onChange={(event) => onSummaryLanguage(event.target.value as SummaryLanguage)}
              className={fieldClass}
            >
              {SINGLE_LANGUAGES.map((language) => (
                <option key={language.code} value={language.code}>
                  {language.label}
                </option>
              ))}
              <option value="same">Same as audio</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-[#6f6f6f]">Style</span>
            <select
              value={summaryStyle}
              onChange={(event) => onSummaryStyle(event.target.value as SummaryStyle)}
              className={fieldClass}
            >
              {SUMMARY_STYLES.map((style) => (
                <option key={style.id} value={style.id}>
                  {style.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          type="button"
          onClick={() => void generate()}
          disabled={!canSummarize}
          className="inline-flex h-8 w-full items-center justify-center gap-2 rounded-md bg-white text-[13px] font-medium text-black transition hover:bg-[#e7e7e7] disabled:cursor-not-allowed disabled:bg-white/20 disabled:text-white/40"
        >
          {isSummarizing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {isSummarizing ? "Writing" : summary ? "Rewrite summary" : "Summarize"}
        </button>
        {error && <p className="text-[12px] leading-5 text-[#f0a8a8]">{error}</p>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        {summary ? (
          <SummaryCard summary={summary} />
        ) : (
          <p className="pt-2 text-[13px] leading-6 text-[#6f6f6f]">
            The transcript is ready on its own. Summarize it when you want notes, and run it again in another language or style.
          </p>
        )}
      </div>
    </aside>
  );
}
