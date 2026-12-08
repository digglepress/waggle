(() => {
  const status = document.querySelector("[data-upgrade-status]");
  const target = document.querySelector("[data-upgrade-target]");
  if (!status || !target) return;

  async function refresh() {
    try {
      const response = await fetch(window.location.pathname, {
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
      if (response.redirected) {
        window.location.reload();
        return;
      }
      if (!response.ok) throw new Error("Control plane unavailable");
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const panel = page.querySelector("[data-upgrade-phase]");
      if (!panel) throw new Error("Upgrade status unavailable");
      const phase = panel.dataset.upgradePhase;
      if (phase !== "running" && phase !== "queued") {
        window.location.reload();
        return;
      }
      const nextStatus = panel.querySelector("[data-upgrade-status]").textContent.trim();
      if (status.textContent.trim() !== nextStatus) status.textContent = nextStatus;
      target.textContent = panel.querySelector("[data-upgrade-target]").textContent.trim();
    } catch {
      status.textContent = "Reconnecting to Waggle…";
    }
    window.setTimeout(refresh, 4000);
  }

  window.setTimeout(refresh, 4000);
})();
