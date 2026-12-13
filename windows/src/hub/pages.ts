// The Flow pages of the Coucou window, by id (shell.ts draws the Notch ones
// from the island's settings). Each page module loads on demand and caches its
// module promise so repeat visits are immediate.

import type { FlowPageRenderer, PageId } from "./shell";

function cached<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () =>
    (pending ??= load().catch((err) => {
      pending = null;
      throw err;
    }));
}

function lazy<T>(
  load: () => Promise<T>,
  pick: (mod: T) => FlowPageRenderer,
): FlowPageRenderer {
  const getMod = cached(load);
  return async (container, ctx) => {
    const mod = await getMod();
    await pick(mod)(container, ctx);
  };
}

const loadWords = cached(() => import("./pages/words"));
const loadMail = cached(() => import("./pages/mail"));
const loadFlowSettings = cached(() => import("./pages/flowsettings"));

export const FLOW_PAGE_RENDERERS: Partial<Record<PageId, FlowPageRenderer>> = {
  dictation: lazy(
    () => import("./pages/dictation"),
    (m) => m.dictationPage,
  ),
  notes: lazy(
    () => import("./pages/notes"),
    (m) => m.notesPage,
  ),
  tasks: lazy(
    () => import("./pages/tasks"),
    (m) => m.tasksPage,
  ),
  insights: lazy(
    () => import("./pages/insights"),
    (m) => m.insightsPage,
  ),
  dictionary: lazy(loadWords, (m) => m.dictionaryPage),
  snippets: lazy(loadWords, (m) => m.snippetsPage),
  styles: lazy(
    loadFlowSettings,
    (m) => (container, ctx) => m.flowSettingsPage(container, ctx, "styles"),
  ),
  flowsettings: lazy(
    loadFlowSettings,
    (m) => (container, ctx) =>
      m.flowSettingsPage(container, ctx, "flowsettings"),
  ),
  voice: lazy(
    loadFlowSettings,
    (m) => (container, ctx) => m.flowSettingsPage(container, ctx, "voice"),
  ),
  mailOverview: lazy(loadMail, (m) => m.mailOverviewPage),
  mailRules: lazy(loadMail, (m) => m.mailRulesPage),
  mailBanned: lazy(loadMail, (m) => m.mailBannedPage),
  mailVIP: lazy(loadMail, (m) => m.mailVIPPage),
  actionCards: lazy(
    () => import("./pages/actioncards"),
    (m) => m.actionCardsPage,
  ),
  kanban: lazy(
    () => import("./pages/kanban"),
    (m) => m.kanbanPage,
  ),
  agenda: lazy(
    () => import("./pages/agenda"),
    (m) => m.agendaPage,
  ),
  avisos: lazy(
    () => import("./pages/avisos"),
    (m) => m.avisosPage,
  ),
  vigia: lazy(
    () => import("./pages/vigia"),
    (m) => m.vigiaPage,
  ),
  rotinas: lazy(
    () => import("./pages/rotinas"),
    (m) => m.rotinasPage,
  ),
  ajudantes: lazy(
    () => import("./pages/ajudantes"),
    (m) => m.ajudantesPage,
  ),
  computador: lazy(
    () => import("./pages/computador"),
    (m) => m.computadorPage,
  ),
  navegacaoWeb: lazy(
    () => import("./pages/navegacaoweb"),
    (m) => m.navegacaoWebPage,
  ),
  clima: lazy(
    () => import("./pages/clima"),
    (m) => (container, ctx) => m.climaPage(container, ctx, { embedded: true }),
  ),
};
