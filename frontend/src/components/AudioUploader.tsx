"use client";

import { FileAudio, X } from "lucide-react";
import { useRef, useState } from "react";
import { formatMegabytes } from "@/lib/format";

const ACCEPTED_EXTENSIONS = [".mp3", ".wav", ".m4a", ".ogg", ".flac", ".mp4"];
const MAX_BYTES = 1024 * 1024 * 1024;

interface AudioUploaderProps {
  audioFile: File | null;
  disabled?: boolean;
  onFileSelect: (file: File) => void;
  onFileClear: () => void;
  onValidationError: (message: string) => void;
}

export function AudioUploader({
  audioFile,
  disabled = false,
  onFileSelect,
  onFileClear,
  onValidationError,
}: AudioUploaderProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const validateAndSelect = (file: File) => {
    const lowerName = file.name.toLowerCase();
    const hasAllowedExtension = ACCEPTED_EXTENSIONS.some((extension) => lowerName.endsWith(extension));
    if ((file.type.startsWith("video/") && file.type !== "video/mp4" && !lowerName.endsWith(".mp4")) || !hasAllowedExtension) {
      onValidationError("Use an audio or MP4 file: MP3, WAV, M4A, OGG, FLAC, or MP4.");
      return;
    }
    if (file.size <= 0) {
      onValidationError("That file is empty.");
      return;
    }
    if (file.size > MAX_BYTES) {
      onValidationError("Audio files must be 1 GB or smaller.");
      return;
    }
    onFileSelect(file);
  };

  if (!audioFile) {
    return (
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setIsDragging(false);
          if (disabled) return;
          const file = event.dataTransfer.files?.[0];
          if (file) validateAndSelect(file);
        }}
        onClick={() => {
          if (!disabled) fileInputRef.current?.click();
        }}
        className={`rounded-lg border border-dashed px-5 py-10 text-center transition ${
          disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"
        } ${isDragging ? "border-ink/40 bg-raised" : "border-line bg-surface hover:border-ink/30"}`}
      >
        <p className="text-[14px] text-ink">Drop audio here</p>
        <p className="mt-1 text-[12px] text-faint">or click to browse · MP3, WAV, M4A, OGG, FLAC, MP4 · 1 GB</p>
        <input
          ref={fileInputRef}
          type="file"
          accept=".mp3,.wav,.m4a,.ogg,.flac,.mp4,audio/*,video/mp4"
          disabled={disabled}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) validateAndSelect(file);
            event.target.value = "";
          }}
          className="hidden"
        />
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <FileAudio className="h-4 w-4 shrink-0 text-muted" />
        <div className="min-w-0">
          <p className="truncate text-[13px] text-ink">{audioFile.name}</p>
          <p className="text-[12px] text-faint">{formatMegabytes(audioFile.size)}</p>
        </div>
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={onFileClear}
        className="rounded-md p-1.5 text-muted hover:bg-raised hover:text-ink disabled:opacity-40"
        title="Remove file"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
