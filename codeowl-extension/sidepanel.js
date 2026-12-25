const apiKeyInput = document.getElementById("apiKey");
const approachInput = document.getElementById("approach");
const hintLevelSelect = document.getElementById("hintLevel");
const askBtn = document.getElementById("askBtn");
const output = document.getElementById("output");

chrome.storage.local.get(["sarvamApiKey"], (res) => {
  if (res.sarvamApiKey) apiKeyInput.value = res.sarvamApiKey;
});

apiKeyInput.addEventListener("change", () => {
  chrome.storage.local.set({ sarvamApiKey: apiKeyInput.value.trim() });
});

askBtn.addEventListener("click", async () => {
  output.textContent = "Reading problem...";
  askBtn.disabled = true;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    output.textContent = "No active tab found.";
    askBtn.disabled = false;
    return;
  }

  chrome.tabs.sendMessage(tab.id, { action: "GET_PROBLEM" }, async (response) => {
    if (chrome.runtime.lastError || !response?.problem) {
      output.textContent =
        "Couldn't read the problem. Make sure you're on a LeetCode/CodeChef problem page and refresh it.";
      askBtn.disabled = false;
      return;
    }

    const problemText = `${response.problem.title}\n\n${response.problem.statement}`;
    output.textContent = "CodeOwl is thinking...";

    const headers = { "Content-Type": "application/json" };
    const key = apiKeyInput.value.trim();
    if (key) headers["X-Sarvam-Api-Key"] = key;

    try {
      const res = await fetch("http://127.0.0.1:8000/hint", {
        method: "POST",
        headers,
        body: JSON.stringify({
          problem: problemText,
          approach: approachInput.value.trim() || "Not sure how to start.",
          current_code: "",
          hint_level: Number(hintLevelSelect.value),
        }),
      });

      const rawText = await res.text();
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        output.textContent = rawText || "Empty response from backend.";
        return;
      }

      console.log("[CodeOwl] /hint response:", data);

      if (!res.ok) {
        output.textContent = `Error ${res.status}: ${
          typeof data.detail === "string"
            ? data.detail
            : JSON.stringify(data.detail)
        }`;
        return;
      }

      const hintText =
        data.hint ??
        data.response ??
        data.message ??
        data.choices?.[0]?.message?.content ??
        JSON.stringify(data, null, 2);

      output.textContent = hintText || "Backend returned an empty hint.";
    } catch (err) {
      console.error("[CodeOwl] fetch error:", err);
      output.textContent =
        "Could not reach backend at http://127.0.0.1:8000. Is fastapi dev running?";
    } finally {
      askBtn.disabled = false;
    }
  });
});
