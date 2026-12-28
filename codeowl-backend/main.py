import json
import os
import re
from typing import Literal

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from prompts import InterviewStage, LanguageCode, build_messages, build_scorecard_messages

load_dotenv()

SARVAM_BASE_URL = "https://api.sarvam.ai"
SARVAM_CHAT_MODEL = os.getenv("SARVAM_CHAT_MODEL", "sarvam-105b")
SARVAM_STT_MODEL = os.getenv("SARVAM_STT_MODEL", "saaras:v3")
SARVAM_TTS_MODEL = os.getenv("SARVAM_TTS_MODEL", "bulbul:v3")


app = FastAPI(title="CodeOwl Mock Interview API")

# Set EXTENSION_ORIGIN=chrome-extension://<ID> in .env to allow only your extension
ORIGIN_REGEX = re.escape(os.getenv("EXTENSION_ORIGIN", "")) or r"chrome-extension://[a-p]{32}"


@app.middleware("http")
async def block_other_origins(request, call_next):
    origin = request.headers.get("origin")
    if origin and not re.fullmatch(ORIGIN_REGEX, origin):
        return JSONResponse(status_code=403, content={"detail": "Origin not allowed."})
    return await call_next(request)


@app.exception_handler(httpx.HTTPError)
async def sarvam_network_error(request, exc):
    timed_out = isinstance(exc, httpx.TimeoutException)
    return JSONResponse(
        status_code=504 if timed_out else 502,
        content={"detail": "Sarvam timed out. Try again." if timed_out else "Could not reach Sarvam."},
    )


app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=ORIGIN_REGEX,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class HistoryTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class InterviewTurnRequest(BaseModel):
    stage: InterviewStage = "approach"
    platform: str = "LeetCode"
    title: str = "Untitled Problem"
    statement_snippet: str = ""
    user_message: str = ""
    include_code: bool = False
    code: str | None = None
    language: str | None = None
    cursor_line: int | None = None
    reply_language: LanguageCode = "en-IN"
    history: list[HistoryTurn] = Field(default_factory=list)


class InterviewTurnResponse(BaseModel):
    reply: str
    tts_text: str
    next_stage: InterviewStage
    focus_line: int | None = None


class ScorecardRequest(BaseModel):
    platform: str = "LeetCode"
    title: str = "Untitled Problem"
    statement_snippet: str = ""
    history: list[HistoryTurn] = Field(min_length=1)
    code: str | None = None
    language: str | None = None
    reply_language: LanguageCode = "en-IN"


class Scorecard(BaseModel):
    scores: dict[str, int | None]
    overall: float | None
    summary: str
    strength: str
    improve: str


SCORE_KEYS = ("approach", "complexity", "edge_cases", "code", "communication")


class TTSRequest(BaseModel):
    text: str
    language_code: str = "en-IN"
    speaker: str = "shubh"


def resolve_api_key(x_sarvam_key: str | None) -> str:
    key = (x_sarvam_key or os.getenv("SARVAM_API_KEY", "")).strip()
    if not key:
        raise HTTPException(
            status_code=401,
            detail="Missing Sarvam API key. Set SARVAM_API_KEY in .env or pass X-Sarvam-Key.",
        )
    return key


def parse_model_json(raw_text: str | None, fallback_stage: InterviewStage) -> InterviewTurnResponse:
    cleaned = (raw_text or "").strip()
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE)

    # Grab the JSON object starting with "reply" even if prose precedes it
    match = re.search(r'\{\s*"reply"[\s\S]*\}', cleaned)
    json_candidate = match.group(0) if match else cleaned

    try:
        data = json.loads(json_candidate)
        reply = str(data.get("reply", "")).strip() or cleaned
        next_stage = data.get("next_stage", fallback_stage)
        if next_stage not in ("approach", "edge_case", "brute_code", "optimize", "debrief"):
            next_stage = fallback_stage
        focus_line = data.get("focus_line")
        if not isinstance(focus_line, int):
            focus_line = None
        return InterviewTurnResponse(
            reply=reply,
            tts_text=reply,
            next_stage=next_stage,
            focus_line=focus_line,
        )
    except json.JSONDecodeError:
        # Fallback: strip any trailing JSON-like block if parsing still fails
        found = re.search(r'"reply"\s*:\s*"((?:[^"\\]|\\.)*)', cleaned)
        plain = found.group(1).replace('\\"', '"').replace("\\n", " ").rstrip("\\") if found else cleaned
        return InterviewTurnResponse(
            reply=plain,
            tts_text=plain,
            next_stage=fallback_stage,
            focus_line=None,
        )



@app.get("/health")
async def health():
    return {"status": "ok", "model": SARVAM_CHAT_MODEL}


@app.post("/interview/turn", response_model=InterviewTurnResponse)
async def interview_turn(
    req: InterviewTurnRequest,
    x_sarvam_key: str | None = Header(default=None, alias="X-Sarvam-Key"),
):
    api_key = resolve_api_key(x_sarvam_key)

    messages = build_messages(
        stage=req.stage,
        platform=req.platform,
        title=req.title,
        statement_snippet=req.statement_snippet,
        user_message=req.user_message,
        code=req.code if req.include_code else None,
        language=req.language if req.include_code else None,
        cursor_line=req.cursor_line if req.include_code else None,
        history=[t.model_dump() for t in req.history],
        reply_language=req.reply_language,
    )

    payload = {
        "model": SARVAM_CHAT_MODEL,
        "messages": messages,
        "temperature": 0.6,
        "max_tokens": 900,  # Indic scripts need more tokens
        "reasoning_effort": None,
    }


    async with httpx.AsyncClient(timeout=45.0) as client:
        resp = await client.post(
            f"{SARVAM_BASE_URL}/v1/chat/completions",
            headers={
                "api-subscription-key": api_key,
                "Content-Type": "application/json",
            },
            json=payload,
        )

    if resp.status_code >= 400:
        raise HTTPException(status_code=resp.status_code, detail=f"Sarvam chat error: {resp.text}")

    data = resp.json()
    msg = data["choices"][0]["message"]
    raw_content = (msg.get("content") or "").strip()

    if not raw_content:
        raise HTTPException(
            status_code=502,
            detail="Model returned empty content (reasoning tokens exceeded max_tokens). Try again.",
        )

    return parse_model_json(raw_content, fallback_stage=req.stage)


def parse_scorecard(raw: str, has_code: bool) -> Scorecard:
    try:
        data = json.loads(re.search(r"\{[\s\S]*\}", raw).group(0))
    except (AttributeError, json.JSONDecodeError):
        raise HTTPException(status_code=502, detail="Could not read the scorecard. Try again.")
    scores = {}
    for key in SCORE_KEYS:
        value = data.get(key)
        scores[key] = min(5, max(1, value)) if type(value) is int else None
    if not has_code:
        scores["code"] = None
    rated = [v for v in scores.values() if v is not None]
    return Scorecard(
        scores=scores,
        overall=round(sum(rated) / len(rated), 1) if rated else None,
        **{k: str(data.get(k) or "") for k in ("summary", "strength", "improve")},
    )


@app.post("/interview/scorecard", response_model=Scorecard)
async def interview_scorecard(
    req: ScorecardRequest,
    x_sarvam_key: str | None = Header(default=None, alias="X-Sarvam-Key"),
):
    api_key = resolve_api_key(x_sarvam_key)
    payload = {
        "model": SARVAM_CHAT_MODEL,
        "messages": build_scorecard_messages(
            req.platform, req.title, req.statement_snippet,
            [t.model_dump() for t in req.history], req.code, req.language, req.reply_language,
        ),
        "temperature": 0.2,
        "max_tokens": 1200,
        "reasoning_effort": None,
    }
    async with httpx.AsyncClient(timeout=45.0) as client:
        resp = await client.post(
            f"{SARVAM_BASE_URL}/v1/chat/completions",
            headers={"api-subscription-key": api_key, "Content-Type": "application/json"},
            json=payload,
        )
    if resp.status_code >= 400:
        raise HTTPException(status_code=resp.status_code, detail=f"Sarvam chat error: {resp.text}")
    raw = resp.json()["choices"][0]["message"].get("content") or ""
    return parse_scorecard(raw, has_code=bool(req.code and req.code.strip()))


@app.post("/stt")
async def speech_to_text(
    file: UploadFile = File(...),
    language_code: str = Form("unknown"),
    x_sarvam_key: str | None = Header(default=None, alias="X-Sarvam-Key"),
):
    api_key = resolve_api_key(x_sarvam_key)
    audio_bytes = await file.read()

    async with httpx.AsyncClient(timeout=45.0) as client:
        resp = await client.post(
            f"{SARVAM_BASE_URL}/speech-to-text",
            headers={"api-subscription-key": api_key},
            data={"model": SARVAM_STT_MODEL, "language_code": language_code},
            files={"file": (file.filename or "audio.webm", audio_bytes, file.content_type or "audio/webm")},
        )

    if resp.status_code >= 400:
        raise HTTPException(status_code=resp.status_code, detail=f"Sarvam STT error: {resp.text}")

    data = resp.json()
    return {"transcript": data.get("transcript", "").strip()}


@app.post("/tts")
async def text_to_speech(
    req: TTSRequest,
    x_sarvam_key: str | None = Header(default=None, alias="X-Sarvam-Key"),
):
    api_key = resolve_api_key(x_sarvam_key)

    payload = {
        "text": req.text[:2500],
        "target_language_code": req.language_code,
        "speaker": req.speaker,
        "model": SARVAM_TTS_MODEL,
    }

    async with httpx.AsyncClient(timeout=45.0) as client:
        resp = await client.post(
            f"{SARVAM_BASE_URL}/text-to-speech",
            headers={
                "api-subscription-key": api_key,
                "Content-Type": "application/json",
            },
            json=payload,
        )

    if resp.status_code >= 400:
        raise HTTPException(status_code=resp.status_code, detail=f"Sarvam TTS error: {resp.text}")

    data = resp.json()
    audios = data.get("audios", [])
    if not audios:
        raise HTTPException(status_code=502, detail="Sarvam TTS returned no audio.")
    return {"audio_base64": audios[0], "mime_type": "audio/wav"}