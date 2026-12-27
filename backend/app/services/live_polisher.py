"""Wispr Flow-style live utterance cleanup via local Ollama."""

import asyncio
import requests

from app.core.config import settings
from app.models.languages import SUPPORTED_LANGUAGES

LIVE_POLISH_TIMEOUT_SECONDS = 4.0

_SYSTEM_PROMPT = """You clean live speech-to-text utterances in real time.
Rules:
1. Remove filler words (um, uh, ah, er, like, you know, basically, and Indic fillers like matlab, andre) when used as hesitation fillers.
2. Fix punctuation and capitalization.
3. Resolve inline self-corrections (for example: "meet Tuesday, wait no, Wednesday" -> "meet Wednesday").
4. NEVER translate, summarize, or change the speaker's original language or script (preserve English, Hindi Devanagari, Kannada script, Hinglish, and Kanglish exactly).
5. Return ONLY the cleaned text with no preamble, explanation, or surrounding quotes."""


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
    return cleaned or original


def _polish_sync(text: str, language: str) -> str:
    model = (settings.LIVE_OLLAMA_MODEL or settings.OLLAMA_MODEL).strip()
    lang_code = (language or "").strip().lower()
    lang_name = SUPPORTED_LANGUAGES.get(lang_code, language or "original")
    system_prompt = (
        f"{_SYSTEM_PROMPT}\n"
        f"The utterance language/code is {lang_name} — keep the exact same language and script."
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
    """Clean filler words and self-corrections using local Ollama; fail silently on timeout/error."""
    raw = (text or "").strip()
    if not raw:
        return text

    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_polish_sync, raw, language),
            timeout=LIVE_POLISH_TIMEOUT_SECONDS + 0.25,
        )
    except Exception:
        return text
