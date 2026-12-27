from pathlib import Path
from typing import List
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent.parent


class Settings(BaseSettings):
    HF_TOKEN: str = ""
    WHISPER_MODEL: str = "large-v3-turbo"
    DEVICE: str = "cuda"
    COMPUTE_TYPE: str = "float16"

    OLLAMA_URL: str = "http://127.0.0.1:11434"
    OLLAMA_MODEL: str = "gemma3:4b"
    LIVE_OLLAMA_MODEL: str = ""

    LIVE_SPEAKER_THRESHOLD: float = 0.65
    PREWARM_MODELS: bool = True

    UPLOAD_DIR: Path = BASE_DIR / "storage" / "uploads"
    OUTPUT_DIR: Path = BASE_DIR / "storage" / "outputs"
    # "*" keeps browser calls working through a Cloudflare Quick Tunnel, whose origin changes every run.
    CORS_ORIGINS: List[str] = ["*"]

    model_config = SettingsConfigDict(
        env_file=str(BASE_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @model_validator(mode="after")
    def _default_live_ollama_model(self) -> "Settings":
        if not (self.LIVE_OLLAMA_MODEL or "").strip():
            self.LIVE_OLLAMA_MODEL = self.OLLAMA_MODEL
        return self


settings = Settings()
settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
settings.OUTPUT_DIR.mkdir(parents=True, exist_ok=True)