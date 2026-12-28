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
_whisper_lock = threading.Lock()
_diarize_lock = threading.Lock()
_speaker_embedding_lock = threading.Lock()

_whisper_model = None
_faster_whisper_model = None
_diarize_model = None
_diarize_device: Optional[str] = None
_speaker_embedding_model = None
_speaker_embedding_failed = False


def clear_gpu_cache() -> None:
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            for idx in range(torch.cuda.device_count()):
                with torch.cuda.device(idx):
                    torch.cuda.empty_cache()
    except Exception:
        return


def has_hf_token() -> bool:
    token = (settings.HF_TOKEN or "").strip()
    return bool(token) and token != "your_huggingface_token_here"


def has_multi_gpu() -> bool:
    if not (settings.DEVICE or "").strip().startswith("cuda"):
        return False
    try:
        import torch

        return torch.cuda.is_available() and torch.cuda.device_count() > 1
    except Exception:
        return False


def get_diarize_device() -> str:
    if has_multi_gpu():
        return "cuda:1"
    return resolve_device(settings.DEVICE)


def resolve_device(preferred: Optional[str] = None) -> str:
    """Return a usable torch device string, falling back to CPU if CUDA is unavailable."""
    target = (preferred or settings.DEVICE or "cpu").strip()
    if target.startswith("cuda"):
        try:
            import torch

            if torch.cuda.is_available():
                return target
        except Exception:
            pass
        return "cpu"
    return target


def _whisper_device_and_compute() -> tuple[str, int, str]:
    resolved = resolve_device(settings.DEVICE)
    if resolved.startswith("cuda"):
        device_index = 0
        if ":" in resolved:
            try:
                device_index = int(resolved.split(":", 1)[1])
            except ValueError:
                device_index = 0
        return "cuda", device_index, settings.COMPUTE_TYPE
    compute_type = "int8" if settings.COMPUTE_TYPE == "float16" else settings.COMPUTE_TYPE
    return "cpu", 0, compute_type


def get_whisper_model():
    """Singleton WhisperX pipeline. Silero VAD is used when this build supports it."""
    global _whisper_model
    if _whisper_model is not None:
        return _whisper_model

    with _whisper_lock:
        if _whisper_model is not None:
            return _whisper_model

        import whisperx

        device, device_index, compute_type = _whisper_device_and_compute()
        load_kwargs = {
            "device": device,
            "device_index": device_index,
            "compute_type": compute_type,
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

        device, device_index, compute_type = _whisper_device_and_compute()
        _faster_whisper_model = WhisperModel(
            settings.WHISPER_MODEL,
            device=device,
            device_index=device_index,
            compute_type=compute_type,
        )
    return _faster_whisper_model


def get_diarize_model(device: Optional[str] = None):
    global _diarize_model, _diarize_device
    target_device = resolve_device(device or get_diarize_device())
    if _diarize_model is not None and _diarize_device == target_device:
        return _diarize_model

    with _diarize_lock:
        if _diarize_model is not None and _diarize_device == target_device:
            return _diarize_model

        from whisperx.diarize import DiarizationPipeline

        from app.services.diarization import tune_diarization_pipeline

        _diarize_model = DiarizationPipeline(
            token=settings.HF_TOKEN,
            device=target_device,
        )
        _diarize_device = target_device
        tune_diarization_pipeline(_diarize_model)
        print(f"[INFO] Loaded pyannote diarization pipeline on {target_device}")
        return _diarize_model


def prewarm_models() -> None:
    """Optionally pre-warm WhisperX and pyannote models on startup."""
    print("[INFO] Pre-warming ASR and diarization models...")
    try:
        get_whisper_model()
        print("[INFO] WhisperX model pre-warmed.")
    except Exception as exc:
        print(f"[WARN] WhisperX pre-warm failed: {exc}")

    if has_hf_token():
        try:
            get_diarize_model()
            print("[INFO] Pyannote diarization model pre-warmed.")
        except Exception as exc:
            print(f"[WARN] Pyannote diarization pre-warm failed: {exc}")
        try:
            get_speaker_embedding_model()
        except Exception as exc:
            print(f"[WARN] Speaker embedding pre-warm failed: {exc}")
    else:
        print("[INFO] HF_TOKEN not configured; skipping pyannote pre-warm.")

    clear_gpu_cache()


def get_speaker_embedding_model():
    """Thread-safe lazy singleton for live speaker embedding extraction."""
    global _speaker_embedding_model, _speaker_embedding_failed
    if _speaker_embedding_model is not None:
        return _speaker_embedding_model
    if _speaker_embedding_failed:
        return None

    with _speaker_embedding_lock:
        if _speaker_embedding_model is not None:
            return _speaker_embedding_model
        if _speaker_embedding_failed:
            return None

        if not has_hf_token():
            print("[WARN] HF_TOKEN is not set; live speaker separation disabled (using SPEAKER_00).")
            _speaker_embedding_failed = True
            return None

        try:
            import torch
            from pyannote.audio import Inference, Model

            try:
                model = Model.from_pretrained(
                    "pyannote/wespeaker-voxceleb-resnet34-LM",
                    token=settings.HF_TOKEN,
                )
            except TypeError:
                model = Model.from_pretrained(
                    "pyannote/wespeaker-voxceleb-resnet34-LM",
                    use_auth_token=settings.HF_TOKEN,
                )

            if model is None:
                raise RuntimeError("Model.from_pretrained returned None")

            device = torch.device(resolve_device(settings.DEVICE))
            _speaker_embedding_model = Inference(model, window="whole", device=device)
            print(f"[INFO] Loaded live speaker embedding model on {device}")
            return _speaker_embedding_model
        except Exception as exc:
            print(f"[WARN] Could not load live speaker embedding model (using SPEAKER_00): {exc}")
            _speaker_embedding_failed = True
            return None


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
