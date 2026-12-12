// The Flow pages of the Coucou window, by id (shell.ts draws the Notch ones
// from the island's settings).

import type { FlowPageRenderer, PageId } from "./shell";
import { dictationPage } from "./pages/dictation";
import { notesPage } from "./pages/notes";
import { tasksPage } from "./pages/tasks";
import { insightsPage } from "./pages/insights";
import { dictionaryPage, snippetsPage } from "./pages/words";
import { stylesPage } from "./pages/styles";
import { flowSettingsPage } from "./pages/flowsettings";
import { voicePage } from "./pages/voice";
import { actionCardsPage } from "./pages/actioncards";
import { kanbanPage } from "./pages/kanban";
import { agendaPage } from "./pages/agenda";
import { avisosPage } from "./pages/avisos";
import { vigiaPage } from "./pages/vigia";
import { rotinasPage } from "./pages/rotinas";
import { ajudantesPage } from "./pages/ajudantes";
import { computadorPage } from "./pages/computador";
import { navegacaoWebPage } from "./pages/navegacaoweb";
import { climaPage } from "./pages/clima";
import {
  mailBannedPage,
  mailOverviewPage,
  mailRulesPage,
  mailVIPPage,
} from "./pages/mail";

export const FLOW_PAGE_RENDERERS: Partial<Record<PageId, FlowPageRenderer>> = {
  dictation: dictationPage,
  notes: notesPage,
  tasks: tasksPage,
  insights: insightsPage,
  dictionary: dictionaryPage,
  snippets: snippetsPage,
  styles: stylesPage,
  flowsettings: flowSettingsPage,
  voice: voicePage,
  mailOverview: mailOverviewPage,
  mailRules: mailRulesPage,
  mailBanned: mailBannedPage,
  mailVIP: mailVIPPage,
  actionCards: actionCardsPage,
  kanban: kanbanPage,
  agenda: agendaPage,
  avisos: avisosPage,
  vigia: vigiaPage,
  rotinas: rotinasPage,
  ajudantes: ajudantesPage,
  computador: computadorPage,
  navegacaoWeb: navegacaoWebPage,
  clima: climaPage,
};
