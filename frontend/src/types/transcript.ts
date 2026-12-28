export const SINGLE_LANGUAGES = [
  { code: "en", label: "English", native: "English" },
  { code: "hi", label: "Hindi", native: "हिन्दी" },
  { code: "kn", label: "Kannada", native: "ಕನ್ನಡ" },
  { code: "ta", label: "Tamil", native: "தமிழ்" },
  { code: "te", label: "Telugu", native: "తెలుగు" },
  { code: "mr", label: "Marathi", native: "मराठी" },
  { code: "bn", label: "Bengali", native: "বাংলা" },
  { code: "es", label: "Spanish", native: "Español" },
  { code: "fr", label: "French", native: "Français" },
] as const;

export type SingleLanguageCode = (typeof SINGLE_LANGUAGES)[number]["code"];
export type LanguageMode = "single" | "multi";
export type SummaryLanguage = SingleLanguageCode | "same";
export type SummaryStyle = "executive" | "study_notes" | "action_focused";

export interface LanguageSelection {
  mode: LanguageMode;
  singleLanguage: SingleLanguageCode;
  languages: SingleLanguageCode[];
}

export const SUMMARY_STYLES: { id: SummaryStyle; label: string; hint: string }[] = [
  { id: "executive", label: "Executive", hint: "Decisions and outcomes" },
  { id: "study_notes", label: "Study notes", hint: "Concepts worth revising" },
  { id: "action_focused", label: "Action focused", hint: "Tasks, owners, deadlines" },
];

export interface TranscriptSegment {
  id: string;
  speaker: string;
  language: string;
  start: number;
  end: number;
  text: string;
  polished?: boolean;
  cleanupPending?: boolean;
  edited?: boolean;
}

export interface SummaryResult {
  title: string;
  overview: string;
  key_takeaways: string[];
  action_items: string[];
  speaker_highlights: string[];
}

export type JobStatus =
  | "queued"
  | "normalizing"
  | "diarizing"
  | "transcribing"
  | "summarizing"
  | "completed"
  | "failed";

export interface JobStatusResponse {
  job_id: string;
  status: JobStatus;
  progress: number;
  error?: string | null;
  segments: TranscriptSegment[];
  summary?: SummaryResult | null;
}

export interface LiveServerMessage {
  type:
    | "ready"
    | "status"
    | "partial"
    | "final"
    | "segment_final"
    | "segment_polished"
    | "partial_clear"
    | "done"
    | "error"
    | "pong";
  segment?: TranscriptSegment;
  segment_id?: string;
  speaker?: string;
  language?: string;
  start?: number;
  end?: number;
  text?: string;
  polished?: boolean;
  message?: string;
  state?: string;
}

export function selectionError(selection: LanguageSelection): string | null {
  if (selection.mode !== "multi") return null;
  if (selection.languages.length < 2 || selection.languages.length > 3) {
    return "Choose 2 or 3 languages.";
  }
  return null;
}

export function defaultLanguageSelection(): LanguageSelection {
  return {
    mode: "single",
    singleLanguage: "en",
    languages: ["en", "hi"],
  };
}
