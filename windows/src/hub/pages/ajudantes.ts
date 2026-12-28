// Página "Ajudantes de repositório" do Hub (J12.1): liga cada ajudante por repositório e o Autônomo.
// Tudo vem desligado e só o dono liga. A página só lê e grava a configuração; nenhum ajudante roda
// daqui. Não há timer: lê quando abre e redesenha com a resposta de cada clique. O nome do
// repositório entra na tela como texto (textContent), nunca como HTML.

import { Bridge, onEvent } from "../../core/bridge";
import {
  alertBanner,
  liveBannerSlot,
  resetBannerDedupe,
  statusBanner,
} from "../../core/live-region";
import { formatUserError } from "../../core/user-error";
import { scrollIntoViewRespectingMotion } from "../../core/motion";
import { redrawPreservingFocus } from "../../views/a11y";
import { clear, h, scrollableRegion, setExpanded } from "../../views/dom";
import { tl } from "../../i18n/runtime";
import {
  AJUDANTES,
  AjudantesBridge,
  MAX_REPOS,
  algumLigado,
  comAjudante,
  comAutonomo,
  nomeDaPasta,
  pastaDe,
  precisaDePasta,
  repoError,
  semAjudante,
  type AjudantesResult,
  type AtividadeRepo,
  type PastasView,
  type RepoConfig,
} from "../../core/ajudantes";
import type { HubContext } from "../shell";
import {
  anchor,
  bindFieldError,
  button,
  contextualButton,
  emptyState,
  errorState,
  loadingState,
  sectionHeading,
  sectionNoticeSlot,
  toggle,
} from "../ui";
import { t } from "../../i18n/runtime";
import { githubContaSection } from "../../settings/github-conta";
import { GithubContaBridge } from "../../core/github-conta";
import { prsSection } from "./prs";

export async function ajudantesPage(page: HTMLElement, ctx: HubContext) {
  let running = false;
  const runNowBtn = button("Rodar agora", () => void runNow(), "primary", true);
  page.append(
    ctx.hero(
      "ajudantes",
      t("Repository helpers"),
      t(
        "PR reviewer, issue triage and CI fixer, turned on repository by repository. Everything starts off. The result becomes a draft for you to publish; only in repositories with Autonomous on does Lumen post comments by itself, at most 10 a day.",
      ),
      [runNowBtn],
      true,
    ),
  );
  const status = liveBannerSlot({
    class: "hub-note",
    politeness: "polite",
  });
  const message = sectionNoticeSlot();
  const stateBox = h("div", { class: "hub-state-slot" });
  const listBox = anchor("ajudantes.helpers", h("div", { class: "av-list" }));
  const addBox = h("div", { class: "av-settings" });
  const prs = prsSection();
  page.append(
    prs.el,
    githubContaSection(),
    status.el,
    message.el,
    stateBox,
    listBox,
    addBox,
  );

  function formatRunError(err: unknown): string {
    const formatted = formatUserError(
      err,
      "Não foi possível rodar os ajudantes agora.",
      { context: "hub.ajudantes.runNow" },
    );
    if (formatted.detail === "Turn on a helper first.") {
      return "Ligue um ajudante primeiro.";
    }
    if (formatted.detail === "The helpers are already running.") {
      return "Os ajudantes já estão rodando.";
    }
    return formatted.text;
  }

  async function runNow() {
    if (running || left) return;
    running = true;
    runNowBtn.disabled = true;
    runNowBtn.setAttribute("aria-disabled", "true");
    runNowBtn.setAttribute("aria-busy", "true");
    runNowBtn.textContent = "Rodando…";
    message.clear();
    status.clear();
    try {
      await Bridge.ajudantesRodarAgora();
      if (left) return;
      status.show(
        "Rodada iniciada. Os ajudantes estão verificando o GitHub em segundo plano.",
        { force: true },
      );
    } catch (err) {
      if (left) return;
      message.show(formatRunError(err), { force: true });
    } finally {
      running = false;
      if (!left) {
        runNowBtn.disabled = false;
        runNowBtn.removeAttribute("aria-disabled");
        runNowBtn.removeAttribute("aria-busy");
        runNowBtn.textContent = "Rodar agora";
      }
    }
  }

  let configured: RepoConfig[] = [];
  let loaded = false;
  let loading = false;
  let left = false;
  // Repositórios adicionados agora, ainda sem nenhum ajudante ligado: não existem no arquivo.
  let pending: string[] = [];
  let typed = "";
  // As pastas das sessões e a associação de cada repositório (J12.3, J12.4).
  let folders: PastasView = { sessoes: [], associacoes: [], semPasta: [] };
  let foldersLoaded = false;
  const expanded = new Set<string>();
  const activities = new Map<string, AtividadeRepo>();
  const activityErrors = new Set<string>();
  const activityFetched = new Set<string>();

  function showFolders(result: AjudantesResult<PastasView>) {
    if (!result.ok) {
      message.show(result.error, { force: true });
      return;
    }
    const v = result.value;
    // Uma resposta fora do formato não derruba a página: fica sem pastas.
    folders =
      Array.isArray(v?.sessoes) &&
      Array.isArray(v?.associacoes) &&
      Array.isArray(v?.semPasta)
        ? v
        : { sessoes: [], associacoes: [], semPasta: [] };
    message.clear();
    draw();
  }

  /** Escolha nativa ou caminho digitado; o Rust só grava uma pasta absoluta com .git válido. */
  function folderField(c: RepoConfig): HTMLElement {
    const current = pastaDe(folders, c.repo);
    const field = h("input", {
      type: "text",
      class: "hub-input av-folder-path",
      value: current,
      placeholder: "C:\\caminho\\para\\repo",
      "aria-label": t("Local copy"),
      "data-focus-key": `ajudante-${c.repo}-folder-path`,
    }) as HTMLInputElement;
    field.title = current;
    const persist = () =>
      void AjudantesBridge.associar(c.repo, field.value.trim() || null)
        .then(showFolders)
        .then(() => loadActivity(c.repo));
    field.addEventListener("keydown", (e) => {
      if (e.key === "Enter") persist();
    });
    const choose = contextualButton(
      "Escolher pasta…",
      c.repo,
      async () => {
        const result = await AjudantesBridge.escolherPasta();
        if (!result.ok) {
          message.show(result.error, { force: true });
          return;
        }
        if (result.value) {
          field.value = result.value;
          persist();
        }
      },
      "",
      true,
    );
    const saveFolder = contextualButton(
      "Salvar pasta",
      c.repo,
      persist,
      "",
      true,
    );
    const box = h(
      "div",
      { class: "aj-folder-controls" },
      h("span", { text: t("Local copy") }),
      field,
      choose,
      saveFolder,
    );
    const notes: HTMLElement[] = [
      h("div", {
        class: "hub-note",
        text: t(
          "Choose or enter any local Git repository folder. Lumen works in a separate worktree.",
        ),
      }),
    ];
    const folderErrKey = `ajudantes-sem-pasta:${c.repo.toLowerCase()}`;
    if (
      folders.semPasta.some((r) => r.toLowerCase() === c.repo.toLowerCase())
    ) {
      notes.push(
        bindFieldError(
          field,
          t("Without a folder this repository does not run."),
          { dedupeKey: folderErrKey },
        ),
      );
    } else {
      resetBannerDedupe(folderErrKey, "assertive");
    }
    const wrap = h("div", { class: "av-list" }, box);
    wrap.append(...notes);
    return wrap;
  }

  async function loadActivity(repo: string) {
    const result = await AjudantesBridge.atividade(repo);
    if (left) return;
    activityFetched.add(repo.toLowerCase());
    if (result.ok && result.value && Array.isArray(result.value.recentes)) {
      activities.set(repo.toLowerCase(), result.value);
      activityErrors.delete(repo.toLowerCase());
    } else activityErrors.add(repo.toLowerCase());
    draw();
  }

  function activitySummary(repo: string): string {
    const value = activities.get(repo.toLowerCase());
    if (!value)
      return activityErrors.has(repo.toLowerCase())
        ? "Atividade indisponível"
        : "Nenhuma atividade registrada ainda";
    if (value.rodando)
      return value.pendentes
        ? `Em execução · ${value.pendentes} pendente(s)`
        : "Em execução";
    const latest = value.recentes[0];
    return latest
      ? `${latest.estado} · ${latest.resumo}`
      : "Nenhuma atividade registrada ainda";
  }

  function cards(): RepoConfig[] {
    const known = new Set(configured.map((c) => c.repo.toLowerCase()));
    return [
      ...configured,
      ...pending.filter((r) => !known.has(r.toLowerCase())).map(semAjudante),
    ];
  }

  function show(result: AjudantesResult<RepoConfig[]>) {
    if (left) return;
    message.clear();
    if (!result.ok || !Array.isArray(result.value)) {
      if (!loaded) {
        // focus-guard: allow (initial load error state)
        clear(listBox);
        // focus-guard: allow (initial load error state)
        clear(addBox);
        // focus-guard: allow (non-interactive status slot)
        clear(stateBox);
        stateBox.append(
          errorState(
            t("Could not load repository helpers"),
            t(
              "Could not load your repository helper settings right now. Try again in a moment.",
            ),
            () => void load(),
            t("Retry"),
          ),
        );
      } else {
        message.show(
          !result.ok ? result.error : t("Could not load repository helpers"),
          { force: true },
        );
      }
      return;
    }
    loaded = true;
    // focus-guard: allow (non-interactive status slot)
    clear(stateBox);
    configured = result.value;
    pending = pending.filter(
      (r) => !configured.some((c) => c.repo.toLowerCase() === r.toLowerCase()),
    );
    draw();
    // As pastas só são lidas quando algum repositório precisa delas; abrir a página continua só lendo a configuração.
    if (!foldersLoaded) {
      foldersLoaded = true;
      void AjudantesBridge.pastas().then(showFolders);
    }
  }

  async function load(refreshFolders = false) {
    if (left || loading) return;
    loading = true;
    try {
      if (!loaded) {
        // focus-guard: allow (non-interactive status slot)
        clear(stateBox);
        stateBox.append(loadingState(t("Loading repository helpers…")));
      }
      show(await AjudantesBridge.listar());
      if (!left && refreshFolders && cards().some(precisaDePasta)) {
        foldersLoaded = true;
        showFolders(await AjudantesBridge.pastas());
      }
    } finally {
      loading = false;
    }
  }

  function save(next: RepoConfig) {
    void AjudantesBridge.gravar(next).then(show);
  }

  function repoCard(c: RepoConfig): HTMLElement {
    const card = h("div", {
      class: `av-card aj-repo${expanded.has(c.repo.toLowerCase()) ? " is-expanded" : ""}`,
      "data-state": algumLigado(c) ? "on" : "off",
    });
    const key = c.repo.toLowerCase();
    const isExpanded = expanded.has(key);
    const toggleExpanded = () => {
      if (isExpanded) expanded.delete(key);
      else expanded.add(key);
      draw();
    };
    const header = button("", toggleExpanded, "", true);
    header.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleExpanded();
      }
    });
    header.className = "aj-repo-header";
    header.setAttribute("data-focus-key", `ajudante-${key}-expand`);
    const indicators: string[] = AJUDANTES.filter((a) => c[a.id]).map((a) =>
      a.id === "revisor" ? "PR" : a.id === "triagem" ? "Issue" : "CI",
    );
    if (c.autonomo) indicators.push("Autônomo");
    const path = pastaDe(folders, c.repo);
    header.append(
      h("span", {
        class: `aj-chevron${isExpanded ? " is-expanded" : ""}`,
        "aria-hidden": "true",
      }),
      h("strong", { class: "aj-repo-name", text: c.repo }),
      " ",
      h("span", {
        class: "aj-repo-indicators",
        text: indicators.join(" · ") || "Sem ajudantes",
      }),
      " ",
      h("span", { class: "aj-repo-summary", text: activitySummary(c.repo) }),
      " ",
      h("span", {
        class: "aj-repo-folder",
        title: path,
        text: path ? nomeDaPasta(path) : "Sem pasta",
      }),
    );
    const details = h("div", {
      class: "aj-repo-details",
      id: `aj-details-${encodeURIComponent(key)}`,
      hidden: !isExpanded,
    });
    setExpanded(header, isExpanded, { controls: details });
    card.append(header, details);
    if (!isExpanded) return card;
    details.append(folderField(c));
    const activity = activities.get(key);
    const activityBlock = h(
      "section",
      { class: "aj-activity" },
      h("h3", { text: "Andamento das atividades" }),
    );
    if (!activity || activity.recentes.length === 0) {
      activityBlock.append(
        h("p", {
          class: "hub-note",
          text: activityErrors.has(key)
            ? "Não foi possível ler as atividades."
            : "Nenhuma atividade registrada ainda",
        }),
      );
    } else {
      activityBlock.append(
        h("p", {
          class: "hub-note",
          text: `${activity.rodando ? "Em execução" : "Ocioso"} · ${activity.pendentes} pendente(s)`,
        }),
      );
      for (const item of activity.recentes) {
        const when = new Date(item.emMs).toLocaleString();
        activityBlock.append(
          h(
            "div",
            { class: "aj-activity-row" },
            h("strong", { text: item.ajudante }),
            h("span", { text: item.resumo }),
            h("span", {
              class: `aj-result aj-${item.estado.replace(/[^a-z]/gi, "-")}`,
              text: item.estado,
            }),
            h("time", { text: when }),
          ),
        );
      }
    }
    details.append(activityBlock);
    for (const a of AJUDANTES) {
      const sw = toggle(
        c[a.id],
        (on) => save(comAjudante(c, a.id, on)),
        t(a.nome),
      );
      sw.setAttribute("data-focus-key", `ajudante-${c.repo}-${a.id}`);
      details.append(
        h("div", { class: "av-actions" }, sw, h("span", { text: t(a.nome) })),
        h("div", { class: "hub-note", text: t(a.nota) }),
      );
    }
    const autoSw = toggle(
      c.autonomo,
      (on) => save(comAutonomo(c, on)),
      t("Autonomous"),
    );
    if (!algumLigado(c)) autoSw.setAttribute("disabled", "");
    autoSw.setAttribute("data-focus-key", `ajudante-${c.repo}-autonomo`);
    details.append(
      h(
        "div",
        { class: "av-actions" },
        autoSw,
        h("span", { text: t("Autonomous") }),
      ),
      h("div", {
        class: "hub-note",
        text: algumLigado(c)
          ? t(
              "Posts PR and issue comments in this repository by itself, with a line saying it was the assistant, and warns you in its own chat. A draft PR always waits for your click. When off, everything waits for your click.",
            )
          : t("Turn on a helper to be able to turn on Autonomous."),
      }),
    );
    const removeRepoBtn = contextualButton(
      t("Remove repository"),
      c.repo,
      () => {
        pending = pending.filter(
          (r) => r.toLowerCase() !== c.repo.toLowerCase(),
        );
        void AjudantesBridge.remover(c.repo).then(show);
      },
      "danger",
      true,
    );
    removeRepoBtn.setAttribute("data-focus-key", `ajudante-${c.repo}-remove`);
    details.append(
      h("div", { class: "av-actions aj-remove-row" }, removeRepoBtn),
    );
    return card;
  }

  let addInput: HTMLInputElement | null = null;
  /** Os repositórios da conta do `gh`: `null` enquanto lê; a lista vira botões de um clique. */
  let myRepos: string[] | null = null;
  let myReposError = "";
  const repoChips = scrollableRegion(
    h("div", { class: "aj-repo-chips" }),
    tl("Repositories"),
  );

  const REPO_FILTER_THROTTLE_MS = 400;

  function drawChips(fromFilter = false) {
    redrawPreservingFocus(
      repoChips,
      () => {
        if (myRepos == null) {
          repoChips.append(
            statusBanner({
              class: "hub-note",
              dedupeKey: "ajudantes-repos-status",
              text: "Lendo seus repositórios do GitHub…",
            }),
          );
          return;
        }
        if (myReposError) {
          repoChips.append(
            alertBanner({
              class: "hub-note",
              dedupeKey: "ajudantes-repos-error",
              text: myReposError,
            }),
          );
          return;
        }
        resetBannerDedupe("ajudantes-repos-error", "assertive");
        const known = new Set(cards().map((c) => c.repo.toLowerCase()));
        const filter = typed.trim().toLowerCase();
        const list = myRepos
          .filter((r) => !known.has(r.toLowerCase()))
          .filter((r) => !filter || r.toLowerCase().includes(filter))
          .slice(0, 40);
        if (!list.length) {
          repoChips.append(
            statusBanner({
              class: "hub-note",
              dedupeKey: "ajudantes-repos-status",
              throttleMs: fromFilter ? REPO_FILTER_THROTTLE_MS : 0,
              text: filter
                ? "Nenhum repositório seu com esse nome."
                : "Todos os seus repositórios já estão na lista.",
            }),
          );
          return;
        }
        resetBannerDedupe("ajudantes-repos-status", "polite");
        for (const repo of list) {
          const chip = button(
            repo,
            () => {
              typed = repo;
              add();
            },
            "",
            true,
          );
          chip.setAttribute("data-focus-key", `ajudantes-repo-chip-${repo}`);
          repoChips.append(chip);
        }
      },
      { fallback: () => addInput },
    );
  }

  async function loadMyRepos() {
    const r = await GithubContaBridge.repos();
    if (left) return;
    myRepos = r.ok ? r.value : [];
    myReposError = r.ok
      ? ""
      : `Não deu para listar seus repositórios: ${r.error} Você ainda pode digitar dono/nome no campo acima.`;
    drawChips();
  }

  function draw() {
    redrawPreservingFocus(
      listBox,
      () => {
        listBox.append(
          sectionHeading(t("Repositories"), "av-title"),
          h("div", {
            class: "hub-note",
            text: t(
              "A repository that is not here has no helper at all. Lumen works on its own copy, with no network beyond the model provider, and triggers nothing when this page opens.",
            ),
          }),
          h("div", {
            class: "hub-note",
            text: t(
              "Never, not even in Autonomous: merge, push to main, approve a PR, close an issue, delete a branch or send e-mail.",
            ),
          }),
        );
        const all = cards();
        if (all.length === 0) {
          const emptyCard = emptyState(
            t("No repository yet."),
            "Escolha um dos seus repositórios abaixo com um clique para ligar revisores, triagem de issues ou plano de PR.",
            [
              button(
                "Adicionar repositório",
                () => {
                  scrollIntoViewRespectingMotion(addInput, { block: "center" });
                  addInput?.focus?.();
                },
                "",
                true,
              ),
            ],
          );
          emptyCard.classList.add("hub-state-compact");
          listBox.append(emptyCard);
        }
        for (const c of all) listBox.append(repoCard(c));
      },
      { fallback: () => addInput },
    );
    drawAdd();
    for (const c of cards())
      if (!activityFetched.has(c.repo.toLowerCase())) void loadActivity(c.repo);
  }

  function drawAdd() {
    redrawPreservingFocus(
      addBox,
      () => {
        const input = h("input", {
          type: "text",
          class: "hub-input",
          placeholder: t("owner/repository"),
          "aria-label": t("Repository (owner/name)"),
          value: typed,
          "data-focus-key": "ajudantes-add-input",
        }) as HTMLInputElement;
        addInput = input;
        input.addEventListener("input", () => {
          typed = input.value;
          drawChips(true);
        });
        input.placeholder = "Filtrar seus repositórios ou digitar dono/nome";
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") add();
        });
        drawChips();
        const addBtn = button(t("Add"), add, "primary", true);
        addBtn.setAttribute("data-focus-key", "ajudantes-add-btn");
        addBox.append(
          sectionHeading(t("Add a repository"), "av-title"),
          input,
          repoChips,
          h("div", { class: "av-actions" }, addBtn),
        );
      },
      { fallback: () => addInput },
    );
  }

  function add() {
    const problem = repoError(typed);
    if (problem) {
      message.show(problem, {
        force: true,
        controls: addInput ? [addInput] : undefined,
        focusFirst: true,
        clearOnInput: true,
      });
      return;
    }
    if (cards().length >= MAX_REPOS) {
      message.show(t("The repository limit was reached."), {
        force: true,
        controls: addInput ? [addInput] : undefined,
        focusFirst: true,
        clearOnInput: true,
      });
      return;
    }
    message.clear();
    const repo = typed.trim();
    if (!cards().some((c) => c.repo.toLowerCase() === repo.toLowerCase()))
      pending = [...pending, repo];
    typed = "";
    draw();
  }

  const unlisten = await onEvent("ajudantes-changed", () => {
    void load(true);
    for (const c of cards()) void loadActivity(c.repo);
  });
  ctx.onLeave = () => {
    left = true;
    prs.leave();
    unlisten();
  };
  void loadMyRepos();
  await load();
}
