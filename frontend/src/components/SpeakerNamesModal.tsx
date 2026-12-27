"use client";

import { FileDown, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";

const SPEAKER_COLORS = ["#2f5fad", "#9a5b12", "#6d28d9", "#9f1239", "#0f766e"];

interface SpeakerNamesModalProps {
  open: boolean;
  speakers: string[];
  initialNames: Record<string, string>;
  needsSummary: boolean;
  isGenerating: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (names: Record<string, string>) => void;
}

export function SpeakerNamesModal({
  open,
  speakers,
  initialNames,
  needsSummary,
  isGenerating,
  error,
  onClose,
  onConfirm,
}: SpeakerNamesModalProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    const next: Record<string, string> = {};
    for (const speaker of speakers) {
      next[speaker] = initialNames[speaker] ?? "";
    }
    setDrafts(next);
  }, [initialNames, open, speakers]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isGenerating) onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isGenerating, onClose, open]);

  if (!open) return null;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (isGenerating) return;
    onConfirm(drafts);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="speaker-names-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onClick={() => {
        if (!isGenerating) onClose();
      }}
    >
      <div
        className="w-full max-w-[420px] rounded-xl border border-line bg-surface p-5 shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="speaker-names-modal-title" className="text-[15px] font-medium text-ink">
              Enter speaker names
            </h3>
            <p className="mt-1 text-[12px] leading-5 text-muted">
              {needsSummary
                ? "Name the speakers before generating the summary and full transcript PDF. Blank fields keep their speaker ID."
                : "Name the speakers to include in the summary and full transcript PDF. Blank fields keep their speaker ID."}
            </p>
          </div>
          <button
            type="button"
            disabled={isGenerating}
            onClick={onClose}
            className="rounded-md p-1 text-muted hover:bg-raised hover:text-ink disabled:opacity-40"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={submit} className="mt-4 space-y-3">
          <div className="max-h-60 space-y-2.5 overflow-y-auto pr-1">
            {speakers.map((speaker, index) => {
              const color = SPEAKER_COLORS[index % SPEAKER_COLORS.length];
              return (
                <label key={speaker} className="flex items-center gap-3">
                  <span
                    className="inline-flex w-24 shrink-0 items-center justify-center truncate rounded-md border px-2 py-1 font-mono text-[11px] font-medium"
                    style={{
                      color,
                      borderColor: `${color}33`,
                      backgroundColor: `${color}12`,
                    }}
                  >
                    {speaker}
                  </span>
                  <input
                    type="text"
                    autoFocus={index === 0}
                    disabled={isGenerating}
                    value={drafts[speaker] ?? ""}
                    onChange={(event) =>
                      setDrafts((current) => ({ ...current, [speaker]: event.target.value }))
                    }
                    placeholder={`Name for ${speaker}`}
                    className="h-8 min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 text-[13px] text-ink outline-none placeholder:text-faint focus:border-ink/30 disabled:opacity-50"
                  />
                </label>
              );
            })}
          </div>

          {error && <p className="text-[12px] leading-5 text-danger">{error}</p>}

          <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              disabled={isGenerating}
              onClick={onClose}
              className="h-8 rounded-md border border-line px-3 text-[12px] text-muted hover:bg-raised hover:text-ink disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isGenerating}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[12px] font-medium text-accent-ink hover:opacity-90 disabled:opacity-50"
            >
              {isGenerating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileDown className="h-3.5 w-3.5" />
              )}
              {isGenerating
                ? needsSummary
                  ? "Summarizing & exporting…"
                  : "Generating PDF…"
                : "Generate PDF"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
