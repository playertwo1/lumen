// A aba GitHub do painel grande: a parte pura, sem DOM, para testar no Node. Diz o que cada seção
// lista e o que cada detalhe mostra, a partir do que a ilha já lê do GitHub
// (`State.integrations["integration_github"]`, pelo `readPulse`, `readStats` e `readActivity`) e das
// propostas dos ajudantes (`AjudantesBridge.propostas`). Quem desenha é src/painel/aba-github.ts.
// Nada novo é lido daqui: links passam por `safeGitHubUrl` antes de abrir.

import { language, t } from "../i18n/runtime";
import type { InventarioGithub, RepoGithub } from "./github-conta";
import { matchesSearch } from "./painel";
export interface Proposta {
  id: string;
  repo: string;
  ajudante?: string;
  tipo?: string;
  alvo?: string;
  titulo: string;
  corpo?: string | null;
  diff?: string | null;
  aviso?: string | null;
  terminou?: boolean;
  estado: string;
  criadoMs: number;
  numero: number;
  recibo?: { link?: string | null } | null;
  [key: string]: unknown;
}
export const alvoDaProposta = (p: Proposta): string => String(p.alvo ?? "");
export const situacaoDaProposta = (p: Proposta): string =>
  String(p.estado ?? "");
export const tipoDaProposta = (p: Proposta): string =>
  String(p.tipo ?? p.ajudante ?? "");
import {
  GH_STRINGS,
  actionsUrl,
  ciWord,
  profileUrl,
  readActivity,
  readPulse,
  readStats,
  safeGitHubUrl,
  sectionTitle,
  shortRepo,
  type CIState,
  type GitHubActivity,
  type GitHubPR,
  type GitHubPulse,
  type GitHubRepoCI,
  type GitHubStats,
  type ReviewState,
} from "./github";

/** As seções da lista, na ordem em que aparecem. */
export type GhSectionId = "myPRs" | "toReview" | "mainCI" | "proposals";

/** Um chip pequeno da linha: a palavra do CI, a da revisão ou "Rascunho". */
export interface GhChip {
  text: string;
  tone: "ci" | "review" | "draft";
  ci?: CIState;
}

/** Uma linha da lista. `key` é o que o painel guarda como escolhido ("pr:…", "repo:…", "prop:…"). */
export interface GhItem {
  key: string;
  title: string;
  sub: string;
  chips: GhChip[];
}

export interface GhSection {
  id: GhSectionId;
  title: string;
  items: GhItem[];
}

/** Como a aba está: sem conta do GitHub (leva a Ajustes), com erro, lendo a primeira vez, ou com os dados. */
export type GhConnection =
  | { kind: "connect" }
  | { kind: "error"; text: string }
  | { kind: "loading" }
  | {
      kind: "ready";
      pulse: GitHubPulse;
      stats: GitHubStats | null;
      activity: GitHubActivity | null;
      error: string | null;
    };

/** A palavra da revisão (`null` quando o GitHub não disse). */
export function reviewWord(review: ReviewState): string | null {
  switch (review) {
    case "approved":
      return t("Approved");
    case "changesRequested":
      return t("Changes requested");
    case "pending":
      return t("Review pending");
    default:
      return null;
  }
}

/**
 * O estado da conexão a partir da integração da ilha: os dados do pulso, um erro real, "conectar" quando não
 * há conta (o `gh` escolhido ou um token) ou "carregando". A flag da integração na ilha não entra aqui: a
 * aba lê o pulso sozinha quando a conta existe (o painel pede ao abrir), e só falta configurar sem conta.
 */
export function githubConnection(
  info:
    | {
        configured: boolean;
        error: string | null;
        data: Record<string, unknown>;
      }
    | undefined,
): GhConnection {
  const data = info?.data ?? {};
  const pulse = readPulse(data);
  if (!pulse) {
    if (info?.error) return { kind: "error", text: info.error };
    if (!info?.configured) return { kind: "connect" };
    return { kind: "loading" };
  }
  return {
    kind: "ready",
    pulse,
    stats: readStats(data),
    activity: readActivity(data),
    error: info?.error ?? null,
  };
}

/** "CI: falhando", "CI: desconhecido": o estado do CI escrito, para o detalhe. */
export function ciLine(ci: CIState): string {
  return t("CI: {state}", { state: ciWord(ci) ?? GH_STRINGS.unknown });
}

/** O PR, com a referência "repo#número" e os chips de CI, revisão e rascunho. */
function prItem(pr: GitHubPR): GhItem {
  const chips: GhChip[] = [];
  const ci = ciWord(pr.ci);
  if (ci) chips.push({ text: ci, tone: "ci", ci: pr.ci });
  const review = reviewWord(pr.review);
  if (review) chips.push({ text: review, tone: "review" });
  if (pr.isDraft) chips.push({ text: GH_STRINGS.draft, tone: "draft" });
  return {
    key: `pr:${pr.id}`,
    title: pr.title,
    sub: `${shortRepo(pr.repo)}#${pr.number}`,
    chips,
  };
}

/** Uma linha do CI da branch principal: o repositório, a branch e a palavra do estado. */
function repoItem(repo: GitHubRepoCI): GhItem {
  const ci = ciWord(repo.ci);
  return {
    key: `repo:${repo.repo}`,
    title: shortRepo(repo.repo),
    sub: repo.branch,
    chips: ci ? [{ text: ci, tone: "ci", ci: repo.ci }] : [],
  };
}

/** Uma proposta dos ajudantes: tipo · alvo, e a situação dela (sem o texto, que aparece no detalhe). */
export function proposalItem(p: Proposta): GhItem {
  return {
    key: `prop:${p.id}`,
    title: `${tipoDaProposta(p)} · ${alvoDaProposta(p)}`,
    sub: situacaoDaProposta(p),
    chips: [],
  };
}

/**
 * As seções da lista: Meus PRs, Para revisar, CI da main e, quando há, as propostas dos ajudantes.
 * Uma seção sem itens continua aparecendo (com "Nada aqui"), menos as propostas, que só existem quando há uma.
 */
export function githubSections(
  pulse: GitHubPulse,
  proposals: readonly Proposta[],
): GhSection[] {
  const sections: GhSection[] = [
    {
      id: "myPRs",
      title: sectionTitle("myPRs"),
      items: pulse.myPRs.map(prItem),
    },
    {
      id: "toReview",
      title: sectionTitle("toReview"),
      items: pulse.toReview.map(prItem),
    },
    {
      id: "mainCI",
      title: sectionTitle("mainCI"),
      items: pulse.mainCI.map(repoItem),
    },
  ];
  if (proposals.length > 0)
    sections.push({
      id: "proposals",
      title: t("Helper proposals"),
      items: proposals.map(proposalItem),
    });
  return sections;
}

/**
 * Quantos itens do GitHub exigem ação agora: PRs próprios com CI falhando, PRs em `toReview`,
 * branches da main com CI falhando e propostas dos ajudantes aguardando decisão.
 */
export function githubAttentionCount(
  pulse: GitHubPulse | null,
  proposals: readonly Proposta[],
): number {
  let count = proposals.filter((p) => p.estado === "awaiting").length;
  if (!pulse) return count;
  const failingMine = new Set<string>();
  for (const pr of pulse.myPRs) {
    if (pr.ci === "failure") {
      failingMine.add(pr.id);
      count++;
    }
  }
  for (const pr of pulse.toReview) {
    if (!failingMine.has(pr.id)) count++;
  }
  for (const repo of pulse.mainCI) {
    if (repo.ci === "failure") count++;
  }
  return count;
}

/** Filtra as seções da aba GitHub pelo termo de busca (título, subtítulo e chips). */
export function filterGhSections(
  sections: readonly GhSection[],
  query: string,
): GhSection[] {
  if (!query.trim()) return [...sections];
  return sections
    .map((s) => ({
      ...s,
      items: s.items.filter((item) =>
        matchesSearch(query, [
          item.title,
          item.sub,
          ...item.chips.map((c) => c.text),
        ]),
      ),
    }))
    .filter((s) => s.items.length > 0);
}

/** O item escolhido, em qualquer seção; `null` quando não há (o painel mostra a atividade). */
export function findGhItem(
  sections: readonly GhSection[],
  key: string | null,
): GhItem | null {
  if (key === null) return null;
  for (const s of sections) {
    const item = s.items.find((i) => i.key === key);
    if (item) return item;
  }
  return null;
}

/** O PR pelo id ("owner/repo#7") dentro do pulso, ou `null`. */
export function prById(pulse: GitHubPulse, id: string): GitHubPR | null {
  return [...pulse.myPRs, ...pulse.toReview].find((p) => p.id === id) ?? null;
}

/** O repositório pelo nome dentro do CI da main, ou `null`. */
export function repoByName(
  pulse: GitHubPulse,
  repo: string,
): GitHubRepoCI | null {
  return pulse.mainCI.find((r) => r.repo === repo) ?? null;
}

// ── Links: sempre pelo filtro de github.com ──

/** O PR no GitHub (só https de github.com). */
export function prLink(pr: GitHubPR): string | null {
  return safeGitHubUrl(pr.url);
}

/** A página de Actions do repositório do PR, onde um CI vermelho se explica. */
export function prActionsLink(pr: GitHubPR): string | null {
  return safeGitHubUrl(actionsUrl(`https://github.com/${pr.repo}`));
}

/** A página de Actions de um repositório do CI da main. */
export function repoActionsLink(repo: GitHubRepoCI): string | null {
  return safeGitHubUrl(actionsUrl(repo.url));
}

/** O perfil de quem está logado. */
export function profileLink(login: string): string | null {
  return login ? safeGitHubUrl(profileUrl(login)) : null;
}

// ── A vista "Repositórios" ──

/** As duas vistas da aba: a atividade (PRs, CI e propostas) e a lista de repositórios da conta do `gh`. */
export type GhView = "atividade" | "repositorios";

/** A lista de repositórios como a painel a guarda: lendo, falhou (sem dados) ou com o inventário. */
export type ReposEstado =
  | { kind: "loading" }
  | { kind: "error"; text: string }
  | { kind: "ready"; inv: InventarioGithub };

/** Onde os favoritos (só nomes `dono/nome`, sem token) ficam no navegador local. */
export const FAVORITOS_KEY = "lumen.github.repos.favoritos";

/** Os favoritos guardados; um valor ruim vira conjunto vazio, sem quebrar a aba. */
export function lerFavoritos(raw: string | null): Set<string> {
  try {
    const lista: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(lista)) return new Set();
    return new Set(lista.filter((n): n is string => typeof n === "string"));
  } catch {
    return new Set();
  }
}

/** Favorita o repositório se não era favorito, ou tira. Devolve um conjunto novo. */
export function alternarFavorito(
  favoritos: ReadonlySet<string>,
  nome: string,
): Set<string> {
  const novo = new Set(favoritos);
  if (novo.has(nome)) novo.delete(nome);
  else novo.add(nome);
  return novo;
}

/** Os favoritos no topo; cada grupo mantém a ordem que o GitHub deu (os mais recentes primeiro). */
export function ordenarRepos(
  repos: readonly RepoGithub[],
  favoritos: ReadonlySet<string>,
): RepoGithub[] {
  return [
    ...repos.filter((r) => favoritos.has(r.nameWithOwner)),
    ...repos.filter((r) => !favoritos.has(r.nameWithOwner)),
  ];
}

/** Chave de seleção de um repositório na vista Repositórios (sem colidir com `repo:` do CI). */
export function repoInventoryKey(nameWithOwner: string): string {
  return `inv:${nameWithOwner}`;
}

/** Subpágina segura (`pulls`, `issues`, `actions`, `releases`) de um repositório no GitHub. */
export function repoSubPageLink(
  url: string,
  section: "pulls" | "issues" | "actions" | "releases",
): string | null {
  const base = safeGitHubUrl(url);
  if (!base) return null;
  return safeGitHubUrl(`${base.replace(/\/+$/, "")}/${section}`);
}

/** Comando `git clone` seguro a partir de uma URL de repositório do GitHub. */
export function repoCloneCommand(url: string): string | null {
  const base = safeGitHubUrl(url);
  if (!base) return null;
  const clean = base.replace(/\/+$/, "").replace(/\.git$/i, "");
  return `git clone ${clean}.git`;
}

/** Filtra pelo nome `dono/nome`, como a busca da aba, e opcionalmente apenas favoritos. */
export function filtrarRepos(
  repos: readonly RepoGithub[],
  query: string,
  options?: { onlyFavorites?: boolean; favoritos?: ReadonlySet<string> },
): RepoGithub[] {
  const base =
    options?.onlyFavorites && options.favoritos
      ? repos.filter((r) => options.favoritos?.has(r.nameWithOwner))
      : [...repos];
  if (!query.trim()) return base;
  return base.filter((r) => matchesSearch(query, [r.nameWithOwner]));
}

/** Data e hora curtas de um instante (ISO ou Unix ms), no idioma da interface; vazio se não for data. */
export function quando(instante: string | number): string {
  const d = new Date(instante);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(language(), {
    dateStyle: "short",
    timeStyle: "short",
  });
}
