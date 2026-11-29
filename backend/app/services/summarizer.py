from typing import List, Optional

import requests

from app.core.config import settings
from app.models.languages import SUPPORTED_LANGUAGES
from app.models.schemas import SummaryResult, TranscriptSegment

SUMMARY_LANG_NAMES = {
    "en": "English",
    "hi": "Hindi (Devanagari script)",
    "kn": "Kannada (Kannada script)",
    "ta": "Tamil (Tamil script)",
    "te": "Telugu (Telugu script)",
    "mr": "Marathi (Devanagari script)",
    "bn": "Bengali (Bengali script)",
    "es": "Spanish",
    "fr": "French",
    "same": "the primary language used in the transcript",
}

STYLE_GUIDANCE = {
    "executive": (
        "Style: executive briefing. Lead with the outcome, keep the overview tight, "
        "and emphasize decisions and implications."
    ),
    "study_notes": (
        "Style: study notes. Explain concepts so a student can revise from them, "
        "define important terms inside key_takeaways, and use action_items for review prompts or follow-up questions."
    ),
    "action_focused": (
        "Style: action-focused. Make action_items the most complete field, including owners and deadlines when spoken. "
        "Keep the overview to one or two sentences and make key_takeaways decision-oriented."
    ),
}

MAX_CHUNK_CHARS = 12000


def _ollama_chat(prompt: str, json_schema: Optional[dict] = None) -> str:
    payload = {
        "model": settings.OLLAMA_MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "stream": False,
        "keep_alive": "5m",
        "options": {
            "temperature": 0.1,
            "num_ctx": 8192,
        },
    }
    if json_schema is not None:
        payload["format"] = json_schema

    try:
        resp = requests.post(
            f"{settings.OLLAMA_URL}/api/chat",
            json=payload,
            timeout=300,
        )
        resp.raise_for_status()
    except requests.RequestException as exc:
        raise RuntimeError(
            f"Could not reach Ollama at {settings.OLLAMA_URL} with model {settings.OLLAMA_MODEL}. {exc}"
        ) from exc
    return resp.json()["message"]["content"]


def _split_into_chunks(lines: List[str], max_chars: int = MAX_CHUNK_CHARS) -> List[str]:
    chunks: List[str] = []
    current: List[str] = []
    current_len = 0

    for line in lines:
        if current and current_len + len(line) + 1 > max_chars:
            chunks.append("\n".join(current))
            current = [line]
            current_len = len(line)
        else:
            current.append(line)
            current_len += len(line) + 1

    if current:
        chunks.append("\n".join(current))
    return chunks


def summarize_transcript(
    segments: List[TranscriptSegment],
    summary_language: str = "en",
    summary_style: str = "executive",
) -> Optional[SummaryResult]:
    """Map-reduce a speaker transcript into structured JSON with the local Ollama model."""
    usable = [segment for segment in segments if segment.text.strip()]
    if not usable:
        return None

    formatted_lines = [
        f"[{seg.start:.1f}s - {seg.end:.1f}s] {seg.speaker} ({seg.language}): {seg.text}"
        for seg in usable
    ]
    target_lang = SUMMARY_LANG_NAMES.get(summary_language, "English")
    style_text = STYLE_GUIDANCE.get(summary_style, STYLE_GUIDANCE["executive"])
    known_langs = ", ".join(SUPPORTED_LANGUAGES.values())
    chunks = _split_into_chunks(formatted_lines)

    if len(chunks) > 1:
        section_notes: List[str] = []
        for idx, chunk in enumerate(chunks, start=1):
            map_prompt = f"""You are summarizing part {idx} of {len(chunks)} of a speaker-labeled transcript.
The transcript may contain {known_langs}, including code-switching such as Hinglish or Kanglish.
{style_text}
Extract concise bullet points preserving key concepts, decisions, action items, and who said what (keep SPEAKER_XX labels).
Write notes in {target_lang}.

Transcript section:
{chunk}
"""
            section_notes.append(f"--- Part {idx} ---\n{_ollama_chat(map_prompt)}")
        source_material = "\n\n".join(section_notes)
    else:
        source_material = chunks[0]

    final_prompt = f"""You are an expert meeting and lecture summarizer fluent in {known_langs} (including Hinglish and Kanglish).
{style_text}

Analyze the content below and return ONLY valid JSON matching the required schema, written entirely in {target_lang}.

Field rules:
- title: Concise 4-8 word title capturing the main topic.
- overview: Clear 2-4 sentence summary, unless the style asks for shorter.
- key_takeaways: 4-8 concrete bullet points covering core ideas, decisions, or facts.
- action_items: Specific tasks or next steps mentioned (empty list [] if none exist).
- speaker_highlights: One short bullet per speaker summarizing their main role or points (e.g., "SPEAKER_00: Explained the setup...").

Content:
{source_material}
"""
    raw_json = _ollama_chat(final_prompt, json_schema=SummaryResult.model_json_schema())
    try:
        return SummaryResult.model_validate_json(raw_json)
    except Exception as exc:
        raise RuntimeError(f"Ollama returned invalid summary JSON: {exc}") from exc
