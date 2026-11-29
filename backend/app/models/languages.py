"""Language presets shared by file transcription and live transcription."""

from dataclasses import dataclass
from typing import Optional

SUPPORTED_LANGUAGES: dict[str, str] = {
    "en": "English",
    "hi": "Hindi",
    "kn": "Kannada",
    "ta": "Tamil",
    "te": "Telugu",
    "mr": "Marathi",
    "bn": "Bengali",
    "es": "Spanish",
    "fr": "French",
}

# Empty tuple means unconstrained auto-detect across Whisper's languages.
MULTI_PRESETS: dict[str, tuple[str, ...]] = {
    "auto": (),
    "en-hi": ("en", "hi"),
    "en-kn": ("en", "kn"),
    "en-hi-kn": ("en", "hi", "kn"),
}

PRESET_ALIASES: dict[str, str] = {
    "auto": "auto",
    "en-hi": "en-hi",
    "en+hi": "en-hi",
    "hinglish": "en-hi",
    "en-kn": "en-kn",
    "en+kn": "en-kn",
    "kanglish": "en-kn",
    "en-hi-kn": "en-hi-kn",
    "en+hi+kn": "en-hi-kn",
    "custom": "custom",
}

SUMMARY_LANGUAGE_CODES: frozenset[str] = frozenset([*SUPPORTED_LANGUAGES.keys(), "same"])
SUMMARY_STYLES: frozenset[str] = frozenset(["executive", "study_notes", "action_focused"])


class LanguageSelectionError(ValueError):
    """Raised when the client sends a language mode the API cannot apply."""


@dataclass(frozen=True)
class DecodeConfig:
    """How Whisper should be conditioned for one transcription session."""

    mode: str
    language: Optional[str]
    languages: tuple[str, ...]
    initial_prompt: Optional[str]

    @property
    def is_single(self) -> bool:
        return self.mode == "single"


def _split_codes(raw: str | list[str] | tuple[str, ...] | None) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        parts = [str(item) for item in raw]
    else:
        parts = str(raw).split(",")
    return [part.strip().lower() for part in parts if part.strip()]


def build_initial_prompt(codes: tuple[str, ...]) -> Optional[str]:
    """Short decoder hint. Single-language mode does not need one."""
    if not codes:
        return "The conversation may include several languages and code-switching."

    code_set = set(codes)
    if code_set == {"en", "hi"}:
        return "This is a Hinglish conversation mixing English and Hindi."
    if code_set == {"en", "kn"}:
        return "This is a Kanglish conversation mixing English and Kannada."
    if code_set == {"en", "hi", "kn"}:
        return "This conversation mixes English, Hindi, and Kannada, including Hinglish and Kanglish."
    if len(codes) == 1:
        return None

    names = [SUPPORTED_LANGUAGES[code] for code in codes]
    if len(names) == 2:
        joined = f"{names[0]} and {names[1]}"
    else:
        joined = ", ".join(names[:-1]) + f", and {names[-1]}"
    return f"This conversation may switch between {joined}."


def resolve_decode_config(
    mode: str = "",
    language: str = "auto",
    languages: str | list[str] | tuple[str, ...] | None = None,
) -> DecodeConfig:
    """
    Normalize form fields, query params, or a WebSocket config message.

    `mode=""` keeps the previous API working: `auto` is multi-language,
    and a bare language code is single-language.
    """
    mode_key = (mode or "").strip().lower()
    language_key = (language or "auto").strip().lower()
    selected = _split_codes(languages)

    if mode_key not in {"", "single", "multi"}:
        raise LanguageSelectionError("mode must be 'single' or 'multi'.")

    if mode_key == "":
        if language_key in PRESET_ALIASES or language_key == "auto":
            mode_key = "single" if language_key in SUPPORTED_LANGUAGES else "multi"
        elif language_key in SUPPORTED_LANGUAGES:
            mode_key = "single"
        else:
            known = ", ".join(sorted(SUPPORTED_LANGUAGES))
            raise LanguageSelectionError(f"Unsupported language '{language_key}'. Supported codes: {known}.")

    if mode_key == "single":
        if language_key not in SUPPORTED_LANGUAGES:
            known = ", ".join(sorted(SUPPORTED_LANGUAGES))
            raise LanguageSelectionError(
                f"Single-language mode needs one supported code ({known}). Received '{language_key}'."
            )
        return DecodeConfig(
            mode="single",
            language=language_key,
            languages=(language_key,),
            initial_prompt=None,
        )

    preset_key = PRESET_ALIASES.get(language_key)
    if language_key in SUPPORTED_LANGUAGES and preset_key is None:
        raise LanguageSelectionError(
            "Multi-language mode expects a preset (auto, en-hi, en-kn, en-hi-kn, custom), not a single language code."
        )
    if preset_key is None:
        known_presets = "auto, en-hi, en-kn, en-hi-kn, custom"
        raise LanguageSelectionError(f"Unknown multi-language preset '{language_key}'. Use one of: {known_presets}.")

    if preset_key == "custom":
        if not 2 <= len(selected) <= 3:
            raise LanguageSelectionError("Custom multi-language mode requires 2 or 3 language codes.")
        if len(set(selected)) != len(selected):
            raise LanguageSelectionError("Custom language list contains duplicates.")
        unknown = [code for code in selected if code not in SUPPORTED_LANGUAGES]
        if unknown:
            known = ", ".join(sorted(SUPPORTED_LANGUAGES))
            raise LanguageSelectionError(f"Unsupported language code(s): {', '.join(unknown)}. Supported: {known}.")
        codes = tuple(selected)
    else:
        codes = MULTI_PRESETS[preset_key]

    return DecodeConfig(
        mode="multi",
        language=None,
        languages=codes,
        initial_prompt=build_initial_prompt(codes),
    )
