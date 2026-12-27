from pathlib import Path
import ffmpeg
from fastapi import HTTPException

ALLOWED_EXTENSIONS = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".mp4"}


def validate_audio_file(filename: str, content_type: str = "") -> str:
    ext = Path(filename).suffix.lower()

    if content_type.startswith("video/") and content_type != "video/mp4" and ext != ".mp4":
        raise HTTPException(
            status_code=400,
            detail="Unsupported video format. Please upload audio or MP4 (.mp3, .wav, .m4a, .ogg, .flac, .mp4).",
        )

    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file format '{ext or 'unknown'}'. Allowed formats: {', '.join(sorted(ALLOWED_EXTENSIONS))}.",
        )

    return ext


def normalize_to_wav_16k(input_path: Path, output_path: Path) -> Path:
    try:
        (
            ffmpeg.input(str(input_path), threads=0)
            .output(str(output_path), ar=16000, ac=1, acodec="pcm_s16le", threads=0, vn=None)
            .overwrite_output()
            .run(quiet=True)
        )
    except ffmpeg.Error as exc:
        raise RuntimeError(f"FFmpeg audio normalization failed: {exc}") from exc

    return output_path