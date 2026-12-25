function extractProblem() {
  const url = window.location.href;

  if (url.includes("leetcode.com/problems/")) {
    const titleEl =
      document.querySelector('[data-cy="question-title"]') ||
      document.querySelector('a[href^="/problems/"]') ||
      document.querySelector("h1");
    const descEl =
      document.querySelector('[data-track-load="description_content"]') ||
      document.querySelector(".elfjS");

    return {
      platform: "LeetCode",
      title: titleEl ? titleEl.innerText.trim() : document.title,
      statement: descEl ? descEl.innerText.trim().slice(0, 3000) : "",
    };
  }

  if (url.includes("codechef.com/")) {
    const titleEl =
      document.querySelector("h1") ||
      document.querySelector(".problem-name") ||
      document.querySelector('[class*="title"]');
    const stmtEl =
      document.querySelector("#problem-statement") ||
      document.querySelector('[class*="problem-statement"]') ||
      document.querySelector("article");

    return {
      platform: "CodeChef",
      title: titleEl ? titleEl.innerText.trim() : document.title,
      statement: stmtEl ? stmtEl.innerText.trim().slice(0, 3000) : "",
    };
  }

  return null;
}

// Listen for messages from the CodeOwl Side Panel
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "GET_PROBLEM") {
    const problem = extractProblem();
    sendResponse({ problem });
  }
  return true; // keeps the message channel open
});

