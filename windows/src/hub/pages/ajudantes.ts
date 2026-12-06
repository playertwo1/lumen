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

export async function ajudantesPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "ajudantes",
      "Ajudantes de repositório",
      "Revisor de PR, triagem de issue e conserta CI, ligados repositório por repositório. Tudo vem desligado. O resultado vira rascunho para você publicar; só nos repositórios com o Autônomo ligado o Lumen publica comentários sozinho, no máximo 10 por dia.",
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
        h("div", { class: "av-actions" }, toggle(c[a.id], (on) => save(comAjudante(c, a.id, on))), h("span", { text: a.nome })),
        h("div", { class: "hub-note", text: a.nota }),
      );
    }
    if (algumLigado(c)) {
      card.append(
        h("div", { class: "av-actions" }, toggle(c.autonomo, (on) => save(comAutonomo(c, on))), h("span", { text: "Autônomo" })),
        h("div", { class: "hub-note", text: "Publica sozinho comentários em PR e issue deste repositório, com uma linha dizendo que foi o assistente, e avisa no chat próprio. PR em rascunho sempre espera o seu clique. Desligado, tudo espera o seu clique." }),
      );
    } else {
      card.append(h("div", { class: "hub-note", text: "Ligue um ajudante para poder ligar o Autônomo." }));
    }
    card.append(
      h("div", { class: "av-actions" }, button("Remover repositório", () => {
        pending = pending.filter((r) => r.toLowerCase() !== c.repo.toLowerCase());
        void AjudantesBridge.remover(c.repo).then(show);
      }, "danger", true)),
    );
    return card;
  }

  function draw() {
    clear(listBox);
    listBox.append(
      h("div", { class: "av-title", text: "Repositórios" }),
      h("div", { class: "hub-note", text: "Um repositório que não está aqui não tem ajudante nenhum. O Lumen trabalha numa cópia própria, sem rede além do provedor do modelo, e não dispara nada ao abrir." }),
      h("div", { class: "hub-note", text: "Nunca, nem no Autônomo: merge, push na main, aprovar PR, fechar issue, apagar branch ou enviar e-mail." }),
    );
    const all = cards();
    if (all.length === 0) listBox.append(h("div", { class: "hub-note", text: "Nenhum repositório ainda." }));
    for (const c of all) listBox.append(repoCard(c));
    drawAdd();
  }

  function drawAdd() {
    clear(addBox);
    const input = h("input", { type: "text", class: "hub-input", placeholder: "dono/repositório", "aria-label": "Repositório (dono/nome)", value: typed }) as HTMLInputElement;
    input.addEventListener("input", () => {
      typed = input.value;
    });
    addBox.append(
      h("div", { class: "av-title", text: "Adicionar um repositório" }),
      input,
      h("div", { class: "av-actions" }, button("Adicionar", add, "primary", true)),
    );
  }

  function add() {
    const problem = repoError(typed);
    if (problem) {
      message.textContent = problem;
      return;
    }
    if (cards().length >= MAX_REPOS) {
      message.textContent = "O limite de repositórios foi atingido.";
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
