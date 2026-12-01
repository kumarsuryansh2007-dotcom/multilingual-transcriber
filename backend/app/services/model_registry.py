"""Process-wide WhisperX, faster-whisper, and pyannote loaders.

Models stay in memory for the life of the process. Callers must hold
`inference_lock` around GPU work so a file job and a live session cannot
share the T4 at the same time.
"""

import gc
import threading
from typing import Optional

from app.core.config import settings

inference_lock = threading.Lock()

_whisper_model = None
_faster_whisper_model = None
_diarize_model = None


def clear_gpu_cache() -> None:
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        return


def has_hf_token() -> bool:
    token = (settings.HF_TOKEN or "").strip()
    return bool(token) and token != "your_huggingface_token_here"


def get_whisper_model():
    """Singleton WhisperX pipeline. Silero VAD is used when this build supports it."""
    global _whisper_model
    if _whisper_model is not None:
        return _whisper_model

    import whisperx

    load_kwargs = {
        "device": settings.DEVICE,
        "compute_type": settings.COMPUTE_TYPE,
        "asr_options": {"beam_size": 1},
    }
    try:
        _whisper_model = whisperx.load_model(
            settings.WHISPER_MODEL,
            vad_method="silero",
            **load_kwargs,
        )
    except TypeError:
        _whisper_model = whisperx.load_model(settings.WHISPER_MODEL, **load_kwargs)
    return _whisper_model


def get_faster_whisper_model():
    """
    Return the faster-whisper model already owned by WhisperX.

    A second copy is loaded only if the installed WhisperX pipeline does not
    expose its inner model. That path is logged because it costs extra VRAM.
    """
    global _faster_whisper_model
    pipeline = get_whisper_model()
    for attr in ("model", "asr_model"):
        inner = getattr(pipeline, attr, None)
        if inner is not None and hasattr(inner, "transcribe") and hasattr(inner, "detect_language"):
            return inner

    if _faster_whisper_model is None:
        print("[WARN] WhisperX did not expose its faster-whisper model; loading a second copy.")
        from faster_whisper import WhisperModel

        _faster_whisper_model = WhisperModel(
            settings.WHISPER_MODEL,
            device=settings.DEVICE,
            compute_type=settings.COMPUTE_TYPE,
        )
    return _faster_whisper_model


def get_diarize_model():
    global _diarize_model
    if _diarize_model is None:
        from whisperx.diarize import DiarizationPipeline

        from app.services.diarization import tune_diarization_pipeline

        _diarize_model = DiarizationPipeline(
            token=settings.HF_TOKEN,
            device=settings.DEVICE,
        )
        tune_diarization_pipeline(_diarize_model)
    return _diarize_model


def reset_detected_language(model) -> None:
    """Drop WhisperX's cached tokenizer so the next turn can detect a new language."""
    if hasattr(model, "preset_language"):
        try:
            model.preset_language = None
        except Exception:
            pass
    if hasattr(model, "tokenizer"):
        try:
            model.tokenizer = None
        except Exception:
            pass


def configure_asr_options(model, *, initial_prompt: Optional[str], multilingual: bool) -> None:
    """Apply prompt and beam settings on the WhisperX pipeline, when the build allows it."""
    options = getattr(model, "options", None)
    if options is None:
        return

    updates = {
        "initial_prompt": initial_prompt,
        "multilingual": multilingual,
        "beam_size": 1,
    }
    try:
        from dataclasses import fields, is_dataclass, replace

        if is_dataclass(options):
            allowed = {item.name for item in fields(options)}
            model.options = replace(options, **{key: value for key, value in updates.items() if key in allowed})
            return
    except Exception as exc:
        print(f"[WARN] Could not replace ASR options dataclass: {exc}")

    if hasattr(options, "model_copy"):
        try:
            fields_map = getattr(options, "model_fields", {})
            model.options = options.model_copy(update={key: value for key, value in updates.items() if key in fields_map})
            return
        except Exception as exc:
            print(f"[WARN] Could not copy ASR options model: {exc}")

    for key, value in updates.items():
        if hasattr(options, key):
            try:
                setattr(options, key, value)
            except Exception:
                pass


def choose_language(model, audio, allowed: tuple[str, ...] | list[str]) -> Optional[str]:
    """
    Pick the allowed language with the highest detection score.

    Returns None when no list was provided or when every allowed language is
    a poor match, so the caller can fall back to unconstrained detection.
    """
    allowed_codes = tuple(allowed)
    if not allowed_codes:
        return None

    try:
        _language, _probability, all_probs = model.detect_language(audio)
    except Exception as exc:
        print(f"[WARN] Language detection failed, using {allowed_codes[0]}: {exc}")
        return allowed_codes[0]

    scores = {code: 0.0 for code in allowed_codes}
    if isinstance(all_probs, dict):
        pairs = all_probs.items()
    else:
        pairs = all_probs or []
    for code, prob in pairs:
        if code in scores:
            scores[code] = float(prob)

    best = max(scores, key=scores.get)
    if scores[best] < 0.15:
        return None
    return best
