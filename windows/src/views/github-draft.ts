import { invoke } from "@tauri-apps/api/core";
import { Bridge, IS_TAURI } from "../core/bridge";
import { liveBannerSlot } from "../core/live-region";
import { h } from "./dom";
import { t } from "../i18n/i18n";

interface Repo {
  name: string;
  base: string;
  private: boolean;
}
interface Page {
  repos: Repo[];
  hasNext: boolean;
}
interface Receipt {
  url: string;
  same_head: boolean;
}

let working = false;

function popup(title: string, ...children: HTMLElement[]) {
  const dialog = h("dialog", {
    style:
      "width:min(420px,92vw);max-height:85vh;overflow:auto;color:#f5f5f6;background:#161719;border:1px solid #555;border-radius:12px;padding:14px",
    "aria-label": title,
  });
  dialog.append(
    h("h3", { text: title, style: "margin:0 0 10px" }),
    ...children,
  );
  dialog.addEventListener(
    "close",
    () => {
      dialog.remove();
      void Bridge.focusWindow(false);
    },
    { once: true },
  );
  document.body.append(dialog);
  dialog.showModal();
  void Bridge.focusWindow(true);
  return dialog;
}

export function githubDraftButton() {
  return h("button", {
    class: "link-btn gh-new-draft",
    text: t("New draft PR"),
    onclick: () => {
      void openDraftForm();
    },
  });
}

async function openDraftForm() {
  if (!IS_TAURI || working) return;
  working = true;
  const style =
    "display:block;width:100%;max-width:100%;box-sizing:border-box;margin:4px 0 8px";
  const select = h("select", {
    style,
    "aria-label": t("Repository"),
    required: true,
  });
  const filter = h("input", {
    style,
    placeholder: t("Filter repositories"),
    "aria-label": t("Filter repositories"),
  });
  const head = h("input", {
    style,
    maxlength: 150,
    required: true,
    placeholder: t("my-branch"),
  });
  const title = h("input", { style, maxlength: 150, required: true });
  const body = h("textarea", { style, maxlength: 5000, rows: 4 });
  const status = liveBannerSlot({
    tag: "p",
    politeness: "polite",
  });
  status.show(t("Loading your repositories…"));
  const base = h("span", { text: t("Destination: {branch}", { branch: "—" }) });
  const more = h("button", {
    type: "button",
    text: t("Load more repositories"),
    hidden: true,
  });
  const submit = h("button", {
    type: "submit",
    text: t("Review and ask for approval"),
    disabled: true,
  });
  const cancel = h("button", { type: "button", text: t("Cancel") });
  const form = h(
    "form",
    {},
    h("p", {
      text: t(
        "Choose the project and a branch already on GitHub. Lumen does not push or merge.",
      ),
    }),
    filter,
    select,
    more,
    h("p", {}, base),
    h("label", {}, t("Source branch"), head),
    h("label", {}, t("PR title"), title),
    h("label", {}, t("Description to publish"), body),
    status.el,
    submit,
    cancel,
  );
  const dialog = popup(t("New draft PR"), form);
  let publication = false;
  dialog.addEventListener("close", () => {
    if (!publication) working = false;
  });
  cancel.onclick = () => dialog.close();
  let page = 1;
  let repos: Repo[] = [];
  const selected = () => repos.find((repo) => repo.name === select.value);
  const renderBase = () => {
    base.textContent = t("Destination: {branch}", {
      branch: selected()?.base ?? "—",
    });
    submit.disabled = !selected();
  };
  const updateSelect = () => {
    const previous = select.value;
    const options = repos.filter((r) =>
      r.name
        .toLocaleLowerCase()
        .includes(filter.value.trim().toLocaleLowerCase()),
    );
    select.replaceChildren(
      h("option", { value: "", text: t("Select a project") }),
      ...options.map((r) =>
        h("option", {
          value: r.name,
          text: r.name + (r.private ? ` ${t("(private)")}` : ""),
        }),
      ),
    );
    select.value = options.some((r) => r.name === previous) ? previous : "";
    renderBase();
  };
  filter.oninput = updateSelect;
  select.onchange = renderBase;
  const loadPage = async () => {
    more.disabled = true;
    try {
      const next = await invoke<Page>("github_draft_repositories", { page });
      if (!dialog.open) return;
      repos = [
        ...new Map([...repos, ...next.repos].map((r) => [r.name, r])).values(),
      ];
      if (repos.length) {
        status.clear();
      } else {
        status.show(t("No repository is available for this token."));
      }
      more.hidden = !next.hasNext;
      page++;
      updateSelect();
    } catch (error) {
      if (dialog.open)
        status.show(
          typeof error === "string" ? error : t("Could not list the projects."),
          { politeness: "assertive", force: true },
        );
    } finally {
      more.disabled = false;
    }
  };
  more.onclick = () => {
    void loadPage();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const repo = selected();
    if (!repo || !head.value.trim() || !title.value.trim()) return;
    const input = {
      repo: repo.name,
      base: repo.base,
      head: head.value.trim(),
      title: title.value.trim(),
      body: body.value,
    };
    const back = h("button", { type: "button", text: t("Back") });
    const confirm = h("button", {
      type: "button",
      text: t("Ask for approval on the island"),
    });
    const review = h(
      "section",
      {},
      h("p", {
        text: `${input.repo}: ${input.head} → ${input.base}${repo.private ? ` ${t("(private)")}` : ` ${t("(public)")}`}`,
      }),
      h("strong", { text: input.title }),
      h("pre", {
        style: "white-space:pre-wrap;overflow-wrap:anywhere",
        text: input.body || t("(no description)"),
      }),
      h("p", {
        text: t(
          "The PR is only created as a draft after you allow it on the island.",
        ),
      }),
      confirm,
      back,
    );
    dialog.replaceChildren(
      h("h3", { text: t("Review the publication") }),
      review,
    );
    back.onclick = () =>
      dialog.replaceChildren(h("h3", { text: t("New draft PR") }), form);
    confirm.onclick = () => {
      publication = true;
      dialog.close();
      void (async () => {
        try {
          const result = await invoke<Receipt>("github_create_draft", {
            input,
          });
          const open = h("button", {
            text: t("Open on GitHub"),
            onclick: () => {
              void Bridge.openUrl(result.url);
            },
          });
          const done = h("button", { text: t("Close") });
          const out = popup(
            t("Draft PR created"),
            h("p", {
              text: result.same_head
                ? result.url
                : t(
                    "The branch changed while sending. Open the PR and check the commit before going on.",
                  ),
            }),
            open,
            done,
          );
          done.onclick = () => out.close();
        } catch (error) {
          const done = h("button", { text: t("Close") });
          const out = popup(
            t("Opening a PR"),
            h("p", {
              text:
                typeof error === "string"
                  ? error
                  : t(
                      "Could not confirm the PR. Check GitHub before trying again.",
                    ),
            }),
            done,
          );
          done.onclick = () => out.close();
        } finally {
          working = false;
        }
      })();
    };
  };
  await loadPage();
}
