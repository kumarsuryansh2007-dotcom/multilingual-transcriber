import type { SummaryResult, TranscriptSegment } from "@/types/transcript";
import { formatTimestamp } from "@/lib/format";

export function transcriptToText(segments: TranscriptSegment[]): string {
  return segments
    .map(
      (segment) =>
        `[${formatTimestamp(segment.start)} – ${formatTimestamp(segment.end)}] ${segment.speaker} (${segment.language})\n${segment.text}`
    )
    .join("\n\n");
}

export function transcriptToMarkdown(segments: TranscriptSegment[]): string {
  const body = segments
    .map(
      (segment) =>
        `**${segment.speaker}** (${segment.language}) · ${formatTimestamp(segment.start)} – ${formatTimestamp(segment.end)}\n\n${segment.text}`
    )
    .join("\n\n");
  return `# Transcript\n\n${body}\n`;
}

export function summaryToText(summary: SummaryResult): string {
  const lines = [summary.title, "", summary.overview];
  if (summary.key_takeaways.length) {
    lines.push("", "Key takeaways", ...summary.key_takeaways.map((item) => `- ${item}`));
  }
  if (summary.action_items.length) {
    lines.push("", "Action items", ...summary.action_items.map((item) => `- ${item}`));
  }
  if (summary.speaker_highlights.length) {
    lines.push("", "Speaker highlights", ...summary.speaker_highlights.map((item) => `- ${item}`));
  }
  return lines.join("\n");
}

export function summaryToMarkdown(summary: SummaryResult): string {
  const lines = [`# ${summary.title}`, "", summary.overview];
  if (summary.key_takeaways.length) {
    lines.push("", "## Key takeaways", ...summary.key_takeaways.map((item) => `- ${item}`));
  }
  if (summary.action_items.length) {
    lines.push("", "## Action items", ...summary.action_items.map((item) => `- ${item}`));
  }
  if (summary.speaker_highlights.length) {
    lines.push("", "## Speaker highlights", ...summary.speaker_highlights.map((item) => `- ${item}`));
  }
  return `${lines.join("\n")}\n`;
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
