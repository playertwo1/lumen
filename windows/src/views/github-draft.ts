import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "../core/bridge";
import { liveBannerSlot } from "../core/live-region";
import { State } from "../core/state";
import { t } from "../i18n/runtime";
import { redrawPreservingFocus } from "./a11y";
import { isBlockedByOpenOverlay } from "./a11y-focus";
import { h, scrollableRegion, svg } from "./dom";
import { ICONS } from "./icons";
import type { ViewActions, ViewHost } from "./views";

export interface DraftRepo {
  name: string;
  base: string;
  private: boolean;
}

export interface DraftRepoPage {
  repos: DraftRepo[];
  hasNext: boolean;
}

export interface DraftReceipt {
  url: string;
  same_head: boolean;
}

export interface DraftInput {
  repo: string;
  base: string;
  head: string;
  title: string;
  body: string;
}

export interface GithubDraftDeps {
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  isTauri?: boolean;
  openUrl?: (url: string) => void;
}

type Phase = "compose" | "review" | "pending" | "receipt" | "error";

export function githubDraftButton(onOpen?: () => void) {
  return h("button", {
    type: "button",
    class: "link-btn gh-new-draft",
    text: t("New draft PR"),
    onclick: () => {
      onOpen?.();
    },
  });
}

export function buildGithubDraftView(
  actions: ViewActions,
  deps?: GithubDraftDeps,
): ViewHost {
  const call =
    deps?.invoke ??
    (<T>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args));
  const inTauri = deps?.isTauri ?? IS_TAURI;
  const openUrl = deps?.openUrl ?? ((url: string) => actions.openUrl(url));

  let phase: Phase = "compose";
  let page = 1;
  let repos: DraftRepo[] = [];
  let hasNext = false;
  let reposLoaded = false;
  let loadingRepos = false;
  let loadToken = 0;
  let draftInput: DraftInput | null = null;
  let draftPrivate = false;
  let receipt: DraftReceipt | null = null;
  let errorMessage = "";
  let primaryFocusEl: HTMLElement | null = null;

  const titleEl = h("h3", {
    class: "gh-draft-title",
    tabindex: -1,
    text: t("New draft PR"),
  });
  const closeBtn = h(
    "button",
    {
      type: "button",
      class: "gh-draft-close",
      "aria-label": t("Close"),
      title: t("Close"),
      onclick: () => cancelAndClose(),
    },
    svg(ICONS.xmark, 12),
  );
  const headerRow = h("div", { class: "gh-draft-head" }, titleEl, closeBtn);
  const bodyHost = h("div", { class: "gh-draft-body" });
  const wrap = h("div", { class: "gh-draft-wrap" }, headerRow, bodyHost);
  const el = h(
    "div",
    { class: "view gh-draft-view" },
    h("div", { class: "card gh-draft-card" }, wrap),
  );

  // ── Compose form controls (preserved across review/error -> Back) ──────────
  const filterInput = h("input", {
    id: "gh-draft-filter",
    type: "text",
    class: "gh-draft-search-input",
    placeholder: t("Filter repositories"),
    "aria-label": t("Filter repositories"),
  });
  const filterWrap = h(
    "div",
    { class: "gh-draft-search" },
    h(
      "span",
      { class: "gh-draft-search-icon", "aria-hidden": "true" },
      svg(ICONS.magnifier, 11),
    ),
    filterInput,
  );
  const repoSelect = h("select", {
    id: "gh-draft-repo",
    class: "gh-draft-select",
    "aria-label": t("Repository"),
    required: true,
  });
  const baseEl = h("span", {
    class: "gh-draft-base",
    text: t("Destination: {branch}", { branch: "—" }),
  });
  const headInput = h("input", {
    id: "gh-draft-head",
    type: "text",
    class: "gh-draft-input",
    "aria-label": t("Source branch"),
    maxlength: 150,
    required: true,
    placeholder: t("my-branch"),
  });
  const titleInput = h("input", {
    id: "gh-draft-title",
    type: "text",
    class: "gh-draft-input",
    "aria-label": t("PR title"),
    maxlength: 150,
    required: true,
  });
  const bodyInput = h("textarea", {
    id: "gh-draft-body",
    class: "gh-draft-textarea",
    "aria-label": t("Description to publish"),
    maxlength: 5000,
    rows: 3,
  });
  const statusBanner = liveBannerSlot({
    tag: "p",
    politeness: "polite",
    class: "gh-draft-status",
    hideWhenEmpty: true,
  });
  const moreBtn = h("button", {
    type: "button",
    class: "link-btn gh-draft-more",
    text: t("Load more repositories"),
    hidden: true,
    onclick: () => {
      void loadPage();
    },
  });
  const cancelBtn = h("button", {
    type: "button",
    class: "gh-draft-btn gh-draft-btn-secondary",
    text: t("Cancel"),
    onclick: () => cancelAndClose(),
  });
  const submitBtn = h("button", {
    type: "submit",
    class: "gh-draft-btn gh-draft-btn-primary",
    text: t("Review and ask for approval"),
    disabled: true,
  });

  const composeForm = h(
    "form",
    {
      class: "gh-draft-form",
      "aria-description": t(
        "Choose the project and a branch already on GitHub. Lumen does not push or merge.",
      ),
    },
    h(
      "div",
      { class: "gh-draft-grid" },
      h(
        "div",
        { class: "gh-draft-field" },
        h("label", {
          class: "gh-draft-label",
          for: "gh-draft-filter",
          text: t("Filter repositories"),
        }),
        filterWrap,
      ),
      h(
        "div",
        { class: "gh-draft-field" },
        h(
          "div",
          { class: "gh-draft-label-row" },
          h("label", {
            class: "gh-draft-label",
            for: "gh-draft-repo",
            text: t("Repository"),
          }),
          baseEl,
        ),
        repoSelect,
      ),
    ),
    h(
      "div",
      { class: "gh-draft-grid" },
      h(
        "div",
        { class: "gh-draft-field" },
        h("label", {
          class: "gh-draft-label",
          for: "gh-draft-head",
          text: t("Source branch"),
        }),
        headInput,
      ),
      h(
        "div",
        { class: "gh-draft-field" },
        h("label", {
          class: "gh-draft-label",
          for: "gh-draft-title",
          text: t("PR title"),
        }),
        titleInput,
      ),
    ),
    h(
      "div",
      { class: "gh-draft-field gh-draft-field-desc" },
      h("label", {
        class: "gh-draft-label",
        for: "gh-draft-body",
        text: t("Description to publish"),
      }),
      bodyInput,
    ),
    h(
      "div",
      { class: "gh-draft-footer" },
      h("div", { class: "gh-draft-meta" }, statusBanner.el, moreBtn),
      h("div", { class: "gh-draft-actions" }, cancelBtn, submitBtn),
    ),
  );

  const selectedRepo = () =>
    repos.find((repo) => repo.name === repoSelect.value);

  const renderBase = () => {
    baseEl.textContent = t("Destination: {branch}", {
      branch: selectedRepo()?.base ?? "—",
    });
    submitBtn.disabled = !selectedRepo();
  };

  const updateSelect = () => {
    const previous = repoSelect.value;
    const query = filterInput.value.trim().toLocaleLowerCase();
    const options = repos.filter((r) =>
      r.name.toLocaleLowerCase().includes(query),
    );
    repoSelect.replaceChildren(
      h("option", { value: "", text: t("Select a project") }),
      ...options.map((r) =>
        h("option", {
          value: r.name,
          text: r.name + (r.private ? ` ${t("(private)")}` : ""),
        }),
      ),
    );
    repoSelect.value = options.some((r) => r.name === previous) ? previous : "";
    renderBase();
  };

  filterInput.oninput = updateSelect;
  repoSelect.onchange = renderBase;

  const loadPage = async () => {
    if (!inTauri || loadingRepos) return;
    loadingRepos = true;
    const token = loadToken;
    moreBtn.disabled = true;
    if (!repos.length) {
      statusBanner.show(t("Loading your repositories…"));
    }
    try {
      const next = await call<DraftRepoPage>("github_draft_repositories", {
        page,
      });
      if (token !== loadToken) return;
      repos = [
        ...new Map([...repos, ...next.repos].map((r) => [r.name, r])).values(),
      ];
      reposLoaded = true;
      hasNext = Boolean(next.hasNext);
      if (repos.length) {
        statusBanner.clear();
      } else {
        statusBanner.show(t("No repository is available for this token."));
      }
      moreBtn.hidden = !hasNext;
      page++;
      updateSelect();
    } catch (error) {
      if (token !== loadToken) return;
      statusBanner.show(
        typeof error === "string" ? error : t("Could not list the projects."),
        { politeness: "assertive", force: true },
      );
    } finally {
      if (token === loadToken) {
        loadingRepos = false;
        moreBtn.disabled = false;
      }
    }
  };

  const resetForm = () => {
    loadToken++;
    phase = "compose";
    page = 1;
    repos = [];
    hasNext = false;
    reposLoaded = false;
    loadingRepos = false;
    draftInput = null;
    draftPrivate = false;
    receipt = null;
    errorMessage = "";
    filterInput.value = "";
    repoSelect.value = "";
    headInput.value = "";
    titleInput.value = "";
    bodyInput.value = "";
    moreBtn.hidden = true;
    statusBanner.clear();
    updateSelect();
  };

  const cancelAndClose = () => {
    if (phase === "pending") return;
    resetForm();
    actions.holdOpen(false);
    actions.setView("overview");
  };

  const submitForApproval = () => {
    if (phase === "pending" || !draftInput || !inTauri) return;
    const input = draftInput;
    phase = "pending";
    errorMessage = "";
    receipt = null;
    actions.holdOpen(true);
    renderPhase();
    void (async () => {
      try {
        const result = await call<DraftReceipt>("github_create_draft", {
          input,
        });
        receipt = result;
        errorMessage = "";
        phase = "receipt";
      } catch (error) {
        receipt = null;
        errorMessage =
          typeof error === "string"
            ? error
            : t("Could not confirm the PR. Check GitHub before trying again.");
        phase = "error";
      }
      actions.holdOpen(true);
      renderPhase();
      actions.setView("githubDraft");
      const activeAfter = document.activeElement as HTMLElement | null;
      if (
        !activeAfter ||
        activeAfter === document.body ||
        wrap.contains(activeAfter)
      ) {
        primaryFocusEl?.focus();
      }
    })();
  };

  composeForm.onsubmit = (event) => {
    event.preventDefault();
    const repo = selectedRepo();
    if (!repo || !headInput.value.trim() || !titleInput.value.trim()) return;
    draftInput = {
      repo: repo.name,
      base: repo.base,
      head: headInput.value.trim(),
      title: titleInput.value.trim(),
      body: bodyInput.value,
    };
    draftPrivate = repo.private;
    phase = "review";
    renderPhase();
    primaryFocusEl?.focus();
  };

  function renderPhase() {
    const activeBefore = document.activeElement as HTMLElement | null;
    const focusWasInWrap = Boolean(activeBefore && wrap.contains(activeBefore));
    redrawPreservingFocus(
      bodyHost,
      () => {
        primaryFocusEl = null;

        if (phase === "compose") {
          titleEl.textContent = t("New draft PR");
          closeBtn.hidden = false;
          bodyHost.append(composeForm);
          primaryFocusEl = filterInput;
          return;
        }

        if (phase === "review" && draftInput) {
          titleEl.textContent = t("Review the publication");
          closeBtn.hidden = false;
          const preview = scrollableRegion(
            h("pre", {
              class: "gh-draft-preview",
              text: draftInput.body || t("(no description)"),
            }),
            t("Description to publish"),
          );
          const backBtn = h("button", {
            type: "button",
            class: "gh-draft-btn gh-draft-btn-secondary",
            text: t("Back"),
            onclick: () => {
              phase = "compose";
              renderPhase();
              primaryFocusEl?.focus();
            },
          });
          const confirmBtn = h("button", {
            type: "button",
            class: "gh-draft-btn gh-draft-btn-primary",
            text: t("Ask for approval on the island"),
            onclick: () => submitForApproval(),
          });
          bodyHost.append(
            h(
              "section",
              { class: "gh-draft-panel" },
              h("p", {
                class: "gh-draft-summary",
                text: `${draftInput.repo}: ${draftInput.head} → ${draftInput.base}${draftPrivate ? ` ${t("(private)")}` : ` ${t("(public)")}`}`,
              }),
              h("strong", {
                class: "gh-draft-pr-title",
                text: draftInput.title,
              }),
              preview,
              h("p", {
                class: "gh-draft-note",
                text: t(
                  "The PR is only created as a draft after you allow it on the island.",
                ),
              }),
              h(
                "div",
                { class: "gh-draft-footer" },
                h("div", { class: "gh-draft-meta" }),
                h("div", { class: "gh-draft-actions" }, backBtn, confirmBtn),
              ),
            ),
          );
          primaryFocusEl = confirmBtn;
          return;
        }

        if (phase === "pending" && draftInput) {
          titleEl.textContent = t("Opening a PR");
          closeBtn.hidden = true;
          const pendingStatus = liveBannerSlot({
            tag: "p",
            politeness: "polite",
            class: "gh-draft-note",
          });
          pendingStatus.show(
            t(
              "The PR is only created as a draft after you allow it on the island.",
            ),
          );
          bodyHost.append(
            h(
              "section",
              { class: "gh-draft-panel gh-draft-panel-center" },
              h("p", {
                class: "gh-draft-summary",
                text: `${draftInput.repo}: ${draftInput.head} → ${draftInput.base}`,
              }),
              h("strong", {
                class: "gh-draft-pr-title",
                text: draftInput.title,
              }),
              pendingStatus.el,
            ),
          );
          return;
        }

        if (phase === "receipt" && receipt) {
          titleEl.textContent = t("Draft PR created");
          closeBtn.hidden = true;
          const result = receipt;
          const openBtn = h("button", {
            type: "button",
            class: "gh-draft-btn gh-draft-btn-primary",
            text: t("Open on GitHub"),
            onclick: () => {
              openUrl(result.url);
            },
          });
          const doneBtn = h("button", {
            type: "button",
            class: "gh-draft-btn gh-draft-btn-secondary",
            text: t("Close"),
            onclick: () => cancelAndClose(),
          });
          bodyHost.append(
            h(
              "section",
              { class: "gh-draft-panel gh-draft-panel-center" },
              h("p", {
                class: result.same_head
                  ? "gh-draft-receipt-url"
                  : "gh-draft-receipt-warn",
                text: result.same_head
                  ? result.url
                  : t(
                      "The branch changed while sending. Open the PR and check the commit before going on.",
                    ),
              }),
              h(
                "div",
                { class: "gh-draft-footer" },
                h("div", { class: "gh-draft-meta" }),
                h("div", { class: "gh-draft-actions" }, doneBtn, openBtn),
              ),
            ),
          );
          primaryFocusEl = openBtn;
          return;
        }

        // Error state
        titleEl.textContent = t("Opening a PR");
        closeBtn.hidden = true;
        const alertBanner = liveBannerSlot({
          tag: "p",
          politeness: "assertive",
          class: "gh-draft-alert",
        });
        alertBanner.show(
          errorMessage ||
            t("Could not confirm the PR. Check GitHub before trying again."),
          { politeness: "assertive", force: true },
        );
        const doneBtn = h("button", {
          type: "button",
          class: "gh-draft-btn gh-draft-btn-secondary",
          text: t("Close"),
          onclick: () => cancelAndClose(),
        });
        const backBtn = h("button", {
          type: "button",
          class: "gh-draft-btn gh-draft-btn-secondary",
          text: t("Back"),
          onclick: () => {
            phase = "compose";
            renderPhase();
            primaryFocusEl?.focus();
          },
        });
        const retryBtn = h("button", {
          type: "button",
          class: "gh-draft-btn gh-draft-btn-primary",
          text: t("Try again"),
          onclick: () => submitForApproval(),
        });
        bodyHost.append(
          h(
            "section",
            { class: "gh-draft-panel gh-draft-panel-center" },
            alertBanner.el,
            h(
              "div",
              { class: "gh-draft-footer" },
              h("div", { class: "gh-draft-meta" }),
              h(
                "div",
                { class: "gh-draft-actions" },
                doneBtn,
                backBtn,
                retryBtn,
              ),
            ),
          ),
        );
        primaryFocusEl = retryBtn;
      },
      { fallback: () => titleEl },
    );
    if (
      focusWasInWrap &&
      (phase === "receipt" || phase === "error") &&
      primaryFocusEl
    ) {
      primaryFocusEl.focus();
    }
  }

  // Listen on `document` (bubble) so overlay listeners on elements run first,
  // while this handler still runs before `window` (`Island.wireKeyboard`) even
  // though `githubDraft` is lazily loaded after `Island` initializes.
  document.addEventListener("keydown", (e) => {
    if (
      e.defaultPrevented ||
      e.key !== "Escape" ||
      State.view !== "githubDraft" ||
      State.mode !== "expanded" ||
      isBlockedByOpenOverlay(el)
    ) {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (phase !== "pending") cancelAndClose();
  });

  updateSelect();
  renderPhase();

  return {
    el,
    sync() {
      if (phase === "compose") renderBase();
    },
    focus() {
      primaryFocusEl?.focus();
    },
    setActive(active) {
      if (active) {
        actions.holdOpen(true);
        if (phase === "compose" && !reposLoaded && !loadingRepos && inTauri) {
          void loadPage();
        }
        renderPhase();
        return;
      }
      if (
        phase !== "pending" &&
        State.view !== "approval" &&
        State.view !== "githubDraft"
      ) {
        actions.holdOpen(false);
      }
    },
  };
}
