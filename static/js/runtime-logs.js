(() => {
  const log = document.querySelector("[data-runtime-logs]");
  if (!log) return;
  const status = document.querySelector("[data-log-status]");
  let timer, request;
  let delay = 5000;

  function announce(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  async function refresh() {
    if (document.hidden || request) return;
    clearTimeout(timer);
    const controller = request = new AbortController();
    try {
      const response = await fetch(log.dataset.runtimeLogs, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (response.redirected) {
        announce("Sign in again to view logs.");
        return;
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to load logs.");
      if (log.textContent !== data.output) {
        const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
        log.textContent = data.output;
        if (follow) log.scrollTop = log.scrollHeight;
      }
      delay = 5000;
      announce(data.output ? "Live" : "No logs yet");
    } catch (error) {
      if (!controller.signal.aborted) {
        delay = Math.min(delay * 2, 60000);
        announce(error.message);
      }
    } finally {
      request = null;
    }
    if (!document.hidden) timer = setTimeout(refresh, controller.signal.aborted ? 0 : delay);
  }

  function pause() {
    clearTimeout(timer);
    request?.abort();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
    else refresh();
  });
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", event => {
    if (event.persisted) refresh();
  });
  refresh();
})();
