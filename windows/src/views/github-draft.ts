import { invoke } from "@tauri-apps/api/core";
import { Bridge, IS_TAURI } from "../core/bridge";
import { h } from "./dom";

interface Repo { name: string; base: string; private: boolean }
interface Page { repos: Repo[]; hasNext: boolean }
interface Receipt { url: string; same_head: boolean }

let working = false;

function popup(title: string, ...children: HTMLElement[]) {
  const dialog = h("dialog", {
    style: "width:min(420px,92vw);max-height:85vh;overflow:auto;color:#f5f5f6;background:#161719;border:1px solid #555;border-radius:12px;padding:14px",
    "aria-label": title,
  });
  dialog.append(h("h3", { text: title, style: "margin:0 0 10px" }), ...children);
  dialog.addEventListener("close", () => {
    dialog.remove();
    void Bridge.focusWindow(false);
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  void Bridge.focusWindow(true);
  return dialog;
}

export function githubDraftButton() {
  return h("button", { class: "link-btn gh-new-draft", text: "Nova PR em rascunho", onclick: () => { void openDraftForm(); } });
}

async function openDraftForm() {
  if (!IS_TAURI || working) return;
  working = true;
  const style = "display:block;width:100%;max-width:100%;box-sizing:border-box;margin:4px 0 8px";
  const select = h("select", { style, "aria-label": "Repositório", required: true });
  const filter = h("input", { style, placeholder: "Filtrar repositórios", "aria-label": "Filtrar repositórios" });
  const head = h("input", { style, maxlength: 150, required: true, placeholder: "minha-branch" });
  const title = h("input", { style, maxlength: 150, required: true });
  const body = h("textarea", { style, maxlength: 5000, rows: 4 });
  const status = h("p", { role: "status", text: "Carregando seus repositórios…" });
  const base = h("span", { text: "Destino: —" });
  const more = h("button", { type: "button", text: "Carregar mais repositórios", hidden: true });
  const submit = h("button", { type: "submit", text: "Revisar e pedir aprovação", disabled: true });
  const cancel = h("button", { type: "button", text: "Cancelar" });
  const form = h("form", {},
    h("p", { text: "Escolha o projeto e informe uma branch que já está no GitHub. O Lúmen não faz push nem merge." }),
    filter, select, more, h("p", {}, base),
    h("label", {}, "Branch de origem", head),
    h("label", {}, "Título da PR", title),
    h("label", {}, "Descrição para publicar", body),
    status, submit, cancel,
  );
  const dialog = popup("Nova PR em rascunho", form);
  let publication = false;
  dialog.addEventListener("close", () => { if (!publication) working = false; });
  cancel.onclick = () => dialog.close();
  let page = 1;
  let repos: Repo[] = [];
  const selected = () => repos.find((repo) => repo.name === select.value);
  const renderBase = () => {
    base.textContent = selected() ? `Destino: ${selected()!.base}` : "Destino: —";
    submit.disabled = !selected();
  };
  const updateSelect = () => {
    const previous = select.value;
    const options = repos.filter((r) => r.name.toLocaleLowerCase().includes(filter.value.trim().toLocaleLowerCase()));
    select.replaceChildren(h("option", { value: "", text: "Selecione um projeto" }),
      ...options.map((r) => h("option", { value: r.name, text: r.name + (r.private ? " (privado)" : "") })));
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
      repos = [...new Map([...repos, ...next.repos].map((r) => [r.name, r])).values()];
      status.textContent = repos.length ? "" : "Nenhum repositório disponível para este token.";
      more.hidden = !next.hasNext;
      page++;
      updateSelect();
    } catch (error) {
      if (dialog.open) status.textContent = typeof error === "string" ? error : "Não foi possível listar os projetos.";
    } finally {
      more.disabled = false;
    }
  };
  more.onclick = () => { void loadPage(); };
  form.onsubmit = (event) => {
    event.preventDefault();
    const repo = selected();
    if (!repo || !head.value.trim() || !title.value.trim()) return;
    const input = { repo: repo.name, base: repo.base, head: head.value.trim(), title: title.value.trim(), body: body.value };
    const back = h("button", { type: "button", text: "Voltar" });
    const confirm = h("button", { type: "button", text: "Pedir aprovação na ilha" });
    const review = h("section", {},
      h("p", { text: `${input.repo}: ${input.head} → ${input.base}${repo.private ? " (privado)" : " (público)"}` }),
      h("strong", { text: input.title }),
      h("pre", { style: "white-space:pre-wrap;overflow-wrap:anywhere", text: input.body || "(sem descrição)" }),
      h("p", { text: "A PR só será criada em rascunho depois de você permitir na ilha." }), confirm, back,
    );
    dialog.replaceChildren(h("h3", { text: "Revise a publicação" }), review);
    back.onclick = () => dialog.replaceChildren(h("h3", { text: "Nova PR em rascunho" }), form);
    confirm.onclick = () => {
      publication = true;
      dialog.close();
      void (async () => {
        try {
          const result = await invoke<Receipt>("github_create_draft", { input });
          const open = h("button", { text: "Abrir no GitHub", onclick: () => { void Bridge.openUrl(result.url); } });
          const done = h("button", { text: "Fechar" });
          const out = popup("PR em rascunho criada",
            h("p", { text: result.same_head ? result.url : "A branch mudou durante o envio. Abra a PR e confira o commit antes de seguir." }),
            open, done);
          done.onclick = () => out.close();
        } catch (error) {
          const done = h("button", { text: "Fechar" });
          const out = popup("Abertura de PR", h("p", {
            text: typeof error === "string" ? error : "Não foi possível confirmar a PR. Confira no GitHub antes de tentar de novo.",
          }), done);
          done.onclick = () => out.close();
        } finally {
          working = false;
        }
      })();
    };
  };
  await loadPage();
}
