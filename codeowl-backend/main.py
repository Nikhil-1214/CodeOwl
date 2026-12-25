import os
import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from prompts import SYSTEM_PROMPT

load_dotenv()

app = FastAPI(title="CodeOwl API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class HintRequest(BaseModel):
    problem: str
    approach: str
    current_code: str = ""
    hint_level: int = 1


@app.get("/health")
def health():
    return {"status": "ok", "service": "CodeOwl"}


@app.post("/hint")
async def get_hint(
    body: HintRequest,
    x_sarvam_api_key: str | None = Header(default=None),
):
    api_key = (x_sarvam_api_key or os.getenv("SARVAM_API_KEY") or "").strip()
    if not api_key:
        raise HTTPException(status_code=401, detail="Missing X-Sarvam-Api-Key header")

    user_message = (
        f"Hint Level: {body.hint_level}\n"
        f"Problem:\n{body.problem[:2500]}\n\n"
        f"User's Approach:\n{body.approach}\n\n"
        f"Current Code:\n{body.current_code or 'None yet'}"
    )

    payload = {
        "model": "sarvam-105b",
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_message},
        ],
        "temperature": 0.4,
        "max_tokens": 600,
    }

    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.post(
            "https://api.sarvam.ai/v1/chat/completions",
            headers={
                "api-subscription-key": api_key,
                "Content-Type": "application/json",
            },
            json=payload,
        )

    if response.status_code != 200:
        raise HTTPException(status_code=response.status_code, detail=response.text)

    data = response.json()
    choice = (data.get("choices") or [{}])[0]
    message = choice.get("message") or {}

    hint_text = (
        message.get("content")
        or choice.get("text")
        or ""
    ).strip()

    if not hint_text:
        hint_text = "No hint text returned—try increasing max_tokens or asking again."

    return {
        "hint_level": body.hint_level,
        "hint": hint_text,
    }
