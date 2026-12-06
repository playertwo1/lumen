// Página "Ajudantes de repositório" do Hub (J12.1): liga cada ajudante por repositório e o Autônomo.
// Tudo vem desligado e só o dono liga. A página só lê e grava a configuração; nenhum ajudante roda
// daqui. Não há timer: lê quando abre e redesenha com a resposta de cada clique. O nome do
// repositório entra na tela como texto (textContent), nunca como HTML.

import { clear, h } from "../../views/dom";
import {
  AJUDANTES,
  AjudantesBridge,
  MAX_REPOS,
  algumLigado,
  comAjudante,
  comAutonomo,
  repoError,
  semAjudante,
  type AjudantesResult,
  type RepoConfig,
} from "../../core/ajudantes";
import type { HubContext } from "../shell";
import { button, toggle } from "../ui";
import { t } from "../../i18n/i18n";

export async function ajudantesPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "ajudantes",
      t("Repository helpers"),
      t("PR reviewer, issue triage and CI fixer, turned on repository by repository. Everything starts off. The result becomes a draft for you to publish; only in repositories with Autonomous on does Lumen post comments by itself, at most 10 a day."),
      [],
      true,
    ),
  );
  const message = h("div", { class: "hub-note ac-error", role: "alert" });
  const listBox = h("div", { class: "av-list" });
  const addBox = h("div", { class: "av-settings" });
  page.append(message, listBox, addBox);

  let configured: RepoConfig[] = [];
  // Repositórios adicionados agora, ainda sem nenhum ajudante ligado: não existem no arquivo.
  let pending: string[] = [];
  let typed = "";

  function cards(): RepoConfig[] {
    const known = new Set(configured.map((c) => c.repo.toLowerCase()));
    return [...configured, ...pending.filter((r) => !known.has(r.toLowerCase())).map(semAjudante)];
  }

  function show(result: AjudantesResult<RepoConfig[]>) {
    message.textContent = "";
    if (!result.ok) {
      message.textContent = result.error;
      return;
    }
    configured = result.value;
    pending = pending.filter((r) => !configured.some((c) => c.repo.toLowerCase() === r.toLowerCase()));
    draw();
  }

  function save(next: RepoConfig) {
    void AjudantesBridge.gravar(next).then(show);
  }

  function repoCard(c: RepoConfig): HTMLElement {
    const card = h("div", { class: "av-card", "data-state": algumLigado(c) ? "on" : "off" });
    card.append(h("div", { class: "av-title", text: c.repo }));
    for (const a of AJUDANTES) {
      card.append(
        h("div", { class: "av-actions" }, toggle(c[a.id], (on) => save(comAjudante(c, a.id, on))), h("span", { text: t(a.nome) })),
        h("div", { class: "hub-note", text: t(a.nota) }),
      );
    }
    if (algumLigado(c)) {
      card.append(
        h("div", { class: "av-actions" }, toggle(c.autonomo, (on) => save(comAutonomo(c, on))), h("span", { text: t("Autonomous") })),
        h("div", { class: "hub-note", text: t("Posts PR and issue comments in this repository by itself, with a line saying it was the assistant, and warns you in its own chat. A draft PR always waits for your click. When off, everything waits for your click.") }),
      );
    } else {
      card.append(h("div", { class: "hub-note", text: t("Turn on a helper to be able to turn on Autonomous.") }));
    }
    card.append(
      h("div", { class: "av-actions" }, button(t("Remove repository"), () => {
        pending = pending.filter((r) => r.toLowerCase() !== c.repo.toLowerCase());
        void AjudantesBridge.remover(c.repo).then(show);
      }, "danger", true)),
    );
    return card;
  }

  function draw() {
    clear(listBox);
    listBox.append(
      h("div", { class: "av-title", text: t("Repositories") }),
      h("div", { class: "hub-note", text: t("A repository that is not here has no helper at all. Lumen works on its own copy, with no network beyond the model provider, and triggers nothing when this page opens.") }),
      h("div", { class: "hub-note", text: t("Never, not even in Autonomous: merge, push to main, approve a PR, close an issue, delete a branch or send e-mail.") }),
    );
    const all = cards();
    if (all.length === 0) listBox.append(h("div", { class: "hub-note", text: t("No repository yet.") }));
    for (const c of all) listBox.append(repoCard(c));
    drawAdd();
  }

  function drawAdd() {
    clear(addBox);
    const input = h("input", { type: "text", class: "hub-input", placeholder: t("owner/repository"), "aria-label": t("Repository (owner/name)"), value: typed }) as HTMLInputElement;
    input.addEventListener("input", () => {
      typed = input.value;
    });
    addBox.append(
      h("div", { class: "av-title", text: t("Add a repository") }),
      input,
      h("div", { class: "av-actions" }, button(t("Add"), add, "primary", true)),
    );
  }

  function add() {
    const problem = repoError(typed);
    if (problem) {
      message.textContent = problem;
      return;
    }
    if (cards().length >= MAX_REPOS) {
      message.textContent = t("The repository limit was reached.");
      return;
    }
    message.textContent = "";
    const repo = typed.trim();
    if (!cards().some((c) => c.repo.toLowerCase() === repo.toLowerCase())) pending = [...pending, repo];
    typed = "";
    draw();
  }

  show(await AjudantesBridge.listar());
}
