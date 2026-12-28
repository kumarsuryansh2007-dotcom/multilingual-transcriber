import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.models.languages import LanguageSelectionError, resolve_decode_config
from app.services.live_transcriber import LiveSession

router = APIRouter(tags=["live"])


def _parse_bool(value, default: bool = True) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() not in {"0", "false", "no", "off"}


def _decode_from_query(websocket: WebSocket):
    params = websocket.query_params
    return resolve_decode_config(
        mode=params.get("mode", ""),
        language=params.get("language", "auto"),
        languages=params.get("languages", ""),
    )


@router.websocket("/ws/transcribe")
async def websocket_transcribe(websocket: WebSocket):
    """
    Stream live audio and return partial/final transcript segments.

    Query params or the first text frame (`{"type":"config",...}`) set the language.
    Binary frames are 16 kHz mono PCM s16le, or WebM/Opus when format is "webm".
    Control frames: config, pause, resume, stop, ping.
    """
    await websocket.accept()
    try:
        decode = _decode_from_query(websocket)
    except LanguageSelectionError as exc:
        await websocket.send_json({"type": "error", "message": str(exc)})
        await websocket.close(code=1008)
        return

    audio_format = (websocket.query_params.get("format") or "pcm").lower()
    enable_diarization = _parse_bool(websocket.query_params.get("enable_diarization"), default=True)
    enable_cleanup = _parse_bool(websocket.query_params.get("enable_cleanup"), default=True)
    session = LiveSession(
        decode,
        audio_format=audio_format,
        enable_diarization=enable_diarization,
        enable_cleanup=enable_cleanup,
    )
    await websocket.send_json(
        {
            "type": "ready",
            "sample_rate": 16000,
            "formats": ["pcm", "webm"],
            "mode": decode.mode,
            "language": decode.language,
            "languages": list(decode.languages),
            "enable_diarization": session.enable_diarization,
            "enable_cleanup": session.enable_cleanup,
        }
    )

    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break

            text = message.get("text")
            data = message.get("bytes")
            if text is not None:
                should_close = await _handle_text(websocket, session, text)
                if should_close:
                    break
                continue
            if data:
                session.append_audio(data)
                session.schedule_transcribe(websocket)
    except WebSocketDisconnect:
        return
    except Exception as exc:
        print(f"[WARN] Live WebSocket terminated: {exc}")
        return
    finally:
        session.cancel_cleanup()


async def _handle_text(websocket: WebSocket, session: LiveSession, text: str) -> bool:
    try:
        payload = json.loads(text)
    except json.JSONDecodeError:
        await websocket.send_json({"type": "error", "message": "Control messages must be JSON."})
        return False

    kind = str(payload.get("type") or "")
    if kind == "ping":
        await websocket.send_json({"type": "pong"})
        return False

    if kind == "config":
        try:
            decode = resolve_decode_config(
                mode=str(payload.get("mode") or ""),
                language=str(payload.get("language") or "auto"),
                languages=payload.get("languages") or "",
            )
        except LanguageSelectionError as exc:
            await websocket.send_json({"type": "error", "message": str(exc)})
            return False
        audio_format = payload.get("format")
        enable_diarization = (
            _parse_bool(payload.get("enable_diarization"), default=session.enable_diarization)
            if "enable_diarization" in payload
            else None
        )
        enable_cleanup = (
            _parse_bool(payload.get("enable_cleanup"), default=session.enable_cleanup)
            if "enable_cleanup" in payload
            else None
        )
        session.apply_config(
            decode,
            str(audio_format) if audio_format else None,
            enable_diarization=enable_diarization,
            enable_cleanup=enable_cleanup,
        )
        await websocket.send_json(
            {
                "type": "status",
                "state": "configured",
                "mode": decode.mode,
                "language": decode.language,
                "languages": list(decode.languages),
                "enable_diarization": session.enable_diarization,
                "enable_cleanup": session.enable_cleanup,
            }
        )
        return False

    if kind == "pause":
        session.paused = True
        await websocket.send_json({"type": "status", "state": "paused"})
        return False

    if kind == "resume":
        session.paused = False
        await websocket.send_json({"type": "status", "state": "listening"})
        session.schedule_transcribe(websocket)
        return False

    if kind == "stop":
        session.paused = False
        await session.flush(websocket)
        try:
            await websocket.send_json({"type": "done"})
            await websocket.close()
        except Exception:
            pass
        return True

    await websocket.send_json({"type": "error", "message": f"Unknown control message '{kind}'."})
    return False
