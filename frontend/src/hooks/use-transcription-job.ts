"use client";

import { useEffect, useRef, useState } from "react";
import { fetchJobStatus, startTranscription } from "@/lib/api";
import { applyDialogueEdit } from "@/lib/export-transcript";
import type { JobStatusResponse, LanguageSelection } from "@/types/transcript";

const ACTIVE_STATUSES = new Set(["queued", "normalizing", "diarizing", "transcribing", "summarizing"]);

export function useTranscriptionJob() {
  const [job, setJob] = useState<JobStatusResponse | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, []);

  const poll = async (jobId: string) => {
    try {
      const data = await fetchJobStatus(jobId);
      setJob(data);
      if (data.status === "completed") {
        setIsSubmitting(false);
        return;
      }
      if (data.status === "failed") {
        setIsSubmitting(false);
        setError(data.error || "Transcription failed.");
        return;
      }
      pollTimerRef.current = setTimeout(() => {
        void poll(jobId);
      }, 3000);
    } catch (err) {
      setIsSubmitting(false);
      setError(err instanceof Error ? err.message : "Lost connection to the backend.");
    }
  };

  const start = async (file: File, selection: LanguageSelection) => {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    setError(null);
    setJob(null);
    setIsSubmitting(true);
    try {
      const created = await startTranscription(file, selection);
      setJob({
        job_id: created.job_id,
        status: "queued",
        progress: 0,
        segments: [],
        summary: null,
      });
      void poll(created.job_id);
    } catch (err) {
      setIsSubmitting(false);
      setError(err instanceof Error ? err.message : "Failed to start transcription.");
    }
  };

  const reset = () => {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    setJob(null);
    setIsSubmitting(false);
    setError(null);
  };

  const editDialogue = (partIds: string[], newText: string) => {
    setJob((current) => {
      if (!current) return current;
      return {
        ...current,
        segments: applyDialogueEdit(current.segments, partIds, newText),
      };
    });
  };

  const renameSpeaker = (oldSpeaker: string, newSpeaker: string) => {
    const trimmed = newSpeaker.trim();
    if (!trimmed || trimmed === oldSpeaker) return;
    setJob((current) => {
      if (!current) return current;
      return {
        ...current,
        segments: current.segments.map((seg) =>
          seg.speaker === oldSpeaker ? { ...seg, speaker: trimmed } : seg
        ),
      };
    });
  };

  const isProcessing = isSubmitting || (job !== null && ACTIVE_STATUSES.has(job.status));

  return { job, isProcessing, error, setError, start, reset, editDialogue, renameSpeaker };
}
