# 🦉 CodeOwl — Voice-First Mock Interviewer for LeetCode

**CodeOwl** is a Chrome MV3 Side Panel extension that turns silent DSA practice on **LeetCode** into a realistic, voice-first technical interview. Powered by **Sarvam AI**, it listens to your spoken approach, probes your complexity and edge cases, stays quiet while you code, and reviews your actual Monaco editor code on demand—without spoiling the solution.

---

##  Features

* **Voice-First Interview Loop:** Speak your approach naturally using **Saaras (`saaras:v3`)** STT (with automatic 25-second chunking for up to 60 seconds of continuous speech) and hear concise interviewer follow-ups via **Bulbul (`bulbul:v3`)** TTS.
* **Indic Language Replies:** Choose English or 10 Indian languages for interviewer replies and scorecard feedback. The selected language is remembered between sessions.
* **Structured Interview Stages:** Automatically guides you through a realistic interview flow: `approach` → `edge_case` → `brute_code` → `optimize` → `debrief`
* **Coding Pause (Mute Mode):** Click **Start Coding (Mute)** to silence the interviewer while you implement your solution distraction-free.
* **Opt-In Live Code Review:** When you're ready, click **Review My Code** to scrape your current **Monaco** editor code and cursor line directly from LeetCode for targeted feedback.
* **Interview Scorecard:** After the session, generate a 1–5 score for approach, complexity, edge cases, code, and communication, plus a summary and improvement tip.
* **BYOK & Local Backend:** Supports setting your Sarvam API key in `.env` on the FastAPI backend or passing it directly from the Side Panel settings (`X-Sarvam-Key`).

Supported reply languages: **English, Hindi, Bengali, Tamil, Telugu, Kannada, Malayalam, Marathi, Gujarati, Punjabi, and Odia**.

---

## Architecture Diagram 

![CodeOwl Architecture Diagram](./architecture.png)

---

## Tech Stack

* **Frontend:** Chrome Extension (Manifest V3), Side Panel API, `chrome.scripting` (LeetCode & Monaco scraping), `MediaRecorder` API
* **Backend:** Python, FastAPI, `httpx` (async REST proxy)
* **Sarvam AI:**
  * `sarvam-105b` — Mock interviewer & code reviewer
  * `saaras:v3` — Speech-to-Text
  * `bulbul:v3` — Text-to-Speech

---

## 📁 Project Structure

```text
CodeOwl/
├── codeowl-backend/
│   ├── main.py            # FastAPI server (/stt, /interview/turn, /tts)
│   ├── prompts.py         # Stage-aware interviewer system prompts
│   └── .env               # SARVAM_API_KEY (gitignored)
├── codeowl-extension/
│   ├── manifest.json      # Chrome MV3 manifest (sidePanel, scripting, activeTab)
│   ├── sidepanel.html     # Side panel UI
│   ├── sidepanel.js       # Audio chunking, LeetCode scraping, and interview state machine
│   └── background.js      # Extension action -> open side panel
├── requirements.txt       # Python dependencies
└── README.md
```

---

## 🚀 Getting Started

**Prerequisites:** Python 3.10+, Google Chrome, and a Sarvam AI API key.

### 1. Start the Backend
```bash
cd codeowl-backend
python -m venv .venv
.venv\Scripts\Activate.ps1   # macOS/Linux: source .venv/bin/activate
pip install -r ..\requirements.txt
```

Add your key to `codeowl-backend/.env`:
```env
SARVAM_API_KEY=your_sarvam_api_key_here
```

Run the server:
```bash
uvicorn main:app --reload
```

### 2. Load the Extension
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `codeowl-extension/`.
3. Pin **CodeOwl** to your toolbar. *(On first use, click **Allow** on the mic permission tab that opens.)*

---

## 🎯 How to Use

1. Open any **LeetCode** problem and open the **CodeOwl** Side Panel.
2. Click **Start Mock Interview** to load the problem.
3. Select a **Reply language** if you want the interviewer in another supported language.
4. Click **Speak (Saaras)** to explain your approach, hit **Send Turn**, and listen to the follow-up.
5. Click **Start Coding (Mute)** while writing your solution, then **Review My Code** for feedback and optimization tips.
6. When the session is finished, click **Score My Interview** for a performance scorecard.