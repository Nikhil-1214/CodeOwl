const state = {
  active: false,
  stage: "approach", // approach | edge_case | brute_code | optimize | debrief
  codingPaused: false,
  busy: false,
  problem: { platform: "LeetCode", title: "Untitled Problem", statement_snippet: "" },
  history: [],
  lastAudioUrl: null,
  mediaRecorder: null,
  audioChunks: [],
  recording: false,
  lastCode: null,
  lastLanguage: null,
  session: 0,
};

const el = {
  stagePill: document.getElementById("stagePill"),
  problemBadge: document.getElementById("problemBadge"),
  backendUrl: document.getElementById("backendUrl"),
  sarvamKey: document.getElementById("sarvamKey"),
  userInput: document.getElementById("userInput"),
  micStatus: document.getElementById("micStatus"),
  startBtn: document.getElementById("startBtn"),
  micBtn: document.getElementById("micBtn"),
  sendBtn: document.getElementById("sendBtn"),
  replyBox: document.getElementById("replyBox"),
  focusLineBadge: document.getElementById("focusLineBadge"),
  replayBtn: document.getElementById("replayBtn"),
  codingPauseBtn: document.getElementById("codingPauseBtn"),
  includeCode: document.getElementById("includeCode"),
  codeMeta: document.getElementById("codeMeta"),
  reviewCodeBtn: document.getElementById("reviewCodeBtn"),
  statusLine: document.getElementById("statusLine"),
  replyLanguage: document.getElementById("replyLanguage"),
  scoreBtn: document.getElementById("scoreBtn"),
  scoreResult: document.getElementById("scoreResult"),
};

let currentAudio = null;

function setStatus(msg) {
  el.statusLine.textContent = msg;
}

function getHeaders(isJson = true) {
  const headers = {};
  if (isJson) headers["Content-Type"] = "application/json";
  const key = el.sarvamKey.value.trim();
  if (key) headers["X-Sarvam-Key"] = key;
  return headers;
}

function updateUI() {
  el.stagePill.textContent = state.active
    ? (state.codingPaused ? "CODING PAUSE" : state.stage.replace("_", " "))
    : "IDLE";
  el.micBtn.disabled = !state.active || state.busy || state.codingPaused;
  el.sendBtn.disabled = !state.active || state.busy || state.codingPaused;
  el.codingPauseBtn.disabled = !state.active || state.busy || state.codingPaused;
  el.reviewCodeBtn.disabled = !state.active || state.busy;
  el.replayBtn.disabled = !state.lastAudioUrl || state.codingPaused;
  el.scoreBtn.disabled = !state.active || state.busy || !state.history.length;
  el.codeMeta.textContent = state.codingPaused ? "Silent while coding" : "Ready";
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// Runs in MAIN world to read LeetCode/CodeChef problem + Monaco/CodeMirror code
async function scrapeTabContext(includeCode) {
  const tab = await getActiveTab();
  if (!tab?.id) throw new Error("No active tab found.");

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    args: [includeCode],
    func: (wantCode) => {
      const host = location.hostname;
      const platform = host.includes("codechef") ? "CodeChef" : "LeetCode";

      const titleEl =
        document.querySelector('[data-cy="question-title"]') ||
        document.querySelector("h1") ||
        document.querySelector(".text-title-large");
      const title = (titleEl?.innerText || document.title || "Untitled Problem").trim();

      const descEl =
        document.querySelector('[data-track-load="description_content"]') ||
        document.querySelector(".elfjS") ||
        document.querySelector("#problem-statement");
      const statement_snippet = (descEl?.innerText || "").slice(0, 1500).trim();

      let code = null;
      let language = null;
      let cursorLine = null;

      if (wantCode) {
        // 1. Monaco (LeetCode)
        if (window.monaco?.editor) {
          const editors = window.monaco.editor.getEditors?.() || [];
          const activeEditor = editors[0];
          const model = activeEditor?.getModel?.() || window.monaco.editor.getModels?.()[0];
          if (model) {
            code = model.getValue();
            language = model.getLanguageId?.() || null;
          }
          if (activeEditor?.getPosition) {
            cursorLine = activeEditor.getPosition()?.lineNumber || null;
          }
        }
        // 2. CodeMirror (CodeChef / fallback)
        if (!code) {
          const cm = document.querySelector(".CodeMirror")?.CodeMirror;
          if (cm) {
            code = cm.getValue();
            cursorLine = (cm.getCursor()?.line ?? 0) + 1;
          }
        }
        // 3. Visible DOM fallback
        if (!code) {
          const lines = [...document.querySelectorAll(".view-line, .cm-line")].map((n) => n.innerText);
          if (lines.length) code = lines.join("\n");
        }
      }

      return { platform, title, statement_snippet, code, language, cursorLine };
    },
  });

  return results[0]?.result;
}

async function playTTS(text) {
  if (!text || state.codingPaused) return;
  try {
    const resp = await fetch(`${el.backendUrl.value.trim()}/tts`, {
      method: "POST",
      headers: getHeaders(true),
      body: JSON.stringify({ text, language_code: el.replyLanguage.value }),
    });
    if (!resp.ok) return;
    const data = await resp.json();
    const audioSrc = `data:${data.mime_type};base64,${data.audio_base64}`;
    state.lastAudioUrl = audioSrc;
    if (state.codingPaused) return; // paused while audio was loading
    if (currentAudio) currentAudio.pause();
    currentAudio = new Audio(audioSrc);
    currentAudio.play().catch(() => {});
    updateUI();
  } catch (err) {
    console.warn("TTS skipped:", err);
  }
}

async function sendInterviewTurn({ includeCode = false, overrideStage = null } = {}) {
  if (state.busy) return;
  state.busy = true;
  state.codingPaused = false;
  updateUI();
  setStatus(includeCode ? "Reading editor code & reviewing..." : "Interviewer is thinking...");

  try {
    const ctx = await scrapeTabContext(includeCode);
    state.problem = {
      platform: ctx.platform,
      title: ctx.title,
      statement_snippet: ctx.statement_snippet,
    };
    el.problemBadge.textContent = `${ctx.platform} · ${ctx.title}`;

    const userMsg = el.userInput.value.trim();
    const activeStage = overrideStage || state.stage;

    const payload = {
      stage: activeStage,
      platform: ctx.platform,
      title: ctx.title,
      statement_snippet: ctx.statement_snippet,
      user_message: userMsg,
      include_code: includeCode && Boolean(ctx.code),
      code: includeCode ? ctx.code : null,
      language: includeCode ? ctx.language : null,
      cursor_line: includeCode ? ctx.cursorLine : null,
      history: state.history,
      reply_language: el.replyLanguage.value,
    };

    const resp = await fetch(`${el.backendUrl.value.trim()}/interview/turn`, {
      method: "POST",
      headers: getHeaders(true),
      body: JSON.stringify(payload),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(errText || `HTTP ${resp.status}`);
    }

    const data = await resp.json();
    if (includeCode && ctx.code) {
      state.lastCode = ctx.code;
      state.lastLanguage = ctx.language;
    }
      state.history.push({
    role: "user",
    content: userMsg || (includeCode ? "[Submitted code for review]" : "[Continued]"),
  });
  state.history.push({ role: "assistant", content: data.reply });

    state.stage = data.next_stage;
    el.replyBox.textContent = data.reply;
    el.focusLineBadge.textContent = data.focus_line ? `Line ${data.focus_line}` : "";
    el.userInput.value = "";

    setStatus(includeCode && ctx.code ? `Reviewed ${ctx.language || "code"} (cursor L${ctx.cursorLine || "?"}).` : "Your turn.");
    await playTTS(data.tts_text);
  } catch (err) {
    setStatus(`Error: ${err.message}`);
  } finally {
    state.busy = false;
    updateUI();
  }
}

// Start / Reset Interview
el.startBtn.addEventListener("click", async () => {
  state.active = true;
  state.stage = "approach";
  state.codingPaused = false;
  state.history = [];
  state.session += 1;
  state.lastCode = null;
  state.lastLanguage = null;
  el.scoreResult.replaceChildren();
  state.lastAudioUrl = null;
  el.startBtn.textContent = "Restart Interview";

  try {
    const ctx = await scrapeTabContext(false);
    state.problem = ctx;
    el.problemBadge.textContent = `${ctx.platform} · ${ctx.title}`;
    el.replyBox.textContent = `Welcome! Walk me through your approach for "${ctx.title}" before writing any code.`;
    setStatus("Session started. Speak or type your approach.");
  } catch (err) {
    setStatus(`Open a LeetCode/CodeChef tab first: ${err.message}`);
  }
  updateUI();
});

// Mic toggle (Saaras STT)
let recordTimer = null;
let segmentTimer = null;
let activeStream = null;
let sttQueue = Promise.resolve();

async function transcribeBlob(blob) {
  const form = new FormData();
  form.append("file", blob, "approach.webm");
  const resp = await fetch(`${el.backendUrl.value.trim()}/stt`, {
    method: "POST",
    headers: getHeaders(false),
    body: form,
  });
  if (!resp.ok) throw new Error(await resp.text());
  const data = await resp.json();
  const text = (data.transcript || "").trim();
  if (text) {
    el.userInput.value = el.userInput.value.trim()
      ? `${el.userInput.value.trim()} ${text}`
      : text;
  }
}

function startSegment() {
  if (!activeStream || !state.recording) return;

  const chunks = [];
  const recorder = new MediaRecorder(activeStream);
  state.mediaRecorder = recorder;

  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  recorder.onstop = () => {
    const blob = new Blob(chunks, { type: "audio/webm" });
    if (blob.size > 0) {
      el.micStatus.textContent = state.recording ? "Listening (transcribing part)..." : "Transcribing...";
      sttQueue = sttQueue
        .then(() => transcribeBlob(blob))
        .then(() => {
          if (!state.recording) el.micStatus.textContent = "Transcribed";
        })
        .catch((err) => {
          el.micStatus.textContent = "STT error";
          setStatus(`STT failed: ${err.message}`);
        });
    }
    if (!state.recording && activeStream) {
      activeStream.getTracks().forEach((t) => t.stop());
      activeStream = null;
    }
  };

  recorder.start();
}

function stopRecording() {
  if (recordTimer) { clearInterval(recordTimer); recordTimer = null; }
  if (segmentTimer) { clearInterval(segmentTimer); segmentTimer = null; }
  state.recording = false;
  if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
    state.mediaRecorder.stop();
  }
  el.micBtn.textContent = "Speak (Saaras)";
  el.micBtn.className = "btn-ice";
}

// Mic toggle (Saaras STT — 60s total limit, auto-chunked every 25s)
el.micBtn.addEventListener("click", async () => {
  if (!state.recording) {
    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.recording = true;
      el.micBtn.textContent = "Stop & Transcribe";
      el.micBtn.className = "btn-danger";

      startSegment();

      // Rotate recorder every 25s so every chunk stays safely under Sarvam's 30s limit
      segmentTimer = setInterval(() => {
        if (state.recording && state.mediaRecorder?.state === "recording") {
          state.mediaRecorder.stop();
          startSegment();
        }
      }, 25000);

      let secondsLeft = 60;
      el.micStatus.textContent = `Listening... (${secondsLeft}s)`;
      recordTimer = setInterval(() => {
        secondsLeft -= 1;
        if (secondsLeft <= 0) {
          stopRecording();
        } else {
          el.micStatus.textContent = `Listening... (${secondsLeft}s)`;
        }
      }, 1000);
    } catch (err) {
      if (err.message?.includes("dismissed") || err.name === "NotAllowedError") {
        setStatus("Opening a tab to grant mic permission once—click Allow, then come back here.");
        chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html") });
      } else {
        setStatus(`Mic permission denied: ${err.message}`);
      }
    }
  } else {
    stopRecording();
  }
});
el.sendBtn.addEventListener("click", () => {
  if (state.recording) stopRecording();
  sendInterviewTurn({ includeCode: false });
});

el.codingPauseBtn.addEventListener("click", () => {
  if (state.recording) stopRecording();
  state.codingPaused = true;
  if (currentAudio) currentAudio.pause();
  setStatus("Muted while you code. Click 'Review My Code' when ready.");
  updateUI();
});

el.reviewCodeBtn.addEventListener("click", () => {
  if (state.recording) stopRecording();
  const nextStage = state.stage === "optimize" ? "optimize" : "brute_code";
  sendInterviewTurn({ includeCode: el.includeCode.checked, overrideStage: nextStage });
});

const SCORE_LABELS = {
  approach: "Approach",
  complexity: "Complexity",
  edge_cases: "Edge cases",
  code: "Code",
  communication: "Communication",
};

function renderScorecard(card) {
  const line = (text, className = "") => {
    const node = document.createElement("div");
    node.textContent = text;
    node.className = className;
    return node;
  };
  const rows = Object.entries(SCORE_LABELS).map(([key, label]) => {
    const value = card.scores[key];
    const row = line("", "score-row");
    const meter = document.createElement("meter");
    meter.max = 5;
    meter.value = value ?? 0;
    meter.setAttribute("aria-label", label);
    row.append(line(label), meter, line(value == null ? "n/a" : `${value}/5`));
    return row;
  });
  el.scoreResult.replaceChildren(
    line(card.overall == null ? "Not enough to score" : `Overall ${card.overall} / 5`, "score-total"),
    ...rows,
    line(card.summary),
    line(`Strength: ${card.strength}`),
    line(`Work on: ${card.improve}`)
  );
}

el.scoreBtn.addEventListener("click", async () => {
  if (state.busy) return;
  if (state.recording) stopRecording();
  const session = state.session;
  state.busy = true;
  updateUI();
  setStatus("Scoring your interview...");
  try {
    if (el.includeCode.checked) {
      // Grab the newest code; keep the last reviewed copy if the tab can't be read
      const ctx = await scrapeTabContext(true).catch(() => null);
      if (ctx?.code && ctx.title === state.problem.title) {
        state.lastCode = ctx.code;
        state.lastLanguage = ctx.language;
      }
    }
    const resp = await fetch(`${el.backendUrl.value.trim()}/interview/scorecard`, {
      method: "POST",
      headers: getHeaders(true),
      body: JSON.stringify({
        platform: state.problem.platform,
        title: state.problem.title,
        statement_snippet: state.problem.statement_snippet,
        history: state.history,
        code: el.includeCode.checked ? state.lastCode : null,
        language: state.lastLanguage,
        reply_language: el.replyLanguage.value,
      }),
    });
    if (!resp.ok) throw new Error((await resp.text()) || `HTTP ${resp.status}`);
    const card = await resp.json();
    if (session !== state.session) return; // interview was restarted
    renderScorecard(card);
    setStatus("Scorecard ready.");
  } catch (err) {
    setStatus(`Error: ${err.message}`);
  } finally {
    state.busy = false;
    updateUI();
  }
});

el.replayBtn.addEventListener("click", () => {
  if (state.lastAudioUrl) {
    if (currentAudio) currentAudio.pause();
    currentAudio = new Audio(state.lastAudioUrl);
    currentAudio.play().catch(() => {});
  }
});

updateUI();

// Remember the chosen reply language
chrome.storage.local.get("replyLanguage").then(({ replyLanguage }) => {
  if (replyLanguage) el.replyLanguage.value = replyLanguage;
});
el.replyLanguage.addEventListener("change", () => {
  chrome.storage.local.set({ replyLanguage: el.replyLanguage.value });
});