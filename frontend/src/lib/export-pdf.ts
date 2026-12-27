import { mergeAdjacentSpeakerSegments } from "@/lib/export-transcript";
import { formatTimestamp } from "@/lib/format";
import type { SummaryResult, TranscriptSegment } from "@/types/transcript";

const PAGE_WIDTH_PX = 1240; // ~150 DPI A4 width
const PAGE_HEIGHT_PX = 1754; // ~150 DPI A4 height
const PDF_PAGE_WIDTH_PT = 595.28;
const PDF_PAGE_HEIGHT_PT = 841.89;
const MARGIN_X = 88;
const MARGIN_TOP = 88;
const MARGIN_BOTTOM = 96;
const CONTENT_WIDTH = PAGE_WIDTH_PX - MARGIN_X * 2;

const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", "Nirmala UI", "Noto Sans", sans-serif';
const MONO_FAMILY = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

const SPEAKER_COLORS = ["#2f5fad", "#9a5b12", "#6d28d9", "#9f1239", "#0f766e"];

export function replaceSpeakerLabels(text: string, speakerNames: Record<string, string>): string {
  let result = text;
  const entries = Object.entries(speakerNames)
    .map(([id, name]) => [id, name.trim()] as const)
    .filter(([, name]) => Boolean(name))
    .sort((a, b) => b[0].length - a[0].length);

  for (const [speakerId, name] of entries) {
    const escaped = speakerId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result.replace(new RegExp(`\\b${escaped}\\b`, "g"), name);
  }
  return result;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      lines.push("");
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) {
        lines.push(current);
        current = "";
      }
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        let chunk = "";
        for (const char of Array.from(word)) {
          const nextChunk = chunk + char;
          if (ctx.measureText(nextChunk).width > maxWidth && chunk) {
            lines.push(chunk);
            chunk = char;
          } else {
            chunk = nextChunk;
          }
        }
        current = chunk;
      }
    }
    if (current) lines.push(current);
  }

  return lines.length > 0 ? lines : [""];
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface PdfJpegPage {
  jpegBytes: Uint8Array;
  widthPx: number;
  heightPx: number;
}

/**
 * Assemble JPEG-encoded page images into a valid PDF 1.4 binary byte array.
 * Kept pure so it can also be verified outside the browser DOM.
 */
export function buildPdfFromJpegPages(pages: PdfJpegPage[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // 1-indexed object table; entry 0 is free head
  let cursor = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    cursor += bytes.length;
  };
  const pushAscii = (text: string) => pushBytes(encoder.encode(text));

  pushAscii("%PDF-1.4\n");
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const pageCount = pages.length;
  // Object numbering:
  // 1: Catalog
  // 2: Pages
  // For page i (0..pageCount-1):
  //   pageObjId    = 3 + i * 3
  //   contentObjId = 4 + i * 3
  //   imageObjId   = 5 + i * 3
  const pageIds = pages.map((_, i) => 3 + i * 3);

  const beginObj = (id: number) => {
    offsets[id] = cursor;
    pushAscii(`${id} 0 obj\n`);
  };

  beginObj(1);
  pushAscii("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  beginObj(2);
  pushAscii(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>\nendobj\n`);

  pages.forEach((page, i) => {
    const pageObjId = 3 + i * 3;
    const contentObjId = 4 + i * 3;
    const imageObjId = 5 + i * 3;
    const contentStream = `q\n${PDF_PAGE_WIDTH_PT} 0 0 ${PDF_PAGE_HEIGHT_PT} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBytes = encoder.encode(contentStream);

    beginObj(pageObjId);
    pushAscii(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_PAGE_WIDTH_PT} ${PDF_PAGE_HEIGHT_PT}] ` +
        `/Resources << /XObject << /Im0 ${imageObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );

    beginObj(contentObjId);
    pushAscii(`<< /Length ${contentBytes.length} >>\nstream\n`);
    pushBytes(contentBytes);
    pushAscii("\nendstream\nendobj\n");

    beginObj(imageObjId);
    pushAscii(
      `<< /Type /XObject /Subtype /Image /Width ${page.widthPx} /Height ${page.heightPx} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.length} >>\nstream\n`
    );
    pushBytes(page.jpegBytes);
    pushAscii("\nendstream\nendobj\n");
  });

  const xrefStart = cursor;
  const totalObjects = 2 + pageCount * 3;
  pushAscii(`xref\n0 ${totalObjects + 1}\n`);
  pushAscii("0000000000 65535 f \n");
  for (let id = 1; id <= totalObjects; id++) {
    const offsetStr = String(offsets[id]).padStart(10, "0");
    pushAscii(`${offsetStr} 00000 n \n`);
  }
  pushAscii(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  const output = new Uint8Array(cursor);
  let pos = 0;
  for (const chunk of chunks) {
    output.set(chunk, pos);
    pos += chunk.length;
  }
  return output;
}

class PagePainter {
  private canvases: HTMLCanvasElement[] = [];
  private ctx!: CanvasRenderingContext2D;
  public y = MARGIN_TOP;

  constructor() {
    this.newPage();
  }

  newPage(): void {
    const canvas = document.createElement("canvas");
    canvas.width = PAGE_WIDTH_PX;
    canvas.height = PAGE_HEIGHT_PX;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context is unavailable.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PAGE_WIDTH_PX, PAGE_HEIGHT_PX);
    ctx.textBaseline = "top";
    this.canvases.push(canvas);
    this.ctx = ctx;
    this.y = MARGIN_TOP;
  }

  ensureSpace(neededHeight: number): void {
    if (this.y + neededHeight > PAGE_HEIGHT_PX - MARGIN_BOTTOM) {
      this.newPage();
    }
  }

  drawRule(color = "#e4e4e7", spacingAfter = 24): void {
    this.ensureSpace(spacingAfter + 4);
    this.ctx.fillStyle = color;
    this.ctx.fillRect(MARGIN_X, this.y, CONTENT_WIDTH, 1.5);
    this.y += spacingAfter;
  }

  drawParagraph(
    text: string,
    options: {
      font: string;
      color: string;
      lineHeight: number;
      indent?: number;
      spacingAfter?: number;
      bullet?: string;
    }
  ): void {
    const indent = options.indent ?? 0;
    const maxWidth = CONTENT_WIDTH - indent;
    this.ctx.font = options.font;
    const lines = wrapText(this.ctx, text, maxWidth);

    lines.forEach((line, index) => {
      this.ensureSpace(options.lineHeight);
      this.ctx.font = options.font;
      this.ctx.fillStyle = options.color;
      if (index === 0 && options.bullet) {
        this.ctx.fillText(options.bullet, MARGIN_X + indent - 22, this.y);
      }
      if (line) {
        this.ctx.fillText(line, MARGIN_X + indent, this.y);
      }
      this.y += options.lineHeight;
    });

    this.y += options.spacingAfter ?? 0;
  }

  drawSectionLabel(label: string): void {
    this.ensureSpace(44);
    this.ctx.font = `600 18px ${FONT_FAMILY}`;
    this.ctx.fillStyle = "#71717a";
    this.ctx.fillText(label.toUpperCase(), MARGIN_X, this.y);
    this.y += 32;
  }

  drawDialogue(
    speakerName: string,
    speakerColor: string,
    metaLine: string,
    text: string
  ): void {
    const bodyFont = `400 22px ${FONT_FAMILY}`;
    this.ctx.font = bodyFont;
    const bodyLines = wrapText(this.ctx, text, CONTENT_WIDTH);
    const firstBlockHeight = 32 + Math.min(bodyLines.length, 2) * 32;
    this.ensureSpace(firstBlockHeight);

    this.ctx.font = `600 21px ${FONT_FAMILY}`;
    this.ctx.fillStyle = speakerColor;
    this.ctx.fillText(speakerName, MARGIN_X, this.y);

    const nameWidth = this.ctx.measureText(speakerName).width;
    this.ctx.font = `400 17px ${MONO_FAMILY}`;
    this.ctx.fillStyle = "#71717a";
    this.ctx.fillText(metaLine, MARGIN_X + nameWidth + 16, this.y + 3);
    this.y += 32;

    for (const line of bodyLines) {
      this.ensureSpace(32);
      this.ctx.font = bodyFont;
      this.ctx.fillStyle = "#18181b";
      if (line) {
        this.ctx.fillText(line, MARGIN_X, this.y);
      }
      this.y += 32;
    }

    this.y += 18;
  }

  toPdfJpegPages(title: string): PdfJpegPage[] {
    const total = this.canvases.length;
    return this.canvases.map((canvas, idx) => {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#e4e4e7";
        ctx.fillRect(MARGIN_X, PAGE_HEIGHT_PX - 64, CONTENT_WIDTH, 1);
        ctx.font = `400 16px ${FONT_FAMILY}`;
        ctx.fillStyle = "#71717a";
        ctx.textBaseline = "top";
        const shortTitle = title.length > 64 ? `${title.slice(0, 61)}...` : title;
        ctx.fillText(shortTitle, MARGIN_X, PAGE_HEIGHT_PX - 48);
        const pageLabel = `Page ${idx + 1} of ${total}`;
        const labelWidth = ctx.measureText(pageLabel).width;
        ctx.fillText(pageLabel, PAGE_WIDTH_PX - MARGIN_X - labelWidth, PAGE_HEIGHT_PX - 48);
      }
      const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
      const base64 = dataUrl.split(",", 2)[1] || "";
      return {
        jpegBytes: base64ToBytes(base64),
        widthPx: canvas.width,
        heightPx: canvas.height,
      };
    });
  }
}

export function downloadReportPdf(input: {
  summary: SummaryResult;
  segments: TranscriptSegment[];
  speakerNames: Record<string, string>;
}): void {
  const { summary, segments, speakerNames } = input;
  const resolveSpeaker = (speakerId: string) => speakerNames[speakerId]?.trim() || speakerId;

  const uniqueSpeakers = Array.from(new Set(segments.map((seg) => seg.speaker)));
  const speakerColorMap = new Map<string, string>();
  uniqueSpeakers.forEach((speakerId, idx) => {
    speakerColorMap.set(speakerId, SPEAKER_COLORS[idx % SPEAKER_COLORS.length]);
  });

  const painter = new PagePainter();

  // Header & Title
  const reportTitle = replaceSpeakerLabels(summary.title || "Meeting Summary & Transcript", speakerNames);
  painter.drawParagraph(reportTitle, {
    font: `700 36px ${FONT_FAMILY}`,
    color: "#111827",
    lineHeight: 46,
    spacingAfter: 12,
  });

  const generatedAt = new Date().toLocaleString();
  const participantList = uniqueSpeakers.map(resolveSpeaker).join(", ");
  const metaText = participantList
    ? `Generated ${generatedAt}  ·  Speakers: ${participantList}`
    : `Generated ${generatedAt}`;
  painter.drawParagraph(metaText, {
    font: `400 18px ${FONT_FAMILY}`,
    color: "#71717a",
    lineHeight: 26,
    spacingAfter: 20,
  });

  painter.drawRule("#d4d4d8", 28);

  // Summary Section
  painter.drawSectionLabel("Summary");
  painter.drawParagraph(replaceSpeakerLabels(summary.overview, speakerNames), {
    font: `400 22px ${FONT_FAMILY}`,
    color: "#18181b",
    lineHeight: 33,
    spacingAfter: 24,
  });

  const renderBullets = (heading: string, items: string[]) => {
    if (!items.length) return;
    painter.drawSectionLabel(heading);
    for (const item of items) {
      painter.drawParagraph(replaceSpeakerLabels(item, speakerNames), {
        font: `400 21px ${FONT_FAMILY}`,
        color: "#18181b",
        lineHeight: 31,
        indent: 28,
        bullet: "•",
        spacingAfter: 10,
      });
    }
    painter.y += 14;
  };

  renderBullets("Key Takeaways", summary.key_takeaways);
  renderBullets("Action Items", summary.action_items);
  renderBullets("Speaker Highlights", summary.speaker_highlights);

  // Full Transcript Section
  painter.drawRule("#d4d4d8", 32);
  painter.drawSectionLabel("Full Transcript");

  const mergedDialogues = mergeAdjacentSpeakerSegments(segments);
  for (const dialogue of mergedDialogues) {
    const displayName = resolveSpeaker(dialogue.speaker);
    const color = speakerColorMap.get(dialogue.speaker) ?? SPEAKER_COLORS[0];
    const meta = `${formatTimestamp(dialogue.start)} – ${formatTimestamp(dialogue.end)}  ·  ${dialogue.language}`;
    painter.drawDialogue(displayName, color, meta, dialogue.text);
  }

  const pdfBytes = buildPdfFromJpegPages(painter.toPdfJpegPages(reportTitle));
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy.buffer], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const slug = reportTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${slug || "transcript-summary"}.pdf`;
  anchor.click();
  URL.revokeObjectURL(url);
}
