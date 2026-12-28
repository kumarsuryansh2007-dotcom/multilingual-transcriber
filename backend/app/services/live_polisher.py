"""Wispr Flow-style live utterance cleanup via local Ollama."""

import asyncio
import unicodedata
import requests

from app.core.config import settings
from app.models.languages import SUPPORTED_LANGUAGES

LIVE_POLISH_TIMEOUT_SECONDS = 4.0

_SYSTEM_PROMPT = """You make minimal, light cleanup edits to live speech-to-text captions.
Rules:
1. Remove ONLY clear hesitation fillers (um, uh, ah, er, you know, basically, matlab, andre) when they are filler noise.
2. Fix capitalization and punctuation lightly.
3. Resolve ONLY explicit inline self-corrections (e.g. "meet Tuesday, wait no, Wednesday" -> "meet Wednesday").
4. Keep the speaker's exact wording, grammar, and order. NEVER paraphrase, reword, summarize, translate, or complete unfinished sentences (e.g. "So I went to the" -> "So I went to the").
5. Return ONLY the cleaned text with no preamble or quotes."""


def _extract_words(text: str) -> list[str]:
    words: list[str] = []
    for token in text.split():
        # Strip leading/trailing punctuation while keeping Indic combining vowel signs intact.
        stripped = "".join(
            ch for ch in token if not unicodedata.category(ch).startswith(("P", "S"))
        ).strip()
        if stripped:
            words.append(stripped.lower())
    return words


def _is_safe_cleanup(original: str, cleaned: str) -> bool:
    """Reject heavy rewrites, completions, or hallucinations from the small LLM."""
    if not cleaned or cleaned == original:
        return False
    if len(cleaned) > len(original) * 1.15 + 4:
        return False

    orig_words = _extract_words(original)
    clean_words = _extract_words(cleaned)
    if not clean_words:
        return False
    if len(clean_words) < max(1, int(len(orig_words) * 0.35)):
        return False

    orig_set = set(orig_words)
    novel_words = [w for w in clean_words if w not in orig_set]
    # Pure filler/punctuation/self-correction cleanup should not invent new words.
    if len(novel_words) > 1 or (len(orig_words) <= 6 and len(novel_words) > 0):
        return False
    return True


def _clean_response(raw: str, original: str) -> str:
    cleaned = (raw or "").strip()
    if not cleaned:
        return original
    if (
        len(cleaned) >= 2
        and cleaned[0] == cleaned[-1]
        and cleaned[0] in {'"', "'"}
        and not (original.startswith(cleaned[0]) and original.endswith(cleaned[0]))
    ):
        cleaned = cleaned[1:-1].strip()
    if not _is_safe_cleanup(original, cleaned):
        return original
    return cleaned


def _polish_sync(text: str, language: str) -> str:
    model = (settings.LIVE_OLLAMA_MODEL or settings.OLLAMA_MODEL).strip()
    lang_code = (language or "").strip().lower()
    lang_name = SUPPORTED_LANGUAGES.get(lang_code, language or "original")
    system_prompt = (
        f"{_SYSTEM_PROMPT}\n"
        f"Language/script: {lang_name} — preserve the exact same language and script."
    )
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": text},
        ],
        "stream": False,
        "keep_alive": "10m",
        "options": {
            "temperature": 0.0,
            "num_ctx": 1024,
            "num_predict": 128,
        },
    }
    resp = requests.post(
        f"{settings.OLLAMA_URL.rstrip('/')}/api/chat",
        json=payload,
        timeout=LIVE_POLISH_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    content = resp.json().get("message", {}).get("content", "")
    return _clean_response(content, text)


async def polish_live_utterance(text: str, language: str) -> str:
    """Lightly clean filler words and self-corrections via local Ollama; fail silently."""
    raw = (text or "").strip()
    if not raw or len(_extract_words(raw)) < 3:
        return text

    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_polish_sync, raw, language),
            timeout=LIVE_POLISH_TIMEOUT_SECONDS + 0.25,
        )
    except Exception:
        return text
