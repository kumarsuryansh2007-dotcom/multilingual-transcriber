"use client";

import { FileDown, Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { SpeakerNamesModal } from "@/components/SpeakerNamesModal";
import SummaryCard from "@/components/SummaryCard";
import { requestSummary } from "@/lib/api";
import { downloadReportPdf } from "@/lib/export-pdf";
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
  "h-8 w-full rounded-md border border-line bg-canvas px-2 text-[13px] text-ink outline-none focus:border-ink/30";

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
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [pdfModalOpen, setPdfModalOpen] = useState(false);
  const [speakerNames, setSpeakerNames] = useState<Record<string, string>>({});
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const speakers = useMemo(
    () => Array.from(new Set(segments.map((segment) => segment.speaker).filter(Boolean))),
    [segments]
  );
  const canSummarize = segments.length > 0 && !isSummarizing && !isExportingPdf;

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

  const handleGeneratePdf = async (names: Record<string, string>) => {
    setSpeakerNames(names);
    setPdfError(null);
    setIsExportingPdf(true);
    try {
      let activeSummary = summary;
      if (!activeSummary) {
        activeSummary = await requestSummary({
          jobId,
          segments: jobId ? undefined : segments,
          summaryLanguage,
          summaryStyle,
        });
        onSummary(activeSummary);
      }
      downloadReportPdf({
        summary: activeSummary,
        segments,
        speakerNames: names,
      });
      setPdfModalOpen(false);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : "Could not generate PDF.");
    } finally {
      setIsExportingPdf(false);
    }
  };

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface lg:border">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <h2 className="text-[13px] font-medium text-ink">Summary</h2>
        {summary && (
          <div className="flex items-center gap-1 text-[12px] text-muted">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(summaryToText(summary)).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                });
              }}
              className="rounded-md px-2 py-1 hover:bg-raised hover:text-ink"
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              onClick={() => downloadTextFile("summary.md", summaryToMarkdown(summary), "text/markdown")}
              className="rounded-md px-2 py-1 hover:bg-raised hover:text-ink"
            >
              MD
            </button>
            <button
              type="button"
              onClick={() => downloadTextFile("summary.json", JSON.stringify(summary, null, 2), "application/json")}
              className="rounded-md px-2 py-1 hover:bg-raised hover:text-ink"
            >
              JSON
            </button>
          </div>
        )}
      </div>

      <div className="space-y-3 px-4 py-3">
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="mb-1 block text-[11px] text-faint">Language</span>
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
            <span className="mb-1 block text-[11px] text-faint">Style</span>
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
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void generate()}
            disabled={!canSummarize}
            className="inline-flex h-8 flex-1 items-center justify-center gap-2 rounded-md bg-accent text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isSummarizing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isSummarizing ? "Writing" : summary ? "Rewrite summary" : "Summarize"}
          </button>
          <button
            type="button"
            onClick={() => {
              setPdfError(null);
              setPdfModalOpen(true);
            }}
            disabled={!canSummarize}
            title="Download a PDF with the summary followed by the full transcript"
            className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-line px-2.5 text-[12px] font-medium text-ink transition hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40"
          >
            <FileDown className="h-3.5 w-3.5" />
            Export PDF
          </button>
        </div>
        {error && <p className="text-[12px] leading-5 text-danger">{error}</p>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        {summary ? (
          <SummaryCard summary={summary} />
        ) : (
          <p className="pt-2 text-[13px] leading-6 text-faint">
            The transcript is ready on its own. Summarize it when you want notes, and run it again in another language or style.
          </p>
        )}
      </div>

      <SpeakerNamesModal
        open={pdfModalOpen}
        speakers={speakers}
        initialNames={speakerNames}
        needsSummary={summary === null}
        isGenerating={isExportingPdf}
        error={pdfError}
        onClose={() => setPdfModalOpen(false)}
        onConfirm={(names) => void handleGeneratePdf(names)}
      />
    </aside>
  );
}
