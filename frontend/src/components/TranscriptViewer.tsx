"use client";

import { Check, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { downloadTextFile, transcriptToMarkdown, transcriptToText } from "@/lib/export-transcript";
import { formatTimestamp } from "@/lib/format";
import type { TranscriptSegment } from "@/types/transcript";

interface TranscriptViewerProps {
  segments: TranscriptSegment[];
  partial?: TranscriptSegment | null;
  autoScroll?: boolean;
  emptyMessage?: string;
  onSeek?: (seconds: number) => void;
  onEditDialogue?: (partIds: string[], newText: string) => void;
  onRenameSpeaker?: (oldSpeaker: string, newSpeaker: string) => void;
}

const SPEAKER_COLORS = ["#2f5fad", "#9a5b12", "#6d28d9", "#9f1239", "#0f766e"];

interface DialogueGroup {
  id: string;
  speaker: string;
  start: number;
  end: number;
  languages: string[];
  parts: TranscriptSegment[];
  hasPartial: boolean;
}

function groupAdjacentSpeakerDialogues(segments: TranscriptSegment[]): DialogueGroup[] {
  const groups: DialogueGroup[] = [];
  for (const segment of segments) {
    const text = segment.text.trim();
    if (!text) continue;
    const isPartial = segment.id === "live-partial";
    const last = groups[groups.length - 1];
    if (last && last.speaker === segment.speaker) {
      last.end = Math.max(last.end, segment.end);
      if (segment.language && !last.languages.includes(segment.language)) {
        last.languages.push(segment.language);
      }
      last.parts.push(segment);
      if (isPartial) last.hasPartial = true;
    } else {
      groups.push({
        id: segment.id,
        speaker: segment.speaker,
        start: segment.start,
        end: segment.end,
        languages: segment.language ? [segment.language] : [],
        parts: [segment],
        hasPartial: isPartial,
      });
    }
  }
  return groups;
}

export default function TranscriptViewer({
  segments,
  partial = null,
  autoScroll = false,
  emptyMessage = "No transcript segments yet.",
  onSeek,
  onEditDialogue,
  onRenameSpeaker,
}: TranscriptViewerProps) {
  const [query, setQuery] = useState("");
  const [activeSpeakers, setActiveSpeakers] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editingSpeakerGroupId, setEditingSpeakerGroupId] = useState<string | null>(null);
  const [speakerDraft, setSpeakerDraft] = useState("");
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const allSegments = useMemo(
    () => (partial ? [...segments, partial] : segments),
    [partial, segments]
  );

  const dialogues = useMemo(
    () => groupAdjacentSpeakerDialogues(allSegments),
    [allSegments]
  );

  const speakers = useMemo(
    () => Array.from(new Set(allSegments.map((segment) => segment.speaker))),
    [allSegments]
  );
  const languages = useMemo(
    () => Array.from(new Set(allSegments.map((segment) => segment.language).filter(Boolean))),
    [allSegments]
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const speakerFilter = new Set(activeSpeakers);
    return dialogues.filter((group) => {
      const speakerOk = speakerFilter.size === 0 || speakerFilter.has(group.speaker);
      const combinedText = group.parts.map((part) => part.text).join(" ");
      const searchable = `${combinedText} ${group.speaker} ${group.languages.join(" ")}`.toLowerCase();
      return speakerOk && (!needle || searchable.includes(needle));
    });
  }, [activeSpeakers, dialogues, query]);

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

  const exportSegments = allSegments;
  const filtered = visible.length !== dialogues.length;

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
          {filtered ? `${visible.length} shown` : `${dialogues.length} ${dialogues.length === 1 ? "dialogue" : "dialogues"}`}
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
          <p className="px-5 py-10 text-[13px] text-faint">
            {query.trim() || activeSpeakers.length > 0 ? "Nothing matches that search." : emptyMessage}
          </p>
        ) : (
          visible.map((group) => {
            const speakerIndex = Math.max(0, speakers.indexOf(group.speaker));
            const color = SPEAKER_COLORS[speakerIndex % SPEAKER_COLORS.length];
            const finalizedParts = group.parts.filter((part) => part.id !== "live-partial");
            const isCleaning = finalizedParts.some((part) => Boolean(part.cleanupPending) && !part.polished);
            const isPolished = !isCleaning && finalizedParts.some((part) => Boolean(part.polished));
            const isEdited = finalizedParts.some((part) => Boolean(part.edited));
            const onlyPartial = finalizedParts.length === 0 && group.hasPartial;
            const isEditingText = editingGroupId === group.id;
            const isEditingSpeaker = editingSpeakerGroupId === group.id;
            const canEditText = Boolean(onEditDialogue) && finalizedParts.length > 0 && !group.hasPartial;
            const canRenameSpeaker = Boolean(onRenameSpeaker) && finalizedParts.length > 0 && !group.hasPartial;
            const combinedText = finalizedParts.map((part) => part.text).join(" ");
            const hasTextChanges = editDraft !== combinedText;
            const hasSpeakerChanges = speakerDraft !== group.speaker;

            const saveTextEdit = () => {
              if (!onEditDialogue || !editDraft.trim()) return;
              onEditDialogue(
                finalizedParts.map((part) => part.id),
                editDraft
              );
              setEditingGroupId(null);
              setEditDraft("");
            };

            const cancelTextEdit = () => {
              setEditingGroupId(null);
              setEditDraft("");
            };

            const saveSpeakerEdit = () => {
              const trimmed = speakerDraft.trim();
              if (!onRenameSpeaker || !trimmed) return;
              onRenameSpeaker(group.speaker, trimmed);
              setActiveSpeakers((current) =>
                current.map((item) => (item === group.speaker ? trimmed : item))
              );
              setEditingSpeakerGroupId(null);
              setSpeakerDraft("");
            };

            const cancelSpeakerEdit = () => {
              setEditingSpeakerGroupId(null);
              setSpeakerDraft("");
            };

            return (
              <article
                key={group.id}
                className={`grid grid-cols-[112px_minmax(0,1fr)] gap-3 border-b border-line px-4 py-3 transition-colors ${
                  onlyPartial ? "bg-raised" : ""
                }`}
              >
                <div className="pt-0.5">
                  {isEditingSpeaker ? (
                    <div>
                      <input
                        type="text"
                        autoFocus
                        value={speakerDraft}
                        onChange={(event) => setSpeakerDraft(event.target.value)}
                        onBlur={() => {
                          if (!hasSpeakerChanges) cancelSpeakerEdit();
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            if (hasSpeakerChanges) saveSpeakerEdit();
                            else cancelSpeakerEdit();
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            cancelSpeakerEdit();
                          }
                        }}
                        className="h-6 w-full rounded-md border border-line bg-canvas px-1.5 font-mono text-[11px] font-medium text-ink outline-none focus:border-ink/40"
                      />
                      {hasSpeakerChanges && (
                        <div className="mt-1 flex items-center gap-1">
                          <button
                            type="button"
                            disabled={!speakerDraft.trim()}
                            onClick={saveSpeakerEdit}
                            title="Save speaker name"
                            className="inline-flex h-5 items-center gap-0.5 rounded bg-accent px-1.5 text-[10px] font-medium text-accent-ink hover:opacity-90 disabled:opacity-40"
                          >
                            <Check className="h-2.5 w-2.5" />
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={cancelSpeakerEdit}
                            title="Cancel"
                            className="inline-flex h-5 items-center rounded border border-line px-1.5 text-[10px] text-muted hover:bg-raised hover:text-ink"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ) : canRenameSpeaker ? (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSpeakerGroupId(group.id);
                        setSpeakerDraft(group.speaker);
                      }}
                      title="Click to edit speaker name"
                      className="inline-flex max-w-full cursor-text items-center truncate rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-medium transition hover:opacity-80"
                      style={{
                        color,
                        borderColor: `${color}33`,
                        backgroundColor: `${color}12`,
                      }}
                    >
                      {group.speaker}
                    </button>
                  ) : (
                    <span
                      className="inline-flex max-w-full items-center truncate rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-medium"
                      style={{
                        color,
                        borderColor: `${color}33`,
                        backgroundColor: `${color}12`,
                      }}
                    >
                      {group.speaker}
                    </span>
                  )}
                  {onSeek ? (
                    <button
                      type="button"
                      onClick={() => onSeek(group.start)}
                      title="Jump to timestamp"
                      className="mt-1.5 block font-mono text-[11px] text-faint hover:text-ink"
                    >
                      {formatTimestamp(group.start)}
                    </button>
                  ) : (
                    <p className="mt-1.5 font-mono text-[11px] text-faint">{formatTimestamp(group.start)}</p>
                  )}
                </div>
                <div>
                  {isEditingText ? (
                    <div className="space-y-2">
                      <textarea
                        autoFocus
                        rows={Math.min(8, Math.max(2, Math.ceil(editDraft.length / 72)))}
                        value={editDraft}
                        onChange={(event) => setEditDraft(event.target.value)}
                        onBlur={() => {
                          if (!hasTextChanges) cancelTextEdit();
                        }}
                        onKeyDown={(event) => {
                          if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                            event.preventDefault();
                            if (hasTextChanges) saveTextEdit();
                            else cancelTextEdit();
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            cancelTextEdit();
                          }
                        }}
                        className="w-full resize-y rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[14px] leading-6 text-ink outline-none focus:border-ink/30"
                      />
                      {hasTextChanges && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!editDraft.trim()}
                            onClick={saveTextEdit}
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[12px] font-medium text-accent-ink hover:opacity-90 disabled:opacity-40"
                          >
                            <Check className="h-3 w-3" />
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={cancelTextEdit}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2.5 text-[12px] text-muted hover:bg-raised hover:text-ink"
                          >
                            <X className="h-3 w-3" />
                            Cancel
                          </button>
                          <span className="ml-auto text-[11px] text-faint">Ctrl+Enter to save</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p
                      onClick={
                        canEditText
                          ? () => {
                              setEditingGroupId(group.id);
                              setEditDraft(combinedText);
                            }
                          : undefined
                      }
                      title={canEditText ? "Click to edit text" : undefined}
                      className={`text-[14px] leading-6 text-ink ${
                        canEditText ? "-mx-1.5 cursor-text rounded px-1.5 py-0.5 transition hover:bg-raised/60" : ""
                      }`}
                    >
                      {group.parts.map((part, index) => {
                        const partIsPartial = part.id === "live-partial";
                        const partIsCleaning = Boolean(part.cleanupPending) && !part.polished && !partIsPartial;
                        return (
                          <span
                            key={part.id}
                            className={`transition-colors ${
                              partIsPartial
                                ? "text-muted"
                                : partIsCleaning
                                  ? "italic text-muted"
                                  : "text-ink"
                            }`}
                          >
                            {index > 0 ? " " : ""}
                            {part.text}
                          </span>
                        );
                      })}
                    </p>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-faint">
                    <span>
                      {group.languages.join(" · ")}
                      {group.hasPartial ? " · listening" : ""}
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
                    {isEdited && (
                      <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] text-muted">
                        Edited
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
