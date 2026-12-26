import json
import os
import re
from typing import Literal

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from prompts import InterviewStage, build_messages

load_dotenv()

SARVAM_BASE_URL = "https://api.sarvam.ai"
SARVAM_CHAT_MODEL = os.getenv("SARVAM_CHAT_MODEL", "sarvam-105b")
SARVAM_STT_MODEL = os.getenv("SARVAM_STT_MODEL", "saaras:v3")
SARVAM_TTS_MODEL = os.getenv("SARVAM_TTS_MODEL", "bulbul:v3")


app = FastAPI(title="CodeOwl Mock Interview API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Tighten to chrome-extension://<ID> after publishing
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
    history: list[HistoryTurn] = Field(default_factory=list)


class InterviewTurnResponse(BaseModel):
    reply: str
    tts_text: str
    next_stage: InterviewStage
    focus_line: int | None = None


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
        plain = re.sub(r'\{\s*"reply"[\s\S]*$', "", cleaned).strip() or cleaned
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
    )

    payload = {
        "model": SARVAM_CHAT_MODEL,
        "messages": messages,
        "temperature": 0.6,
        "max_tokens": 500,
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
