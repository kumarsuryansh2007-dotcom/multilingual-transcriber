"use client";

import { Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { downloadTextFile, transcriptToMarkdown, transcriptToText } from "@/lib/export-transcript";
import { formatTimestamp } from "@/lib/format";
import type { TranscriptSegment } from "@/types/transcript";

interface TranscriptViewerProps {
  segments: TranscriptSegment[];
  partial?: TranscriptSegment | null;
  autoScroll?: boolean;
}

const SPEAKER_COLORS = ["#2f5fad", "#9a5b12", "#6d28d9", "#9f1239", "#0f766e"];

export default function TranscriptViewer({ segments, partial = null, autoScroll = false }: TranscriptViewerProps) {
  const [query, setQuery] = useState("");
  const [activeSpeakers, setActiveSpeakers] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const speakers = useMemo(() => Array.from(new Set(segments.map((segment) => segment.speaker))), [segments]);
  const languages = useMemo(
    () => Array.from(new Set(segments.map((segment) => segment.language).filter(Boolean))),
    [segments]
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const speakerFilter = new Set(activeSpeakers);
    const matches = (segment: TranscriptSegment) => {
      const speakerOk = speakerFilter.size === 0 || speakerFilter.has(segment.speaker);
      const text = `${segment.text} ${segment.speaker} ${segment.language}`.toLowerCase();
      return speakerOk && (!needle || text.includes(needle));
    };
    const rows = segments.filter(matches);
    if (partial && matches(partial)) rows.push(partial);
    return rows;
  }, [activeSpeakers, partial, query, segments]);

  useEffect(() => {
    if (!autoScroll || !stickToBottomRef.current) return;
    const node = scrollerRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [autoScroll, visible]);

  const toggleSpeaker = (speaker: string) => {
    setActiveSpeakers((current) =>
      current.includes(speaker) ? current.filter((item) => item !== speaker) : [...current, speaker]
    );
  };

  const exportSegments = partial ? [...segments, partial] : segments;
  const filtered = visible.length !== segments.length + (partial ? 1 : 0);

  const copyTranscript = async () => {
    await navigator.clipboard.writeText(transcriptToText(exportSegments));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <label className="relative min-w-[180px] flex-1">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search transcript"
            className="h-8 w-full rounded-md border border-line bg-transparent px-2.5 text-[13px] text-ink outline-none placeholder:text-faint focus:border-ink/30"
          />
        </label>
        <button
          type="button"
          onClick={() => void copyTranscript()}
          disabled={exportSegments.length === 0}
          className="h-8 rounded-md px-2.5 text-[12px] text-muted hover:bg-raised hover:text-ink disabled:opacity-40"
        >
          {copied ? "Copied" : "Copy"}
        </button>
        {(["txt", "md", "json"] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            disabled={exportSegments.length === 0}
            onClick={() => {
              if (kind === "txt") downloadTextFile("transcript.txt", transcriptToText(exportSegments), "text/plain");
              if (kind === "md") downloadTextFile("transcript.md", transcriptToMarkdown(exportSegments), "text/markdown");
              if (kind === "json") {
                const clean = exportSegments.map(({ id, speaker, language, start, end, text }) => ({
                  id,
                  speaker,
                  language,
                  start,
                  end,
                  text,
                }));
                downloadTextFile("transcript.json", JSON.stringify(clean, null, 2), "application/json");
              }
            }}
            className="h-8 rounded-md px-2 text-[12px] uppercase text-muted hover:bg-raised hover:text-ink disabled:opacity-40"
          >
            {kind}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-4 py-2">
        <MetaButton active={activeSpeakers.length === 0} onClick={() => setActiveSpeakers([])}>
          All
        </MetaButton>
        {speakers.map((speaker, index) => (
          <MetaButton
            key={speaker}
            active={activeSpeakers.includes(speaker)}
            color={SPEAKER_COLORS[index % SPEAKER_COLORS.length]}
            onClick={() => toggleSpeaker(speaker)}
          >
            {speaker}
          </MetaButton>
        ))}
        <span className="ml-auto text-[12px] text-faint">
          {languages.join(" · ")}
          {languages.length > 0 ? " · " : ""}
          {filtered ? `${visible.length} shown` : `${segments.length} segments`}
        </span>
      </div>

      <div
        ref={scrollerRef}
        onScroll={() => {
          const node = scrollerRef.current;
          if (!node) return;
          stickToBottomRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {visible.length === 0 ? (
          <p className="px-5 py-10 text-[13px] text-faint">Nothing matches that search.</p>
        ) : (
          visible.map((segment) => {
            const speakerIndex = Math.max(0, speakers.indexOf(segment.speaker));
            const color = SPEAKER_COLORS[speakerIndex % SPEAKER_COLORS.length];
            const isPartial = segment.id === "live-partial";
            const isCleaning = Boolean(segment.cleanupPending) && !segment.polished && !isPartial;
            const isPolished = Boolean(segment.polished) && !isPartial;
            return (
              <article
                key={segment.id}
                className={`grid grid-cols-[104px_minmax(0,1fr)] gap-3 border-b border-line px-4 py-3 transition-colors ${
                  isPartial ? "bg-raised" : ""
                }`}
              >
                <div className="pt-0.5">
                  <span
                    className="inline-flex max-w-full items-center truncate rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-medium"
                    style={{
                      color,
                      borderColor: `${color}33`,
                      backgroundColor: `${color}12`,
                    }}
                  >
                    {segment.speaker}
                  </span>
                  <p className="mt-1.5 font-mono text-[11px] text-faint">{formatTimestamp(segment.start)}</p>
                </div>
                <div>
                  <p
                    className={`text-[14px] leading-6 transition-colors ${
                      isCleaning ? "italic text-muted" : "text-ink"
                    }`}
                  >
                    {segment.text}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-faint">
                    <span>
                      {segment.language}
                      {isPartial ? " · listening" : ""}
                    </span>
                    {isCleaning && (
                      <span className="inline-flex items-center gap-1 text-[10px] text-muted">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
                        Cleaning
                      </span>
                    )}
                    {isPolished && (
                      <span className="inline-flex items-center gap-1 rounded bg-raised px-1.5 py-0.5 text-[10px] text-muted">
                        <Sparkles className="h-2.5 w-2.5" />
                        Polished
                      </span>
                    )}
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}

function MetaButton({
  children,
  active,
  color,
  onClick,
}: {
  children: string;
  active: boolean;
  color?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`h-6 rounded-md px-2 text-[12px] ${active ? "bg-raised text-ink" : "text-faint hover:text-ink"}`}
      style={active && color ? { color } : undefined}
    >
      {children}
    </button>
  );
}
