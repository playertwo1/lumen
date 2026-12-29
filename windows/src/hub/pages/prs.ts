// O quadro "Pull requests" no topo da página Ajudantes de repositório: todas as PRs abertas, separadas
// por situação, com o link de cada uma e o botão que abre um agente nela. Lê ao abrir a página e no
// "Atualizar"; sem timer. Título e autor vêm do GitHub e entram só como texto.

import { AjudantesBridge, nomeDaPasta } from "../../core/ajudantes";
import { Bridge } from "../../core/bridge";
import { safeGitHubUrl, shortRepo } from "../../core/github";
import { liveBannerSlot } from "../../core/live-region";
import { userErrorText } from "../../core/user-error";
import {
  AGENTES_PR,
  MAX_EXTRA,
  PrsBridge,
  SITUACOES,
  TAREFAS,
  contarPrs,
  filtrarPrs,
  reposDasPrs,
  situacao,
  tarefaSugerida,
  type AgentePr,
  type FiltroPr,
  type PrAberta,
  type PrsAbertas,
  type TarefaPr,
} from "../../core/prs";
import { timeAgo } from "../../core/time-ago";
import { redrawPreservingFocus } from "../../views/a11y";
import { h, setExpanded } from "../../views/dom";
import {
  button,
  contextualButton,
  createInlineEditorScope,
  errorState,
  loadingState,
  sectionNoticeSlot,
  select,
} from "../ui";

const POR_VEZ = 15;
const VALE_MS = 60_000;

/** A última leitura fica na memória: voltar à página mostra na hora e atualiza por baixo. */
let guardada: { em: number; dados: PrsAbertas } | null = null;

export function prsSection(): { el: HTMLElement; leave(): void } {
  const el = h("section", {
    class: "pr-board",
    "aria-label": "Pull requests abertas",
  });
  const aviso = liveBannerSlot({ class: "hub-note", politeness: "polite" });
  const erro = sectionNoticeSlot();
  const erroForm = sectionNoticeSlot({ idPrefix: "pr-ask-err" });
  const corpo = h("div", { class: "pr-body" });
  const askScope = createInlineEditorScope();
  let extraInput: HTMLInputElement | null = null;
  const atualizar = button("Atualizar", () => void carregar(), "", true);
  el.append(
    h(
      "div",
      { class: "pr-head" },
      h("h2", { class: "av-title", text: "Pull requests abertas" }),
      atualizar,
    ),
    aviso.el,
    erro.el,
    corpo,
  );

  let saiu = false;
  let lendo = false;
  let semConta = false;
  let falha = "";
  let filtro: FiltroPr = "todas";
  let repo = "";
  let mostrar = POR_VEZ;
  /** A PR com o pedido aberto, e o que já foi preenchido nele. */
  let aberta: {
    pr: PrAberta;
    tarefa: TarefaPr;
    agente: AgentePr;
    extra: string;
    /** `undefined` enquanto procura. */
    pasta: string | null | undefined;
    escolhendo: boolean;
    abrindo: boolean;
  } | null = null;

  async function carregar() {
    if (lendo) return;
    lendo = true;
    erro.clear();
    erroForm.clear();
    desenhar();
    const r = await PrsBridge.abertas();
    lendo = false;
    if (saiu) return;
    falha = r.ok
      ? ""
      : userErrorText(
          r.error,
          "não foi possível ler as PRs agora. Tente de novo.",
          {
            context: "hub.prs.carregar",
          },
        );
    if (r.ok) {
      semConta = r.value === null;
      guardada =
        r.value && Array.isArray(r.value.prs)
          ? { em: Date.now(), dados: r.value }
          : null;
    }
    desenhar();
  }

  async function abrirPedido(pr: PrAberta) {
    if (aberta?.pr.id === pr.id) {
      aberta = null;
      erroForm.clear();
      askScope.close(true);
      desenhar();
      return;
    }
    const pedido = {
      pr,
      tarefa: tarefaSugerida(pr),
      agente: "auto" as AgentePr,
      extra: "",
      pasta: undefined as string | null | undefined,
      escolhendo: false,
      abrindo: false,
    };
    aberta = pedido;
    erro.clear();
    erroForm.clear();
    desenhar();
    const r = await PrsBridge.pasta(pr.repo);
    if (saiu || aberta !== pedido) return;
    pedido.pasta = r.ok ? r.value : null;
    if (!r.ok) erroForm.show(r.error, { force: true });
    desenhar();
  }

  async function escolherPasta() {
    const pedido = aberta;
    if (!pedido || pedido.pasta === undefined || pedido.escolhendo) return;
    pedido.escolhendo = true;
    desenhar();
    try {
      const r = await AjudantesBridge.escolherPasta();
      if (saiu || aberta !== pedido) return;
      if (r.ok && !r.value) return;
      const salva = r.ok
        ? await AjudantesBridge.associar(pedido.pr.repo, r.value)
        : r;
      if (saiu || aberta !== pedido) return;
      if (!salva.ok) {
        erroForm.show(salva.error, { force: true });
        return;
      }
      erroForm.clear();
      if (r.ok) pedido.pasta = r.value;
    } finally {
      pedido.escolhendo = false;
      if (!saiu) desenhar();
    }
  }

  async function abrirAgente() {
    const pedido = aberta;
    if (!pedido || pedido.abrindo) return;
    if (!pedido.pasta) {
      erroForm.show(
        pedido.pasta === undefined
          ? "Procurando a cópia deste repositório no computador…"
          : "Escolha a pasta deste repositório antes de abrir o agente.",
        { force: true },
      );
      return;
    }
    if (pedido.tarefa === "livre" && !pedido.extra.trim()) {
      erroForm.show("Escreva o que o agente deve fazer.", {
        force: true,
        controls: extraInput ? [extraInput] : undefined,
        focusFirst: true,
        clearOnInput: true,
      });
      return;
    }
    pedido.abrindo = true;
    erro.clear();
    erroForm.clear();
    desenhar();
    const { pr, tarefa, extra, agente } = pedido;
    const r = await PrsBridge.agente(pr, { tarefa, extra, agente });
    if (saiu) return;
    pedido.abrindo = false;
    if (r.ok) {
      if (aberta === pedido) {
        aberta = null;
        erroForm.clear();
        askScope.close(true);
      }
      aviso.show(
        `${r.value} aberto na PR #${pr.number} de ${shortRepo(pr.repo)}. Acompanhe na ilha ou no terminal.`,
        { force: true },
      );
    } else if (aberta === pedido) {
      erroForm.show(r.error, { force: true });
    } else {
      erro.show(r.error, { force: true });
    }
    desenhar();
  }

  function formulario(pedido: NonNullable<typeof aberta>): HTMLElement {
    const { pr } = pedido;
    const obrigatorio = pedido.tarefa === "livre";
    const pastaStatusId = `pr-ask-${pr.id}-folder`;
    const extra = h("input", {
      type: "text",
      class: "hub-input",
      maxlength: String(MAX_EXTRA),
      value: pedido.extra,
      placeholder: obrigatorio
        ? "O que o agente deve fazer?"
        : "Algo a mais? (opcional)",
      "aria-label": `Instrução para o agente na PR #${pr.number}`,
      "data-focus-key": `pr-${pr.id}-extra`,
      ...(obrigatorio ? { required: true, "aria-required": "true" } : {}),
    }) as HTMLInputElement;
    extraInput = extra;
    extra.addEventListener("input", () => {
      pedido.extra = extra.value;
    });
    extra.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void abrirAgente();
    });
    const tarefas = h("div", {
      class: "pr-filters",
      role: "group",
      "aria-label": "Tarefa",
    });
    for (const [id, nome] of TAREFAS) {
      const b = h("button", {
        type: "button",
        class: "pr-filter control-bordered",
        "aria-pressed": String(pedido.tarefa === id),
        "data-focus-key": `pr-${pr.id}-tarefa-${id}`,
        text: nome,
        onclick: () => {
          pedido.tarefa = id;
          erroForm.clear();
          desenhar();
        },
      });
      tarefas.append(b);
    }
    const agente = select(
      AGENTES_PR,
      pedido.agente,
      (v) => {
        pedido.agente = v;
      },
      "Agente",
    );
    agente.setAttribute("data-focus-key", `pr-${pr.id}-agente`);
    const trocar = contextualButton(
      pedido.pasta ? "Trocar pasta" : "Escolher pasta",
      `PR #${pr.number}`,
      () => void escolherPasta(),
      "",
      true,
    );
    trocar.setAttribute("data-focus-key", `pr-${pr.id}-pasta`);
    if (pedido.pasta === undefined || pedido.escolhendo) {
      trocar.disabled = true;
      trocar.setAttribute("aria-disabled", "true");
      trocar.setAttribute("aria-busy", "true");
    }
    const abrir = contextualButton(
      pedido.abrindo ? "Abrindo…" : "Abrir agente",
      `PR #${pr.number}`,
      () => void abrirAgente(),
      "primary",
      true,
    );
    abrir.setAttribute("data-focus-key", `pr-${pr.id}-abrir`);
    abrir.disabled = !pedido.pasta;
    if (!pedido.pasta) {
      abrir.setAttribute("aria-describedby", pastaStatusId);
    }
    if (pedido.abrindo) {
      abrir.setAttribute("aria-disabled", "true");
      abrir.setAttribute("aria-busy", "true");
    }
    const askEl = h(
      "div",
      {
        class: "pr-ask",
        id: `pr-ask-${pr.id}`,
        role: "group",
        "aria-label": `Pedido ao agente para a PR #${pr.number}`,
      },
      tarefas,
      h("div", { class: "pr-ask-row" }, extra, agente, abrir),
      erroForm.el,
      h(
        "div",
        { class: "pr-ask-row pr-ask-folder" },
        h("span", {
          id: pastaStatusId,
          title: pedido.pasta ?? "",
          text:
            pedido.pasta === undefined
              ? "Procurando a cópia deste repositório no computador…"
              : pedido.pasta
                ? `Vai trabalhar a partir da pasta ${nomeDaPasta(pedido.pasta)}`
                : "Não achei uma cópia deste repositório no computador.",
        }),
        trocar,
      ),
      h("p", {
        class: "hub-note",
        text:
          pedido.tarefa === "revisar"
            ? "O agente só lê e te conta. Não altera a PR."
            : "O agente pode enviar mudanças para a branch desta PR. Ele é instruído a nunca fazer merge.",
      }),
    );
    if (askScope.active) {
      askScope.rebind(askEl);
    } else {
      askScope.open({
        container: askEl,
        triggerFocusKey: `pr-${pr.id}-pedir`,
        focusRoot: corpo,
        autoFocus: false,
        onEscape: () => {
          aberta = null;
          erroForm.clear();
          askScope.close(true);
          desenhar();
        },
      });
    }
    return askEl;
  }

  function linha(pr: PrAberta): HTMLElement {
    const s = situacao(pr);
    const selo = SITUACOES.find((x) => x.id === s)?.selo ?? "";
    const link = safeGitHubUrl(pr.url);
    const pedindo = aberta?.pr.id === pr.id;
    const titulo = h("a", {
      class: "pr-title",
      href: link ?? undefined,
      title: pr.title,
      "data-focus-key": `pr-${pr.id}-link`,
      text: pr.title,
      onclick: (e: Event) => {
        e.preventDefault();
        if (link) void Bridge.openUrl(link);
      },
    });
    const detalhes = [
      `${shortRepo(pr.repo)} #${pr.number}`,
      pr.autor,
      timeAgo(Date.parse(pr.atualizadaEm)),
      pr.isDraft ? "rascunho" : "",
      pr.review === "approved" ? "aprovada" : "",
      pr.review === "changesRequested" ? "pediram mudanças" : "",
    ].filter(Boolean);
    const github = contextualButton(
      "Abrir no GitHub",
      `PR #${pr.number}`,
      () => link && void Bridge.openUrl(link),
      "",
      true,
    );
    github.setAttribute("data-focus-key", `pr-${pr.id}-github`);
    github.disabled = !link;
    const pedir = contextualButton(
      pedindo ? "Fechar" : "Pedir a um agente",
      `PR #${pr.number}`,
      () => void abrirPedido(pr),
      "",
      true,
    );
    pedir.setAttribute("data-focus-key", `pr-${pr.id}-pedir`);
    const askForm = pedindo && aberta ? formulario(aberta) : null;
    setExpanded(pedir, pedindo, { controls: askForm });
    return h(
      "li",
      { class: "pr-row", "data-situacao": s },
      h(
        "div",
        { class: "pr-line" },
        h("span", { class: "pr-chip", text: selo }),
        h(
          "div",
          { class: "pr-text" },
          titulo,
          h("span", { class: "pr-sub", text: detalhes.join(" · ") }),
        ),
        h("div", { class: "pr-actions" }, github, pedir),
      ),
      askForm,
    );
  }

  function filtros(prs: PrAberta[]): HTMLElement {
    const n = contarPrs(prs, repo);
    const grupo = h("div", {
      class: "pr-filters",
      role: "group",
      "aria-label": "Situação",
    });
    const opcoes: [FiltroPr, string][] = [
      ["todas", "Todas"],
      ...SITUACOES.map((s): [FiltroPr, string] => [s.id, s.nome]),
    ];
    for (const [id, nome] of opcoes) {
      if (id !== "todas" && id !== filtro && n[id] === 0) continue;
      grupo.append(
        h(
          "button",
          {
            type: "button",
            class: "pr-filter",
            "data-situacao": id,
            "aria-pressed": String(filtro === id),
            "data-focus-key": `pr-filtro-${id}`,
            onclick: () => {
              filtro = id;
              mostrar = POR_VEZ;
              desenhar();
            },
          },
          h("span", { text: nome }),
          h("b", { text: String(n[id]) }),
        ),
      );
    }
    const repos = reposDasPrs(prs);
    const escolha = select(
      [
        ["", `Todos os repositórios (${repos.length})`],
        ...repos.map(([r, q]): [string, string] => [
          r,
          `${shortRepo(r)} (${q})`,
        ]),
      ],
      repo,
      (v) => {
        repo = v;
        mostrar = POR_VEZ;
        desenhar();
      },
      "Repositório",
    );
    escolha.setAttribute("data-focus-key", "pr-filtro-repo");
    return h("div", { class: "pr-toolbar" }, grupo, escolha);
  }

  function desenhar() {
    if (saiu) return;
    if (lendo) {
      atualizar.setAttribute("aria-disabled", "true");
      atualizar.setAttribute("aria-busy", "true");
    } else {
      atualizar.removeAttribute("aria-disabled");
      atualizar.removeAttribute("aria-busy");
    }
    atualizar.textContent = lendo ? "Lendo…" : "Atualizar";
    extraInput = null;
    redrawPreservingFocus(corpo, () => {
      const dados = guardada?.dados;
      if (semConta) {
        corpo.append(
          h("p", {
            class: "hub-note",
            text: "Conecte o GitHub no cartão abaixo para ver suas PRs aqui.",
          }),
        );
        return;
      }
      if (!dados) {
        corpo.append(
          falha
            ? errorState(
                "Não foi possível ler suas PRs",
                falha,
                () => void carregar(),
              )
            : loadingState("Lendo suas PRs do GitHub…"),
        );
        return;
      }
      // Com uma leitura antiga na tela, a falha avisa sem apagar a lista.
      const nota = falha
        ? `Não deu para atualizar: ${falha}`
        : dados.aviso
          ? `O GitHub respondeu só uma parte: ${dados.aviso}`
          : dados.total > dados.prs.length
            ? `Mostrando as ${dados.prs.length} mais recentes de ${dados.total}.`
            : "";
      if (nota) corpo.append(h("p", { class: "hub-note", text: nota }));
      if (!dados.prs.length) {
        corpo.append(h("p", { class: "hub-note", text: "Nenhuma PR aberta." }));
        return;
      }
      corpo.append(filtros(dados.prs));
      const lista = filtrarPrs(dados.prs, filtro, repo);
      if (!lista.length) {
        corpo.append(
          h("p", { class: "hub-note", text: "Nenhuma PR nesta situação." }),
        );
        return;
      }
      const ul = h("ul", { class: "pr-list" });
      for (const pr of lista.slice(0, mostrar)) ul.append(linha(pr));
      corpo.append(ul);
      if (lista.length > mostrar) {
        const mais = button(
          `Mostrar mais (${lista.length - mostrar})`,
          () => {
            mostrar += POR_VEZ;
            desenhar();
          },
          "",
          true,
        );
        mais.setAttribute("data-focus-key", "pr-mais");
        corpo.append(mais);
      }
    });
  }

  if (guardada && Date.now() - guardada.em < VALE_MS) desenhar();
  else void carregar();
  return {
    el,
    leave: () => {
      saiu = true;
      erroForm.clear();
      askScope.close(false);
    },
  };
}
