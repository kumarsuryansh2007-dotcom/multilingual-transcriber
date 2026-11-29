"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { downloadTextFile, transcriptToMarkdown, transcriptToText } from "@/lib/export-transcript";
import { formatTimestamp } from "@/lib/format";
import type { TranscriptSegment } from "@/types/transcript";

interface TranscriptViewerProps {
  segments: TranscriptSegment[];
  partial?: TranscriptSegment | null;
  autoScroll?: boolean;
}

const SPEAKER_COLORS = ["#e8e8e8", "#9ec1ff", "#e3c48a", "#d2b6f5", "#f0b0b0"];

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
    <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-4 py-2.5">
        <label className="relative min-w-[180px] flex-1">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search transcript"
            className="h-8 w-full rounded-md border border-white/10 bg-transparent px-2.5 text-[13px] text-[#ececec] outline-none placeholder:text-[#5c5c5c] focus:border-white/30"
          />
        </label>
        <button
          type="button"
          onClick={() => void copyTranscript()}
          disabled={exportSegments.length === 0}
          className="h-8 rounded-md px-2.5 text-[12px] text-[#a3a3a3] hover:bg-white/5 hover:text-white disabled:opacity-40"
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
                downloadTextFile("transcript.json", JSON.stringify(exportSegments, null, 2), "application/json");
              }
            }}
            className="h-8 rounded-md px-2 text-[12px] uppercase text-[#8a8a8a] hover:bg-white/5 hover:text-white disabled:opacity-40"
          >
            {kind}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-white/10 px-4 py-2">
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
        <span className="ml-auto text-[12px] text-[#5c5c5c]">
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
          <p className="px-5 py-10 text-[13px] text-[#6f6f6f]">Nothing matches that search.</p>
        ) : (
          visible.map((segment) => {
            const speakerIndex = Math.max(0, speakers.indexOf(segment.speaker));
            const color = SPEAKER_COLORS[speakerIndex % SPEAKER_COLORS.length];
            const isPartial = segment.id === "live-partial";
            return (
              <article
                key={segment.id}
                className={`grid grid-cols-[88px_minmax(0,1fr)] gap-3 border-b border-white/[0.06] px-4 py-3 ${
                  isPartial ? "bg-white/[0.03]" : ""
                }`}
              >
                <div className="pt-0.5">
                  <p className="truncate text-[12px] font-medium" style={{ color }}>
                    {segment.speaker.replace("SPEAKER_", "S")}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-[#5c5c5c]">{formatTimestamp(segment.start)}</p>
                </div>
                <div>
                  <p className="text-[14px] leading-6 text-[#e7e7e7]">{segment.text}</p>
                  <p className="mt-1 text-[11px] text-[#5c5c5c]">
                    {segment.language}
                    {isPartial ? " · listening" : ""}
                  </p>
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
      className={`h-6 rounded-md px-2 text-[12px] ${active ? "bg-white/10 text-white" : "text-[#737373] hover:text-[#cfcfcf]"}`}
      style={active && color ? { color } : undefined}
    >
      {children}
    </button>
  );
}
