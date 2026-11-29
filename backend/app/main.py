from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.live import router as live_router
from app.api.routes import router as transcription_router
from app.core.config import settings

app = FastAPI(title="Multilingual Lecture & Meeting Summarizer API", version="0.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS or ["*"],
    allow_origin_regex=r"https://.*\.(trycloudflare\.com|ngrok-free\.app|ngrok\.io)",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(transcription_router)
app.include_router(live_router)


@app.get("/health")
async def health_check():
    return {"status": "ok"}
