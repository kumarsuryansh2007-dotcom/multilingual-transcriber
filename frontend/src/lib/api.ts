import type {
  JobStatusResponse,
  LanguageSelection,
  LiveServerMessage,
  SummaryLanguage,
  SummaryResult,
  SummaryStyle,
  TranscriptSegment,
} from "@/types/transcript";

const DEFAULT_API_BASE = "http://127.0.0.1:8000";

export function apiBase(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL || DEFAULT_API_BASE;
  return configured.replace(/\/+$/, "");
}

export function languageFormFields(selection: LanguageSelection): {
  mode: string;
  language: string;
  languages: string;
} {
  if (selection.mode === "single") {
    return { mode: "single", language: selection.singleLanguage, languages: "" };
  }
  return { mode: "multi", language: "custom", languages: selection.languages.join(",") };
}

export interface LiveSessionOptions {
  enableDiarization?: boolean;
  enableCleanup?: boolean;
}

export function buildWebSocketUrl(
  selection: LanguageSelection,
  format: "pcm" | "webm" = "pcm",
  options: LiveSessionOptions = {}
): string {
  const base = apiBase();
  const url = new URL(base.includes("://") ? base : `http://${base}`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws/transcribe";
  url.search = "";
  const fields = languageFormFields(selection);
  url.searchParams.set("mode", fields.mode);
  url.searchParams.set("language", fields.language);
  if (fields.languages) url.searchParams.set("languages", fields.languages);
  url.searchParams.set("format", format);
  if (options.enableDiarization !== undefined) {
    url.searchParams.set("enable_diarization", String(options.enableDiarization));
  }
  if (options.enableCleanup !== undefined) {
    url.searchParams.set("enable_cleanup", String(options.enableCleanup));
  }
  return url.toString();
}

export function liveConfigMessage(
  selection: LanguageSelection,
  format: "pcm" | "webm",
  options: LiveSessionOptions = {}
): string {
  const fields = languageFormFields(selection);
  return JSON.stringify({
    type: "config",
    mode: fields.mode,
    language: fields.language,
    languages: fields.languages ? fields.languages.split(",") : [],
    format,
    enable_diarization: options.enableDiarization ?? true,
    enable_cleanup: options.enableCleanup ?? true,
  });
}

async function readError(response: Response): Promise<string> {
  const body = await response.json().catch(() => null);
  if (!body) return `Request failed (${response.status})`;
  if (typeof body.detail === "string") return body.detail;
  if (Array.isArray(body.detail)) {
    return body.detail
      .map((item: { msg?: string }) => item?.msg || "Invalid request")
      .join(" ");
  }
  return `Request failed (${response.status})`;
}

export async function startTranscription(
  file: File,
  selection: LanguageSelection
): Promise<{ job_id: string; status: string }> {
  const fields = languageFormFields(selection);
  const formData = new FormData();
  formData.append("file", file);
  formData.append("mode", fields.mode);
  formData.append("language", fields.language);
  formData.append("languages", fields.languages);

  const response = await fetch(`${apiBase()}/api/transcribe`, {
    method: "POST",
    body: formData,
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function fetchJobStatus(jobId: string): Promise<JobStatusResponse> {
  const response = await fetch(`${apiBase()}/api/jobs/${jobId}`, { cache: "no-store" });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function requestSummary(input: {
  jobId?: string | null;
  segments?: TranscriptSegment[];
  summaryLanguage: SummaryLanguage;
  summaryStyle: SummaryStyle;
}): Promise<SummaryResult> {
  const payload: {
    job_id?: string;
    segments?: TranscriptSegment[];
    summary_language: SummaryLanguage;
    summary_style: SummaryStyle;
  } = {
    summary_language: input.summaryLanguage,
    summary_style: input.summaryStyle,
  };

  const cleanSegments = input.segments?.map(({ id, speaker, language, start, end, text }) => ({
    id,
    speaker,
    language,
    start,
    end,
    text,
  }));

  if (cleanSegments && cleanSegments.length > 0 && !input.jobId) {
    payload.segments = cleanSegments;
  } else if (input.jobId) {
    payload.job_id = input.jobId;
  } else if (cleanSegments) {
    payload.segments = cleanSegments;
  }

  const response = await fetch(`${apiBase()}/api/summarize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(await readError(response));
  const data = (await response.json()) as { summary: SummaryResult };
  return data.summary;
}

export function isLiveServerMessage(value: unknown): value is LiveServerMessage {
  return Boolean(value) && typeof value === "object" && "type" in (value as Record<string, unknown>);
}
