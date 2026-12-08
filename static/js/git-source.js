(() => {
  const form = document.querySelector("[data-git-source]");
  if (!form) return;

  const accounts = JSON.parse(document.getElementById("git-oauth-accounts").textContent);
  const account = form.elements.connection;
  const repository = form.elements.repository;
  const revision = form.elements.revision;
  const branch = form.elements.git_branch;
  const repos = document.getElementById("git-repository-picker");
  const branches = document.getElementById("git-branch-picker");
  const status = form.querySelector("[data-git-status]");
  const moreRepos = form.querySelector('[data-git-more="repositories"]');
  const moreBranches = form.querySelector('[data-git-more="branches"]');
  const defaults = new Map();
  let repoRequest, branchRequest, repoCursor, branchCursor;

  function announce(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function add(select, value, label) {
    const existing = [...select.options].find(option => option.value === value);
    if (existing) {
      existing.text = label;
    } else {
      select.add(new Option(label, value));
    }
  }

  async function fetchPage(resource, signal, params) {
    const route = form.dataset.gitSource.replace("/0/git/resource/", "/" + account.value + "/git/" + resource + "/");
    const url = new URL(route, window.location.href);
    url.search = new URLSearchParams(params).toString();
    const response = await fetch(url, { signal, headers: { Accept: "application/json" } });
    if (response.redirected) throw new Error("Sign in again to browse your repositories.");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load this Git source.");
    return data;
  }

  async function loadBranches(preserve = false, cursor = "") {
    branchRequest?.abort();
    const request = branchRequest = new AbortController();
    moreBranches.hidden = true;
    if (!cursor) {
      branchCursor = "";
      branches.replaceChildren(new Option("Choose a branch", ""));
      if (!preserve) branch.value = "";
      if (branch.value) add(branches, branch.value, branch.value);
      branches.value = branch.value;
    }
    if (!repository.value) {
      announce("");
      return;
    }
    announce("Loading branches…");
    try {
      const page = await fetchPage("branches", request.signal, { repository: repository.value, cursor });
      if (request.signal.aborted) return;
      for (const name of page.items) add(branches, name, name);
      const preferred = branch.value || defaults.get(repository.value);
      if (preferred && !cursor) {
        add(branches, preferred, preferred);
        branches.value = preferred;
        branch.value = preferred;
      }
      branchCursor = page.next;
      moreBranches.hidden = !branchCursor;
      announce(branches.options.length === 1 ? "This repository has no branches on this page." : "");
    } catch (error) {
      if (!request.signal.aborted) {
        announce(error.message);
        moreBranches.hidden = false;
      }
    }
  }

  async function loadRepos() {
    repoRequest?.abort();
    const request = repoRequest = new AbortController();
    moreRepos.hidden = true;
    announce("Loading repositories…");
    try {
      do {
        const page = await fetchPage("repositories", request.signal, { cursor: repoCursor });
        if (request.signal.aborted) return;
        for (const item of page.items) {
          defaults.set(item.url, item.default_branch);
          add(repos, item.url, item.private ? `${item.name} · Private` : item.name);
        }
        repoCursor = page.next;
      } while (repoCursor);
      if (repository.value && (!branchRequest || branchRequest.signal.aborted)) loadBranches(true);
      else announce(repos.options.length === 1 ? "No repositories available." : "");
    } catch (error) {
      if (!request.signal.aborted) {
        announce(error.message);
        moreRepos.hidden = false;
      }
    }
  }

  function selectAccount(preserve = false) {
    repoRequest?.abort();
    branchRequest?.abort();
    const oauth = Boolean(accounts[account.value]);
    for (const field of form.querySelectorAll("[data-git-manual]")) field.hidden = oauth;
    for (const field of [repository, revision]) field.required = !oauth;
    form.querySelector("[data-git-repository]").hidden = !oauth;
    form.querySelector("[data-git-branch]").hidden = !oauth;
    announce("");
    defaults.clear();
    repoCursor = branchCursor = "";
    repos.replaceChildren(new Option("Choose a repository", ""));
    branches.replaceChildren(new Option("Choose a branch", ""));
    moreBranches.hidden = true;
    moreRepos.hidden = true;
    if (!preserve) repository.value = revision.value = branch.value = "";
    if (!oauth) return;
    revision.value = "";
    if (repository.value) {
      add(repos, repository.value, repository.value);
      repos.value = repository.value;
    }
    loadRepos();
  }

  account.addEventListener("change", () => selectAccount());
  repos.addEventListener("change", () => {
    repository.value = repos.value;
    loadBranches();
  });
  branches.addEventListener("change", () => { branch.value = branches.value; });
  moreRepos.addEventListener("click", loadRepos);
  moreBranches.addEventListener("click", () => loadBranches(true, branchCursor));
  selectAccount(true);
})();
