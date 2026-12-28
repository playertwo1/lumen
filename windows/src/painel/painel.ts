// O painel grande, desenhado DENTRO da ilha: quando o dono clica no personagem, a própria ilha cresce
// (até 70 % da largura e 63 % da altura do monitor, presa ao topo) e esta tela ocupa o corpo dela.
// Quatro abas (Conversas, E-mails, Agentes, GitHub), cada uma com a lista à esquerda e o detalhe à direita, no
// estilo dos cartões e das pílulas da ilha. O personagem fica no canto de cima, à esquerda (quem o
// desenha é a ilha); Esc ou o clique nele encolhem tudo de volta.
//
// Só mostra e chama o que já existe: "Aprovar" da conversa (cria o rascunho e abre o Approval Gate,
// nada é enviado daqui), "Responder em rascunho", "Abrir", "Excluir" (vai para Excluídos, dá para
// desfazer), "Resumir caixa" e "Fazer triagem" do e-mail. A permissão de um agente só é dada pelo
// clique em "Aprovar", pelo mesmo caminho do cartão da ilha (`decide`), e nunca pelo painel sozinho.
//
// Desempenho: com o painel fechado, ou a ilha escondida, esta página não tem timer nem guarda texto.
// Ao abrir, lê tudo uma vez e liga UM timer de 20 s (WhatsApp e e-mail não têm evento); com uma
// conversa ao vivo escolhida na aba Conversas liga também um de 5 s que a relê (o que chegou e o que o
// dono mandou do celular); ao fechar, desliga os dois e esquece o conteúdo. As sessões dos agentes vêm do estado da ilha, sem timer. Todo texto
// de conversa e de e-mail entra na tela como texto (textContent), nunca como HTML.

import "./painel.css";
import { createHubDraftStore, memoryDraftStorage } from "../hub/drafts";
import {
  delegatedSessions,
  historyStateLabel,
  resumoDoPasso,
  sessoesDeHoje,
  tokensDeHoje,
} from "../core/aba-agentes-hoje";
import { userErrorText } from "../core/user-error";
import { type CotasOpenUsage, cotasView } from "../core/openusage-cotas";
import {
  type AgendaState,
  agendaHoje,
  contadorTarefas,
  emAndamento,
  entradaDaProposta,
  type FiltroPrecisa,
  type ProposalOverrides,
  pendencias,
  acaoDaPauta,
  cobrarDaPauta,
  precisaDeVoce,
  propostaPronta,
  type ItemPautaDia,
  type PautaDia,
  type PerguntaPendente,
  type Remetente,
  remetentesMais,
  SNOOZE_MINUTES,
  tarefasDeHoje,
  textoDaConversa,
  textoDoEmail,
} from "../core/aba-dia";
import { AvisosBridge } from "../core/avisos";
import {
  BALANCO_CARD_DISMISSED_KEY,
  balancoSemanalDevido,
  calcularBalancoSemanal,
  formatarDiaSugeridoBalanco,
  LAST_BALANCO_BUBBLE_KEY,
  semanaDoBalanco,
} from "../core/balanco-semanal";
import { VigiaBridge } from "../core/vigia";
import {
  alternarFavorito,
  FAVORITOS_KEY,
  githubAttentionCount,
  githubConnection,
  lerFavoritos,
  repoInventoryKey,
  type GhView,
  type ReposEstado,
} from "../core/aba-github";
import { GithubContaBridge } from "../core/github-conta";
import {
  GithubTriagemBridge,
  triagemAindaValida,
  type FiltroPr,
  type TriagemAberta,
  type TriagemEstado,
} from "../core/github-triagem";
import type { HistorySession, HistoryState } from "../core/agent-usage";
import {
  AjudantesBridge,
  alvoDaProposta,
  type Proposta,
  podeAbrirPrRascunho,
  podePublicar,
  situacaoDaProposta,
  tipoDaProposta,
} from "../core/ajudantes";
import type { AskResult } from "../core/ask";
import {
  conflictNote,
  type OrbitActionResult,
  type OrbitCard,
} from "../core/orbit";
import {
  type AsyncPaneState,
  mapPaneState,
  paneData,
  paneError,
  paneLoading,
  paneReady,
} from "../core/async-pane";
import {
  Bridge,
  IS_TAURI,
  MochiBridge,
  NanobotBridge,
  type NanobotStreamEvent,
  onEvent,
  TasksBridge,
  type OpenPromiseSummary,
} from "../core/bridge";
import {
  applyNanobotEvent,
  createNanobotViewState,
  hydrateNanobotDelegations,
  isNanobotBusy,
  type NanobotViewState,
  openNanobotPicker,
  selectNanobotProvider,
} from "../core/nanobot";
import {
  createNanobotPaneController,
  type NanobotPaneCallbacks,
  type NanobotPaneController,
  patchNanobotStreamingText,
} from "./nanobot";
import {
  countdown,
  eventTime,
  IlhaBridge,
  IlhaInfo,
  type IslandEvent,
  nextEvent,
  nothingConnected,
  weatherLine,
} from "../core/ilha-info";
import {
  approveHint,
  canApprove,
  executeTodoColumnTransition,
  expiresLabel,
  type KanbanBoard,
  type KanbanCard,
  groupTodosByColumn,
  type KanbanColumn,
  lastLabel,
  planTodoColumnTransition,
  receiptLine,
  shownDraft,
  statusNote,
  undoTodoColumnTransition,
} from "../core/kanban";
import {
  canDropCard,
  createKanbanTriageController,
  isEditableTarget,
  movedBannerText,
  parseTodoTriageId,
  type PendingTodoMoveUndo,
  recordMoveUndo,
  recordTodoMoveUndo,
  resolveAfterMoveFocus,
  resolveTriageShortcut,
  resolveUndoMove,
  todoTriageId,
  type TriageColumnList,
  undoneBannerText,
} from "../core/kanban-triage";
import {
  alertBanner,
  announce,
  liveBannerSlot,
  resetBannerDedupe,
  statusBanner,
} from "../core/live-region";
import {
  type ClassifiedMail,
  type ClassifyResult,
  type InboxSummaryResult,
  MAIL_ID,
  MailBridge,
  type MailCardData,
  type MailMessage,
  messageId,
} from "../core/mail";
import {
  type AgentRow,
  AREAS,
  agentRows,
  agentsNote,
  agentsTabLabel,
  asConversation,
  authorHue,
  chatTime,
  clock,
  dropMedia,
  filterCards,
  filterChats,
  filterMailItems,
  groupByDay,
  groupByDayAt,
  groupMails,
  type HojeCounts,
  headerBadgeSignature,
  hojeCounts,
  initials,
  isChatList,
  isConversation,
  keepMail,
  LIVE_CHAT_MS,
  LIVE_MESSAGES,
  LIVE_PREFIX,
  liveChats,
  liveMediaKind,
  MAIL_FILTERS,
  MAX_MEDIA_DOWNLOADS,
  type MailBody,
  type MailFilter,
  type MailState,
  type MediaEntry,
  mailAreaNote,
  mailCards,
  mailDate,
  mailGroupLabel,
  mailKey,
  matchSessionCard,
  mediaUrl,
  mergeLive,
  mergeMessages,
  messageTime,
  type PainelArea,
  PainelBridge,
  type PanelChatRow,
  type PanelConversation,
  type PanelMedia,
  type PanelMessages,
  rowsFromView,
  type SessionStatus,
  senderName,
  sessionStatus,
  showsAuthor,
  sortChats,
  sortRows,
  stateLabel,
  statusLabel,
  summarySections,
  TRIAGE_FILTERS,
  type TriageFilter,
  type TriageTag,
  tabRenderSignature,
  tagsByMail,
  triageRows,
  triageTag,
  unreadMails,
  whatsappCards,
  whatsappLinkWarning,
  whatsappNote,
} from "../core/painel";
import { ageLabel } from "../core/plan";
import { MOOD_LABEL } from "../core/session-mood";
import { type AgentTask, type ApprovalInfo, State } from "../core/state";
import {
  type BulkRescheduleEntry,
  dateForShortcut,
  type TodoItem,
  type TodoProposal,
  type TodoShortcutSettings,
  type ToggleDoneOutcome,
  todayIsoLocal,
  type UpdateTaskInput,
  DEFAULT_SHORTCUT_SETTINGS,
} from "../core/tasks";
import { type TodayUsage, UsoHoje } from "../core/uso-hoje";
import {
  canSend,
  canSendNow,
  preview,
  previewParts,
  SILENCE_OPTIONS,
  sendErrorLabel,
  sendReply,
  silenceLabel,
  silenceUntil,
  type WaConversation,
  type WaMessage,
  WHATSAPP_ID,
  WhatsApp,
} from "../core/whatsapp";
import { t, tl } from "../i18n/runtime";
import { pruneMiniBots } from "../mochi/minibots";
import {
  getFocusable,
  preserveFocusAroundRedraw,
  type TabItem,
  trapFocus,
  wireMasterList,
  wireTablist,
} from "../views/a11y";
import { buildPrompt, stripMochiToolMarkup } from "../views/chat";
import {
  badgedControl,
  clear,
  h,
  scrollableRegion,
  setExpanded,
  svg,
} from "../views/dom";
import { ICONS } from "../views/icons";
import { buildLaunch, type LaunchHost } from "../views/launch";
import { renderMarkdown } from "../views/markdown";
import { buildPill } from "../views/pills";
import { type BottomPin, pinToBottom } from "../views/stick-to-bottom";
import type { ViewActions, ViewHost } from "../views/views";
import {
  cotasPane,
  defaultOpenRecent,
  historyDetail,
  isCodexAgent,
  todayAgentsDetail,
} from "./aba-agentes-hoje";
import {
  buildPreparedActionChatContext,
  canDismissAction,
  dispatchPreparedActionRoute,
  EsperandoVoceBridge,
  type PreparedActionView,
  type SourceFilter,
} from "../core/esperando-voce";
import { createMemoryQueueHandlers } from "../core/memoria";
import { diaTab, propostaBloco } from "./aba-dia";
import { githubTab } from "./aba-github";
import { abaQuadro, colunasDoQuadro, fecharEditorOrbit } from "./aba-quadro";
import {
  filterGroup,
  itemActionLabel,
  paneHead,
  sectionHeading,
} from "./acessibilidade";
import { paneErrorView } from "./pane-error";

/** O intervalo de leitura do WhatsApp e do e-mail enquanto o painel está à mostra (ms). */
export const REFRESH_MS = 20_000;
/** Cliques nos botões de um cartão de permissão recém-aberto são ignorados por este tempo (o mesmo do cartão da ilha). */
export const CLICK_GUARD_MS = 600;
/** Quantas mensagens a triagem e o resumo leem. */
const INBOX_LIMIT = 50;
/** Quantas fotos e áudios da conversa ao vivo são baixados de saída (os mais recentes). */
const MAX_LIVE_MEDIA = 12;
/** No máximo 4 fotos de perfil pedidas ao mesmo tempo pelo painel. */
const MAX_AVATAR_DOWNLOADS = 4;
const LOAD_LABELS: Record<string, string> = {
  image: "Carregar foto",
  sticker: "Carregar figurinha",
  audio: "Carregar áudio",
  voice: "Carregar áudio",
  video: "Carregar vídeo",
};
const LOADED_LABELS: Record<string, string> = {
  image: "Foto carregada.",
  sticker: "Figurinha carregada.",
  audio: "Áudio carregado.",
  voice: "Áudio carregado.",
  video: "Vídeo carregado.",
};
const GITHUB_ID = "integration_github";
const MEDIA_PILL_IDS = new Set([
  "integration_spotify",
  "integration_youtubemusic",
  "integration_player",
]);

const AREA_NAMES: Record<PainelArea, () => string> = {
  dia: () => t("My day"),
  quadro: () => t("Board"),
  whatsapp: () => t("Conversations"),
  email: () => t("E-mails"),
  agentes: () => t("Agents"),
  github: () => "GitHub",
};

// Ícones de traço do painel (24×24), no mesmo desenho dos da ilha.
const PATHS = {
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  funnel: "M3 5h18l-7 8v6l-4-2v-4L3 5z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  flag: "M5 21V4M5 5h12l-2 4 2 4H5",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15L6 16zM10 20a2 2 0 0 0 4 0",
  sparkle: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2 2-6z",
  bolt: "M13 2 4 14h7l-1 8 9-12h-7l1-8z",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20",
};

/** Um e-mail na lista: o do quadro (com cartão) ou o não lido da caixa (sem cartão), com o que a linha precisa. */
interface MailItem {
  id: string;
  card: KanbanCard | null;
  message: MailMessage | null;
  sender: string;
  subject: string;
  at: number;
  unread: boolean;
  tag: TriageTag | null;
}

/** O que o painel pede à ilha. */
export interface PainelActions
  extends Partial<Pick<ViewActions, "blip" | "keyboard">> {
  /** Esc: o painel encolhe de volta ao tamanho de antes. */
  closePainel(): void;
  /** A permissão em espera: o mesmo caminho do cartão da ilha. */
  decide(d: "allow" | "deny"): void;
  /** Traz o cartão que espera o dono (a pergunta, a fila); quem responde é o clique nele. */
  showCardFor(pillId: string): void;
  /** "Pergunte ao Lumen": o painel encolhe e o chat abre com o foco no campo (a ilha faz isso). */
  openChat(): void;
}

export interface PainelHandle {
  el: HTMLElement;
  sync(): void;
  /** O painel ficou à mostra ou foi escondido. */
  setShown(shown: boolean): void;
  area(): PainelArea;
  select(area: PainelArea): void;
  /** Quantos timers estão ligados agora (um só, enquanto visível). */
  timers(): number;
  /** O teclado vai para a aba atual (a ilha chama ao abrir, depois de pegar o foco da janela). */
  focus(): void;
}

/** Estado de navegação preservado durante a sessão do painel (sem dados sensíveis de mensagens). */
export interface PainelNavState {
  area: PainelArea;
  chatQuery: string;
  mailQuery: string;
  mailFilter: MailFilter;
  mailFrom: string | null;
  githubQuery: string;
  githubReposQuery: string;
  githubReposOnlyFavorites: boolean;
  waSelected: string | null;
  mailSelected: string | null;
  agentSelected: string | null;
  githubSelected: string | null;
}

/** Payloads sensíveis e efêmeros do painel: sempre descartados em `setShown(false)`. */
interface PainelPayloadState {
  board: AsyncPaneState<KanbanBoard>;
  /** Aba GitHub: a vista (atividade ou repositórios), a lista de repositórios da conta e os favoritos já lidos. Some ao esconder o painel. */
  githubView: GhView;
  githubRepos: ReposEstado | undefined;
  githubFavoritos: Set<string> | null;
  balancoDismissedWeek: string | null;
  /** A triagem aberta na vista Repositórios (um repositório, o filtro e a leitura). Some ao esconder o painel. */
  githubTriagem: TriagemAberta | null;
  mailState: MailState | null;
  loadedOnce: boolean;
  /** Aba Quadro: "Mostrar concluídas", cartão destacado e o motivo de um "Mover" ou ação do Orbit que falhou. */
  quadroDone: boolean;
  quadroHighlight: string | null;
  quadroActionError: string;
  /** Os cartões do Orbit com data, hora e token de uso único, por id do cartão (botões do Quadro). */
  orbit: Record<string, OrbitCard>;
  waMessages: AsyncPaneState<PanelMessages>;
  /** Rascunhos editados nos cartões de conversa do quadro, por id do cartão. */
  waCardDrafts: Map<string, string>;
  /** O texto da resposta que o dono escreve por conversa da ligação (nada vai sem o clique em Enviar). */
  waReplies: Map<string, string>;
  /** Silenciar na conversa aberta: "Silenciar conversa" já pediu confirmação, e a escolha de tempo está aberta. */
  waIgnoreArmed: boolean;
  /** "Marcar todas como lidas no Lumen" já pediu confirmação (o segundo clique zera os não lidos da caixa). */
  waReadAllArmed: boolean;
  waSilenceOpen: boolean;
  /** A barra "Não perturbe" da aba Conversas: a linha das durações está aberta. */
  waDndOpen: boolean;
  /** As conversas silenciadas (lidas ao abrir a aba Conversas e a cada mudança), e se a lista delas está aberta. */
  ignored: { id: string; name: string }[];
  ignoredOpen: boolean;
  mailBody: AsyncPaneState<MailBody>;
  /** O e-mail cujo corpo falhou ao carregar: não se tenta de novo a cada leitura de fundo. */
  mailFailed: string | null;
  /** Os e-mails da caixa que o dono excluiu daqui: saem da lista até a próxima leitura da ilha. */
  deletedLive: Set<string>;
  /** O que o painel de e-mail mostra à direita: a mensagem, o resumo da caixa ou a triagem. */
  mailMode: "message" | "summary" | "triage";
  summary: InboxSummaryResult | null;
  summaryError: string;
  triage: ClassifyResult | null;
  triageError: string;
  triageFilter: TriageFilter;
  mailBusy: "summary" | "triage" | null;
  /** Aba Agentes: escolha explícita do resumo "Hoje nos agentes" (preserva null em keepSelection). */
  agentToday: boolean;
  /** NB1: estado da conversa com o nanobot na área principal da aba Agentes. */
  nanobot: NanobotViewState;
  /** Aba Agentes: o cartão "Nova sessão" só expande sob demanda pelo botão "+ Nova sessão". */
  launchOpen: boolean;
  /** A aba GitHub já pediu a leitura nesta abertura do painel (uma vez só). */
  githubAsked: boolean;
  /** A chave dos dados do GitHub: a aba só redesenha quando ela muda. */
  ghKey: string;
  /** Os tokens de hoje e o histórico de sessões, lidos na leitura de abertura (history null sem fonte). */
  todayUsage: TodayUsage | null;
  history: HistorySession[] | null;
  /** As cotas do OpenUsage (null enquanto a leitura não voltou); lidas na abertura da aba, nunca no timer. */
  openusage: CotasOpenUsage | null;
  /** Aba Agentes: quando OpenUsage está ausente, o aviso de limites do plano pode ser recolhido. */
  cotasCollapsed: boolean;
  /** Aba Agentes: a sessão de hoje (do histórico) escolhida na lista; null quando é outra escolha. */
  agentHistory: string | null;
  /** As propostas dos ajudantes de repositório (J12.3, J12.4): só texto para o dono ler; nada é publicado daqui. */
  proposals: Proposta[];
  flashText: string;
  flashUndo: (() => void) | null;
  /** O rótulo do botão de desfazer do aviso ("Restaurar" nos e-mails, "Desfazer" nas tarefas). */
  flashUndoLabel: string;
  /** As tarefas do Lumen (lidas ao abrir o painel e depois de cada comando) e o padrão de aviso. */
  tasks: AsyncPaneState<TodoItem[]>;
  tasksShortcuts: TodoShortcutSettings | null;
  /** AP01.2: a pauta de hoje do Meu dia (lida ao abrir e depois de cada mudança de tarefa). */
  pauta: AsyncPaneState<PautaDia>;
  /** Fila unificada "Esperando você" (ações preparadas de e-mail, promessas, vigias e checagens). */
  esperando: AsyncPaneState<PreparedActionView[]>;
  esperandoFilter: SourceFilter;
  esperandoFeedback: string | null;
  esperandoBusy: Set<string>;
  /** Meu dia: o texto do campo "Nova tarefa", se o modelo ainda pensa, a proposta na tela e o motivo de uma que falhou. */
  diaText: string;
  diaBusy: boolean;
  diaProposal: TodoProposal | null;
  diaEditing: boolean;
  diaError: string;
  /** Meu dia: filtro de categoria ativo e expansão em "Precisa de você" (preservados entre redesenhos). */
  diaNeedsFilter: FiltroPrecisa;
  diaNeedsExpanded: boolean;
  /** Dados carregados sob demanda para o cartão "Balanço da semana" (janela passada + promessas abertas). */
  balancoWeekKeyLoaded: string | null;
  balancoPastEvents: IslandEvent[] | null;
  balancoOpenPromises: OpenPromiseSummary[] | null;
  balancoLoading: boolean;
  /** Perguntas estacionadas do assistente aguardando resposta em "Precisa de você". */
  pendingQuestions: PerguntaPendente[];
  /** Perguntas cujo envio de resposta está em andamento (evita duplo clique). */
  questionBusy: Set<string>;
  /** Itens da pauta cujo rascunho de cobrança está em andamento (evita duplo clique). */
  pautaCobrarBusy: Set<string>;
  /** Última resposta do assistente retornada por uma pergunta respondida no Meu dia. */
  questionReply: { question: string; text: string } | null;
  /** Meu dia: tarefa atualmente em edição inline no cartão Tarefas. */
  editingTaskId: string | null;
  editingTaskSaving: boolean;
  editingTaskError: string;
  /** De onde veio a proposta na tela: "dia" (Meu dia), "conversa:<id>" ou "email:<id>". Só o cartão de lá a mostra. */
  propostaDe: string;
  /** O MailCraft está sendo reaberto com o canal de controle (o botão do aviso fica desativado). */
  restarting: boolean;
  /** O pedido de permissão que está à mostra e desde quando (o guarda de cliques). */
  shownFor: string | null;
  agentsKey: string;
  pillsKey: string;
  /** O que a aba Conversas mostra da ligação do WhatsApp, e se há uma mudança esperando o campo de resposta largar o foco. */
  waKey: string;
  waDirty: boolean;
  /** O envio de uma resposta da ligação em andamento (o segundo clique rápido não envia de novo). */
  sendingLive: boolean;
  liveSendBtn: HTMLButtonElement | null;
  tabSignature: string;
  badgeSignature: string;
  /** A chave das mensagens da conversa aberta: só redesenha (e rola) quando chega mensagem nova. */
  messagesKey: string;
  /** A chave da lista de conversas lida do gateway. */
  chatsKey: string;
  /** Fotos e áudios já baixados da conversa (por cartão e mensagem): só em memória, soltos ao esconder o painel. */
  media: Map<string, MediaEntry>;
  mediaQueue: Array<() => void>;
  mediaActive: number;
  avatarQueue: Array<() => void>;
  avatarActive: number;
  /** A foto aberta em tamanho maior, ou null. */
  zoomKey: string | null;
  /** A próxima desenhada leva a conversa ao fim (ao abrir a conversa ou quando chega mensagem). */
  scrollEnd: boolean;
  /** Todas as conversas do WhatsApp lidas do gateway (null enquanto não vieram: vale o cartão pequeno). */
  chats: PanelChatRow[] | null;
  /** A conversa ao vivo aberta, lida do gateway de novo a cada poucos segundos com o painel à mostra. */
  liveThread: PanelConversation | null;
  /** O que mudou nas mensagens dela: só redesenha (e rola) quando muda. */
  liveKey: string;
  /** "Gerar resposta" em andamento, e o motivo (em palavras) de uma que não saiu. */
  generating: boolean;
  genError: string;
}

type PainelState = PainelPayloadState & Omit<PainelNavState, "area">;

function initialNavState(): PainelNavState {
  return {
    area: "dia",
    chatQuery: "",
    mailQuery: "",
    mailFilter: "todas",
    mailFrom: null,
    githubQuery: "",
    githubReposQuery: "",
    githubReposOnlyFavorites: false,
    waSelected: null,
    mailSelected: null,
    agentSelected: null,
    githubSelected: null,
  };
}

function initialPayloadState(): PainelPayloadState {
  return {
    board: paneLoading(),
    mailState: null,
    loadedOnce: false,
    quadroDone: false,
    githubView: "atividade",
    githubRepos: undefined,
    githubFavoritos: null,
    balancoDismissedWeek: null,
    githubTriagem: null,
    quadroHighlight: null,
    quadroActionError: "",
    orbit: {},
    waMessages: paneLoading(),
    waCardDrafts: new Map<string, string>(),
    waReplies: new Map<string, string>(),
    waIgnoreArmed: false,
    waReadAllArmed: false,
    waSilenceOpen: false,
    waDndOpen: false,
    ignored: [],
    ignoredOpen: false,
    mailBody: paneLoading(),
    mailFailed: null,
    deletedLive: new Set<string>(),
    mailMode: "message",
    summary: null,
    summaryError: "",
    triage: null,
    triageError: "",
    triageFilter: "todas",
    mailBusy: null,
    agentToday: false,
    nanobot: createNanobotViewState(),
    launchOpen: false,
    githubAsked: false,
    ghKey: "",
    todayUsage: null,
    history: null,
    openusage: null,
    cotasCollapsed: false,
    agentHistory: null,
    proposals: [],
    flashText: "",
    flashUndo: null,
    flashUndoLabel: "Restaurar",
    tasks: paneLoading(),
    tasksShortcuts: null,
    pauta: paneLoading(),
    esperando: paneLoading(),
    esperandoFilter: "all",
    esperandoFeedback: null,
    esperandoBusy: new Set<string>(),
    diaText: "",
    diaBusy: false,
    diaProposal: null,
    diaEditing: false,
    diaError: "",
    diaNeedsFilter: "all",
    diaNeedsExpanded: false,
    balancoWeekKeyLoaded: null,
    balancoPastEvents: null,
    balancoOpenPromises: null,
    balancoLoading: false,
    pendingQuestions: [],
    questionBusy: new Set<string>(),
    pautaCobrarBusy: new Set<string>(),
    questionReply: null,
    editingTaskId: null,
    editingTaskSaving: false,
    editingTaskError: "",
    propostaDe: "",
    restarting: false,
    shownFor: null,
    agentsKey: "",
    pillsKey: "",
    waKey: "",
    waDirty: false,
    sendingLive: false,
    liveSendBtn: null,
    tabSignature: "",
    badgeSignature: "",
    messagesKey: "",
    chatsKey: "",
    media: new Map<string, MediaEntry>(),
    mediaQueue: [],
    mediaActive: 0,
    avatarQueue: [],
    avatarActive: 0,
    zoomKey: null,
    scrollEnd: true,
    chats: null,
    liveThread: null,
    liveKey: "",
    generating: false,
    genError: "",
  };
}

function createPainelState(nav: PainelNavState): PainelState {
  return {
    ...initialPayloadState(),
    chatQuery: nav.chatQuery,
    mailQuery: nav.mailQuery,
    mailFilter: nav.mailFilter,
    mailFrom: nav.mailFrom,
    githubQuery: nav.githubQuery,
    githubReposQuery: nav.githubReposQuery,
    githubReposOnlyFavorites: nav.githubReposOnlyFavorites,
    waSelected: nav.waSelected,
    mailSelected: nav.mailSelected,
    agentSelected: nav.agentSelected,
    githubSelected: nav.githubSelected,
  };
}

export function buildPainel(actions: PainelActions): PainelHandle {
  const WA_LIVE_DRAFT_PREFIX = "live:";
  const WA_CARD_DRAFT_PREFIX = "card:";
  // Conversa do WhatsApp não vai ao disco em texto aberto: o rascunho vale até fechar o Lumen.
  const waMemory = memoryDraftStorage();
  const waDraftStore = createHubDraftStore({ storage: () => waMemory });
  const nav: PainelNavState = initialNavState();
  let area: PainelArea = nav.area;
  let shown = false;
  let sessionEpoch = 0;
  /** Número da última leitura de triagem pedida: a resposta de uma leitura anterior é descartada. */
  let triagemSeq = 0;
  let reposSeq = 0;

  function captureSessionGuard(expectedArea?: PainelArea): {
    isCurrent: () => boolean;
  } {
    const epoch = sessionEpoch;
    return {
      isCurrent: () =>
        shown &&
        sessionEpoch === epoch &&
        (expectedArea === undefined || area === expectedArea),
    };
  }
  let hasClosedOnce = false;
  let timer: number | null = null;
  /** O timer curto da conversa ao vivo aberta: só existe com o painel à mostra nela (nunca com a ilha escondida). */
  let liveTimer: number | null = null;
  // Leituras da conversa ao vivo podem se cruzar: só a resposta mais nova que a última aplicada entra.
  let liveSeq = 0;
  let liveApplied = 0;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;
  let st = createPainelState(nav);

  function saveNavState() {
    nav.area = area;
    nav.chatQuery = st.chatQuery;
    nav.mailQuery = st.mailQuery;
    nav.mailFilter = st.mailFilter;
    nav.mailFrom = st.mailFrom;
    nav.githubQuery = st.githubQuery;
    nav.githubReposQuery = st.githubReposQuery;
    nav.githubReposOnlyFavorites = st.githubReposOnlyFavorites;
    nav.waSelected = st.waSelected;
    nav.mailSelected = st.mailSelected;
    nav.agentSelected = st.agentSelected;
    nav.githubSelected = st.githubSelected;
  }

  function restoredContextBanner(): string {
    const details: string[] = [];
    if (area === "email") {
      if (st.mailFilter !== "todas")
        details.push(`filtro ${MAIL_FILTER_NAMES[st.mailFilter]()} ativo`);
      if (st.mailFrom) details.push(`remetente ${st.mailFrom}`);
      if (st.mailQuery.trim()) details.push(`busca "${st.mailQuery.trim()}"`);
    } else if (area === "whatsapp") {
      if (st.chatQuery.trim()) details.push(`busca "${st.chatQuery.trim()}"`);
    } else if (area === "github") {
      if (st.githubQuery.trim())
        details.push(`busca "${st.githubQuery.trim()}"`);
      if (st.githubReposQuery.trim())
        details.push(`repositórios "${st.githubReposQuery.trim()}"`);
      if (st.githubReposOnlyFavorites) details.push("somente favoritos");
    }
    if (area === "dia" && details.length === 0) return "";
    const base = `Contexto restaurado em ${AREA_NAMES[area]()}`;
    return details.length > 0 ? `${base} · ${details.join(" · ")}` : base;
  }

  /** A conversa da ligação aberta no painel (marcada como lida, como no cartão da ilha). */
  let waOpened: string | null = null;
  /** O motivo de uma publicação que não saiu, no cartão em que o dono clicou. */
  let proposalError: { id: string; text: string } | null = null;
  let busy = false;
  let shownAt = 0;
  /** Prende a conversa aberta no fim; um por lista desenhada. */
  let threadPin: BottomPin | null = null;
  /** Como redesenhar o balão de cada mídia, e o que pedir quando ele aparece. */
  const mediaSlots = new WeakMap<Element, () => void>();
  const visibleRuns = new WeakMap<Element, () => void>();
  let mediaObserver: IntersectionObserver | null = null;
  /** Nós `.pn-avatar` atualmente desenhados por conversa (atualização O(1) sem varrer o DOM). */
  const avatarNodes = new Map<string, Set<HTMLElement>>();
  /** A leitura de fundo mais recente: respostas de leituras antigas são descartadas. */
  let refreshSeq = 0;
  /** A leitura mais recente de `painel_board`: descarta respostas fora de ordem. */
  let boardSeq = 0;
  /** A leitura mais recente de `openusage_cotas`: descarta respostas fora de ordem. */
  let openusageSeq = 0;
  /** Listener de atualizações em tempo real do quadro (ativo apenas com o painel aberto). */
  let boardUnlisten: (() => void) | null = null;
  let boardListenSeq = 0;
  /** Listener de perguntas estacionadas do assistente (ativo apenas com o painel aberto). */
  let questionsUnlisten: (() => void) | null = null;
  let questionsListenSeq = 0;
  /** Listener da fila "Esperando você" (ativo apenas com o painel aberto). */
  let preparedUnlisten: (() => void) | null = null;
  let preparedListenSeq = 0;
  /** A leitura mais recente de `prepared_actions_list`: descarta respostas fora de ordem. */
  let preparedLoadSeq = 0;
  /** Uma leitura da fila chegou enquanto o dono digitava num campo do painel: roda ao largar o campo. */
  let diaRedrawDeferred = false;
  /** Listener de alterações nas tarefas locais do Lumen (ativo apenas com o painel aberto). */
  let tasksUnlisten: (() => void) | null = null;
  let tasksListenSeq = 0;
  /** As sessões calculadas uma vez por rodada (sync, abertura e leitura de fundo). */
  let roundRows: AgentRow[] | null = null;
  /**
   * A nova sessão em tamanho grande, sob demanda no topo da aba Agentes: o mesmo cartão da ilha
   * (views/launch.ts), criado uma vez e reutilizado entre abrir/fechar para não perder rascunho nem pasta.
   */
  let bigLaunch: LaunchHost | null = null;
  function launchCard(): LaunchHost {
    if (!bigLaunch) {
      bigLaunch = buildLaunch(
        {
          blip: () => actions.blip?.(),
          keyboard: (on) => actions.keyboard?.(on),
          // O painel já fica aberto sozinho; abrir a sessão não fecha o painel, só avisa e recolhe o formulário.
          holdOpen: () => {},
          launched: () => {
            st.launchOpen = false;
            setFlash("Sessão aberta no terminal.");
            draw();
          },
        },
        {
          variant: "big",
          onClose: () => {
            if (!st.launchOpen) return;
            st.launchOpen = false;
            draw();
          },
        },
      );
    }
    return bigLaunch;
  }

  const hint = h("div", {
    class: "pn-hint",
    text: tl("Esc or click the character to close"),
  });
  const tabs = h("div", {
    class: "pn-tabs",
    role: "tablist",
    "aria-label": tl("Big panel tabs"),
  });
  const tabDescriptions = h("div", { class: "sr-only" });
  /** A faixa Hoje: o próximo compromisso e o clima numa linha só (lidos de IlhaInfo); os contadores ficam nas abas. */
  const today = h("div", { class: "pn-today" });
  const pills = h("div", { class: "pn-pills" });
  const flash = liveBannerSlot({
    class: "pn-flash",
    activeClass: "on",
  });
  const heading = h("h1", { class: "sr-only", text: AREA_NAMES[area]() });
  const body = h("div", { id: "pn-body", class: "pn-body" });
  // Redesenho adiado enquanto o dono digitava no Meu dia: roda ao sair do campo ou fechar o editor.
  body.addEventListener("focusout", (e) => {
    const next = e.relatedTarget as Node | null;
    if (next && body.contains(next)) return;
    setTimeout(flushDeferredDiaRedraw, 0);
  });
  body.addEventListener("click", () => {
    setTimeout(flushDeferredDiaRedraw, 0);
  });
  /** O chat do Lumen dentro do painel ("Pergunte ao Lumen"): abre por cima da direita, sem encolher a ilha. */
  const chatDrawer = h("div", {
    class: "pn-chat-drawer",
    role: "dialog",
    "aria-modal": "true",
    "aria-label": t("Ask Lumen"),
  });
  /** A foto ampliada mora fora de `body`, em um <dialog> nativo, para refreshes não fecharem nem perderem o foco. */
  const zoomDialog = h("dialog", {
    class: "pn-zoom",
    "aria-label": "Foto",
  }) as HTMLDialogElement;
  let zoomTrigger: HTMLElement | null = null;
  let priorFocus: HTMLElement | null = null;
  let chat: ViewHost | null = null;
  let chatOpen = false;
  const quadroTriage = createKanbanTriageController();
  const handledQuadroKeys = new WeakSet<Event>();
  let chatTrigger: HTMLElement | null = null;
  let releaseChatTrap: ((opts?: { restoreFocus?: boolean }) => void) | null =
    null;
  const header = h(
    "header",
    { class: "pn-top" },
    h("div", { class: "pn-bot" }),
    h("div", { class: "pn-center" }, today, tabs, tabDescriptions, hint),
    pills,
  );
  const pn = h(
    "div",
    { class: "pn", role: "region", "aria-label": tl("Big panel") },
    heading,
    header,
    flash.el,
    h(
      "div",
      { class: "pn-stage" },
      h("main", { class: "pn-main" }, body),
      chatDrawer,
    ),
  );
  const el = h("div", { class: "view painel" }, pn);

  // ── Leitura ──

  /** Compatibilidade para os consumidores que leem o quadro apenas quando pronto. */
  function currentBoard(): KanbanBoard | null {
    return paneData(st.board);
  }

  function currentTabSignature(): string {
    return tabRenderSignature(area, {
      board: currentBoard(),
      boardStatus: st.board.status,
      boardError: st.board.status === "error" ? st.board.message : "",
      mailState: st.mailState,
      proposals: st.proposals,
      quadroError: st.quadroActionError,
    });
  }

  function syncHeaderTabs() {
    const active = document.activeElement as HTMLElement | null;
    const keepTabFocus = Boolean(active && tabs.contains(active));
    drawTabs();
    if (keepTabFocus) focusTab();
  }

  function applyRefreshDraw(force: boolean) {
    const nextTabSig = currentTabSignature();
    const nextBadgeSig = headerBadgeSignature(
      currentHojeCounts(),
      currentGithubPending(),
    );
    const tabChanged = force || nextTabSig !== st.tabSignature;
    const badgeChanged = force || nextBadgeSig !== st.badgeSignature;
    if (tabChanged) {
      if (!typing()) draw();
      else if (badgeChanged) syncHeaderTabs();
    } else if (badgeChanged) {
      syncHeaderTabs();
    }
  }

  async function loadMailState() {
    if (!shown || area !== "email") return;
    const mine = st;
    const ms = await PainelBridge.mailState();
    if (!shown || st !== mine) return;
    st.mailState = ms.ok ? ms.value : null;
    if (area === "email") withRows(() => applyRefreshDraw(false));
  }

  async function loadProposals() {
    if (!shown || (area !== "github" && area !== "dia")) return;
    const mine = st;
    const pr = await AjudantesBridge.propostas();
    if (!shown || st !== mine) return;
    st.proposals = pr.ok && Array.isArray(pr.value) ? pr.value : [];
    if (area === "github" || area === "dia")
      withRows(() => applyRefreshDraw(false));
  }

  /** Os cartões do Orbit com token (Concluir e Prazo no Quadro); só redesenha se algo mudou. */
  async function loadOrbit() {
    if (!shown) return;
    const mine = st;
    const r = await PainelBridge.orbitCards();
    if (!shown || st !== mine) return;
    const next: Record<string, OrbitCard> = {};
    if (r.ok && Array.isArray(r.value)) for (const c of r.value) next[c.id] = c;
    if (JSON.stringify(next) === JSON.stringify(st.orbit)) return;
    st.orbit = next;
    if (area === "quadro") draw();
  }

  function applyBoardResult(b: AskResult<KanbanBoard>) {
    if (b.ok) {
      st.board = paneReady(b.value);
      st.quadroActionError = "";
      if (b.value?.cards?.some((c) => c.kind === "orbit")) void loadOrbit();
      else st.orbit = {};
    } else {
      const errMsg = failureText(b.error);
      if (st.board.status === "ready") {
        st.quadroActionError = errMsg;
      } else {
        st.board = paneError(errMsg);
        st.quadroActionError = "";
      }
      if (area !== "quadro") setFlash(errMsg);
    }
  }

  function retryBoard() {
    if (st.board.status !== "ready") st.board = paneLoading();
    st.quadroActionError = "";
    draw();
    void loadBoard();
  }

  async function loadBoard() {
    if (!shown) return;
    const mine = st;
    const seq = ++boardSeq;
    const b = await PainelBridge.board();
    if (!shown || st !== mine || seq !== boardSeq) return;
    applyBoardResult(b);
    withRows(() => {
      keepSelection();
      drawToday();
      applyRefreshDraw(false);
    });
  }

  function startBoardListener() {
    stopBoardListener();
    const seq = ++boardListenSeq;
    void onEvent<unknown>("whatsapp-pessoal", () => {
      if (!shown || busy || seq !== boardListenSeq) return;
      void loadBoard();
    }).then((unlisten) => {
      if (!shown || seq !== boardListenSeq) unlisten();
      else boardUnlisten = unlisten;
    });
  }

  function stopBoardListener() {
    boardListenSeq++;
    boardUnlisten?.();
    boardUnlisten = null;
  }

  function startQuestionsListener() {
    stopQuestionsListener();
    const seq = ++questionsListenSeq;
    void MochiBridge.pendingQuestions().then((list) => {
      if (!shown || seq !== questionsListenSeq) return;
      const next = Array.isArray(list) ? list : [];
      if (next.length > 0 || st.pendingQuestions.length > 0) {
        st.pendingQuestions = next;
        requestDiaRedraw();
      }
    });
    void onEvent<PerguntaPendente[]>("mochi-pending-questions", (list) => {
      if (!shown || seq !== questionsListenSeq) return;
      st.pendingQuestions = Array.isArray(list) ? list : [];
      requestDiaRedraw();
    }).then((unlisten) => {
      if (!shown || seq !== questionsListenSeq) unlisten();
      else questionsUnlisten = unlisten;
    });
  }

  function stopQuestionsListener() {
    questionsListenSeq++;
    questionsUnlisten?.();
    questionsUnlisten = null;
  }

  function startPreparedActionsListener() {
    stopPreparedActionsListener();
    const seq = ++preparedListenSeq;
    void onEvent<unknown>("prepared-actions-changed", () => {
      if (!shown || seq !== preparedListenSeq) return;
      void loadPreparedActions();
    }).then((unlisten) => {
      if (!shown || seq !== preparedListenSeq) unlisten();
      else preparedUnlisten = unlisten;
    });
  }

  function stopPreparedActionsListener() {
    preparedListenSeq++;
    preparedUnlisten?.();
    preparedUnlisten = null;
    diaRedrawDeferred = false;
  }

  function startTasksListener() {
    stopTasksListener();
    const seq = ++tasksListenSeq;
    void onEvent<unknown>("tasks-changed", () => {
      if (!shown || seq !== tasksListenSeq) return;
      void loadTasks();
    }).then((unlisten) => {
      if (!shown || seq !== tasksListenSeq) unlisten();
      else tasksUnlisten = unlisten;
    });
  }

  function stopTasksListener() {
    tasksListenSeq++;
    tasksUnlisten?.();
    tasksUnlisten = null;
  }

  let nanobotUnlisten: (() => void) | null = null;
  let nanobotListenSeq = 0;
  let nanobotSeq = 0;
  let nanobotSendSeq = 0;
  let nanobotController: NanobotPaneController | null = null;
  let nanobotDeltaRaf: number | null = null;
  let nanobotDeltaPending = false;

  function cancelNanobotDeltaFrame() {
    if (
      nanobotDeltaRaf != null &&
      typeof globalThis.cancelAnimationFrame === "function"
    ) {
      globalThis.cancelAnimationFrame(nanobotDeltaRaf);
    }
    nanobotDeltaRaf = null;
    nanobotDeltaPending = false;
  }

  function flushNanobotDelta() {
    if (!shown || area !== "agentes" || !nanobotController) return;
    if (patchNanobotStreamingText(body, st.nanobot)) {
      nanobotController.followStreaming(st.nanobot);
    } else {
      draw();
    }
  }

  function scheduleNanobotDeltaFrame() {
    if (nanobotDeltaPending) return;
    if (typeof globalThis.requestAnimationFrame === "function") {
      nanobotDeltaPending = true;
      const handle = globalThis.requestAnimationFrame(() => {
        if (!nanobotDeltaPending) return;
        nanobotDeltaRaf = null;
        nanobotDeltaPending = false;
        flushNanobotDelta();
      });
      if (nanobotDeltaPending) {
        nanobotDeltaRaf = handle;
      }
      return;
    }
    flushNanobotDelta();
  }

  function destroyNanobotController() {
    cancelNanobotDeltaFrame();
    nanobotController?.destroy();
    nanobotController = null;
  }

  function syncNanobotPane(stick = false) {
    if (area !== "agentes") return;
    cancelNanobotDeltaFrame();
    if (nanobotController) {
      nanobotController.sync(st.nanobot);
      if (stick) nanobotController.stickToBottom();
    } else if (!typing()) {
      draw();
    }
  }

  function nanobotCallbacks(): NanobotPaneCallbacks {
    return {
      onSend: (text) => void sendNanobot(text),
      onStop: stopNanobot,
      onClear: () => void clearNanobot(),
      onRetry: () => void loadNanobot(),
      onDraftChange: (draft) => {
        st.nanobot = { ...st.nanobot, draft };
      },
      onTogglePicker: toggleNanobotPicker,
      onSelectProvider: (provider) => {
        st.nanobot = selectNanobotProvider(st.nanobot, provider);
        syncNanobotPane(false);
      },
      onPickerModelChange: (pickerModel) => {
        st.nanobot = { ...st.nanobot, pickerModel };
      },
      onPickerApiBaseChange: (pickerApiBase) => {
        st.nanobot = { ...st.nanobot, pickerApiBase };
      },
      onSaveModel: (provider, model, apiBase, apiKey) =>
        saveNanobotModel(provider, model, apiBase, apiKey),
      onDeleteKey: (provider) => void deleteNanobotKey(provider),
      onLogin: (provider, model) => void loginNanobot(provider, model),
    };
  }

  function startNanobotListener() {
    stopNanobotListener();
    const seq = ++nanobotListenSeq;
    void onEvent<NanobotStreamEvent>("nanobot:event", (ev) => {
      if (!shown || seq !== nanobotListenSeq) return;
      const prev = st.nanobot;
      const next = applyNanobotEvent(prev, ev);
      st.nanobot = next;
      if (next === prev || area !== "agentes" || !nanobotController) return;
      if (ev.kind === "delta") {
        scheduleNanobotDeltaFrame();
        return;
      }
      cancelNanobotDeltaFrame();
      nanobotController.applyEvent(next, ev);
    }).then((unlisten) => {
      if (!shown || seq !== nanobotListenSeq) unlisten();
      else nanobotUnlisten = unlisten;
    });
  }

  function stopNanobotListener() {
    cancelNanobotDeltaFrame();
    nanobotListenSeq++;
    nanobotUnlisten?.();
    nanobotUnlisten = null;
  }

  async function loadNanobot() {
    const mine = st;
    const seq = ++nanobotSeq;
    st.nanobot = { ...st.nanobot, loading: true };
    try {
      const payload = await NanobotBridge.state();
      if (!shown || st !== mine || seq !== nanobotSeq) return;
      if (!payload?.status) {
        st.nanobot = {
          ...st.nanobot,
          loaded: true,
          loading: false,
          error: t("Could not load nanobot."),
        };
      } else {
        st.nanobot = {
          ...st.nanobot,
          loaded: true,
          loading: false,
          status: payload.status,
          messages: payload.messages,
          delegations: hydrateNanobotDelegations(
            st.nanobot.delegations,
            payload.delegations,
          ),
          error: payload.status.error,
        };
      }
    } catch (err) {
      if (!shown || st !== mine || seq !== nanobotSeq) return;
      st.nanobot = {
        ...st.nanobot,
        loaded: true,
        loading: false,
        error: failureText(err) || t("Could not load nanobot."),
      };
    }
    syncNanobotPane(st.nanobot.messages.length > 0);
  }

  async function sendNanobot(text: string) {
    if (isNanobotBusy(st.nanobot)) return;
    const clean = text.trim();
    if (!clean) return;
    const mine = st;
    const sendSeq = ++nanobotSendSeq;
    const tempId = `local-${Date.now()}`;
    const prevIds = new Set(st.nanobot.messages.map((m) => m.id));
    st.nanobot = {
      ...st.nanobot,
      messages: [
        ...st.nanobot.messages,
        { id: tempId, role: "user", content: clean, ts: Date.now() },
      ],
      error: null,
      status: st.nanobot.status ? { ...st.nanobot.status, busy: true } : null,
    };
    syncNanobotPane(true);
    try {
      const ack = await NanobotBridge.send(clean);
      if (!shown || st !== mine || sendSeq !== nanobotSendSeq) return;
      st.nanobot = {
        ...st.nanobot,
        messages: st.nanobot.messages.map((m) =>
          m.id === tempId ? ack.userMessage : m,
        ),
      };
      syncNanobotPane(false);
    } catch (err) {
      if (!shown || st !== mine || sendSeq !== nanobotSendSeq) return;
      const sendErr = failureText(err);
      const latest = await NanobotBridge.state().catch(() => null);
      if (!shown || st !== mine || sendSeq !== nanobotSendSeq) return;
      const persisted = Boolean(
        latest?.messages?.some(
          (m) => !prevIds.has(m.id) && m.role === "user" && m.content === clean,
        ),
      );
      if (persisted && latest) {
        st.nanobot = {
          ...st.nanobot,
          status: latest.status
            ? { ...latest.status, busy: false }
            : st.nanobot.status
              ? { ...st.nanobot.status, busy: false }
              : null,
          messages: latest.messages,
          error: sendErr,
          streamingId: null,
          streamingText: "",
        };
      } else {
        st.nanobot = {
          ...st.nanobot,
          messages: st.nanobot.messages.filter((m) => m.id !== tempId),
          draft: st.nanobot.draft.trim() ? st.nanobot.draft : clean,
          error: sendErr,
          streamingId: null,
          streamingText: "",
          status: st.nanobot.status
            ? { ...st.nanobot.status, busy: false }
            : null,
        };
      }
      syncNanobotPane(false);
    }
  }

  function stopNanobot() {
    void NanobotBridge.stop().catch((err) => {
      if (!shown) return;
      st.nanobot = { ...st.nanobot, error: failureText(err) };
      syncNanobotPane(false);
    });
  }

  async function clearNanobot() {
    const mine = st;
    nanobotSendSeq++;
    try {
      await NanobotBridge.clear();
      if (!shown || st !== mine) return;
      st.nanobot = {
        ...st.nanobot,
        messages: [],
        delegations: [],
        toolCalls: [],
        streamingId: null,
        streamingText: "",
        error: null,
        status: st.nanobot.status
          ? { ...st.nanobot.status, busy: false }
          : null,
      };
      syncNanobotPane(false);
    } catch (err) {
      if (!shown || st !== mine) return;
      st.nanobot = { ...st.nanobot, error: failureText(err) };
      syncNanobotPane(false);
    }
  }

  function toggleNanobotPicker() {
    const closing = st.nanobot.pickerOpen;
    if (closing) {
      st.nanobot = {
        ...st.nanobot,
        pickerOpen: false,
        pickerMessage: null,
        pickerError: null,
      };
    } else {
      st.nanobot = openNanobotPicker(st.nanobot);
    }
    resetBannerDedupe("nanobot-picker-msg", "polite");
    resetBannerDedupe("nanobot-picker-err", "assertive");
    syncNanobotPane(false);
    if (closing && area === "agentes") {
      focusByKey("nanobot:model-btn");
    }
  }

  async function saveNanobotModel(
    provider: string,
    model: string,
    apiBase: string,
    apiKey = "",
  ): Promise<boolean> {
    const mine = st;
    const cleanModel = model.trim();
    if (!cleanModel) {
      resetBannerDedupe("nanobot-picker-err", "assertive");
      st.nanobot = {
        ...st.nanobot,
        pickerError: t("Enter the model name."),
        pickerMessage: null,
      };
      syncNanobotPane(false);
      return false;
    }
    const cleanBase = apiBase.trim();
    const hasNewKey = apiKey.trim().length > 0;
    st.nanobot = {
      ...st.nanobot,
      pickerBusy: true,
      pickerError: null,
      pickerMessage: null,
    };
    syncNanobotPane(false);
    try {
      const status = await NanobotBridge.setModel(
        provider,
        cleanModel,
        cleanBase ? cleanBase : null,
        hasNewKey ? apiKey : null,
      );
      if (!shown || st !== mine) return false;
      st.nanobot = {
        ...st.nanobot,
        status,
        pickerBusy: false,
        pickerModel: status.model,
        pickerApiBase: status.apiBase || cleanBase,
        pickerMessage: hasNewKey
          ? t("Model and key saved. The next message uses the new model.")
          : t("Model saved. The next message uses the new model."),
        pickerError: null,
      };
      syncNanobotPane(false);
      return true;
    } catch (err) {
      if (!shown || st !== mine) return false;
      st.nanobot = {
        ...st.nanobot,
        pickerBusy: false,
        pickerError: failureText(err),
        pickerMessage: null,
      };
      syncNanobotPane(false);
      return false;
    }
  }

  async function deleteNanobotKey(provider: string) {
    const mine = st;
    st.nanobot = {
      ...st.nanobot,
      pickerBusy: true,
      pickerError: null,
      pickerMessage: null,
    };
    syncNanobotPane(false);
    try {
      const status = await NanobotBridge.deleteKey(provider);
      if (!shown || st !== mine) return;
      st.nanobot = {
        ...st.nanobot,
        status,
        pickerBusy: false,
        pickerMessage: t("Key deleted."),
        pickerError: null,
      };
      syncNanobotPane(false);
    } catch (err) {
      if (!shown || st !== mine) return;
      st.nanobot = {
        ...st.nanobot,
        pickerBusy: false,
        pickerError: failureText(err),
        pickerMessage: null,
      };
      syncNanobotPane(false);
    }
  }

  async function loginNanobot(provider: string, model: string) {
    const mine = st;
    st.nanobot = {
      ...st.nanobot,
      pickerBusy: true,
      pickerError: null,
      pickerMessage: null,
    };
    syncNanobotPane(false);
    try {
      const cleanModel = model.trim();
      const status = await NanobotBridge.login(
        provider,
        cleanModel ? cleanModel : null,
      );
      if (!shown || st !== mine) return;
      st.nanobot = {
        ...st.nanobot,
        status,
        pickerBusy: false,
        pickerMessage: t(
          "Login opened in a console window. After signing in, click Check again.",
        ),
        pickerError: null,
      };
      syncNanobotPane(false);
    } catch (err) {
      if (!shown || st !== mine) return;
      st.nanobot = {
        ...st.nanobot,
        pickerBusy: false,
        pickerError: failureText(err),
        pickerMessage: null,
      };
      syncNanobotPane(false);
    }
  }

  async function refresh() {
    if (!shown) return;
    if (area === "quadro" && !quadroTriage.requestRefresh()) return;
    const activeArea = area;
    const seq = ++refreshSeq;
    if (activeArea === "dia") {
      const bSeq = ++boardSeq;
      const [b, pr] = await Promise.all([
        PainelBridge.board(),
        AjudantesBridge.propostas(),
      ]);
      if (!shown || seq !== refreshSeq) return;
      if (bSeq === boardSeq) applyBoardResult(b);
      st.proposals = pr.ok && Array.isArray(pr.value) ? pr.value : [];
    } else if (activeArea === "email") {
      const bSeq = ++boardSeq;
      const [b, ms] = await Promise.all([
        PainelBridge.board(),
        PainelBridge.mailState(),
      ]);
      if (!shown || seq !== refreshSeq) return;
      if (bSeq === boardSeq) applyBoardResult(b);
      st.mailState = ms.ok ? ms.value : null;
    } else if (activeArea === "github") {
      const pr = await AjudantesBridge.propostas();
      if (!shown || seq !== refreshSeq) return;
      st.proposals = pr.ok && Array.isArray(pr.value) ? pr.value : [];
    } else {
      const bSeq = ++boardSeq;
      const b = await PainelBridge.board();
      if (!shown || seq !== refreshSeq) return;
      if (bSeq === boardSeq) applyBoardResult(b);
    }
    const first = !st.loadedOnce;
    st.loadedOnce = true;
    if (first) {
      void loadAgentsToday();
      // Uma leitura da agenda e do clima ao abrir (o IlhaInfo tem o próprio intervalo de 5 min).
      void IlhaInfo.refresh();
    }
    withRows(() => {
      keepSelection();
      drawToday();
      // Só redesenha o corpo se os dados da aba ativa mudaram; se só o contador de aba mudou, atualiza só as abas.
      applyRefreshDraw(first);
    });
    if (area === "whatsapp") {
      await Promise.all([loadMessages(), loadChats()]);
      // Ao abrir o painel na aba Conversas, lê a conversa ao vivo uma vez; no ciclo seguinte quem manda é o syncLiveTimer().
      if (first && shown && area === "whatsapp") void loadLive();
    } else if (area === "email") {
      await loadMailBody();
    }
  }

  /** O que estava escolhido continua escolhido se ainda existe; senão vai para o primeiro. */
  function withRows(fn: () => void) {
    roundRows = currentRows();
    try {
      fn();
    } finally {
      roundRows = null;
    }
  }

  function keepSelection() {
    const board = currentBoard();
    const wa = [
      ...whatsappCards(board).map((c) => c.id),
      ...liveRows().map((r) => LIVE_PREFIX + r.id),
    ];
    const waitingLiveChats =
      Boolean(st.waSelected?.startsWith(LIVE_PREFIX)) && st.chats === null;
    const hasWaData = board !== null || st.chats !== null;
    if (
      hasWaData &&
      !waitingLiveChats &&
      !wa.some((id) => id === st.waSelected)
    ) {
      waDraftStore.flush();
      st.waSelected = wa[0] ?? null;
      st.scrollEnd = true;
      st.messagesKey = "";
      st.waMessages = paneLoading();
      st.waIgnoreArmed = false;
      st.waSilenceOpen = false;
      resetLive();
    }
    if (waOpened && LIVE_PREFIX + waOpened !== st.waSelected) markOpen(null);
    const mail = [
      ...mailCards(board).map((c) => c.id),
      ...liveMail().map(mailLiveId),
    ];
    const hasMailData = board !== null || liveMail().length > 0;
    if (hasMailData && !mail.some((id) => id === st.mailSelected)) {
      // Sem e-mail escolhido, o painel mostra a Caixa de entrada (nada é escolhido sozinho).
      st.mailSelected = null;
      st.mailBody = paneLoading();
      st.mailFailed = null;
    }
    const rows = roundRows ?? currentRows();
    if (st.agentToday) {
      st.agentSelected = null;
    } else if (
      st.agentHistory === null &&
      st.agentSelected !== null &&
      !rows.some((r) => r.id === st.agentSelected)
    ) {
      st.agentSelected = null;
    } else if (
      st.agentHistory === null &&
      st.agentSelected === null &&
      State.pendingApproval
    ) {
      const approvalRow =
        rows.find((r) => r.id === State.pendingApproval?.pillId) ??
        rows.find((r) => r.state === "approval");
      if (approvalRow) st.agentSelected = approvalRow.id;
    }
  }

  /** Uma chave barata das sessões: muda quando qualquer coisa que a aba mostra muda. */
  function rowsKey(rows: AgentRow[]): string {
    return rows
      .map((r) =>
        [
          r.id,
          r.name,
          r.color,
          r.state,
          r.doing,
          r.finalLine,
          r.waiting,
          r.waitingTool,
          r.canOpen,
          r.folder,
          r.title,
          r.mood,
          r.activity.join("\u0001"),
          r.activityTimes.join("\u0001"),
          r.endedAt,
        ].join("\u0002"),
      )
      .join("\u0004");
  }

  function typing(): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.tagName === "SELECT") &&
      body.contains(active)
    ) {
      return true;
    }
    return Boolean(body.querySelector(".ev-draft-input"));
  }

  function requestDiaRedraw() {
    if (area !== "dia") return;
    if (typing()) {
      diaRedrawDeferred = true;
      drawToday();
      syncHeaderTabs();
      return;
    }
    diaRedrawDeferred = false;
    draw();
  }

  function flushDeferredDiaRedraw() {
    if (!diaRedrawDeferred || !shown || area !== "dia" || typing()) return;
    diaRedrawDeferred = false;
    draw();
  }

  async function loadMessages() {
    if (!shown || area !== "whatsapp") return;
    const card = whatsappCards(currentBoard()).find(
      (c) => c.id === st.waSelected,
    );
    if (!card) return;
    const r = await PainelBridge.messages(card);
    if (!shown || area !== "whatsapp" || st.waSelected !== card.id) return;
    if (r.ok) {
      if (!r.value) return;
      const key = JSON.stringify(r.value);
      const same = st.waMessages.status === "ready" && key === st.messagesKey;
      st.waMessages = paneReady(r.value);
      st.messagesKey = key;
      loadMedia(card, r.value);
      if (same) return;
      if (!typing()) draw();
    } else {
      const sameError =
        st.waMessages.status === "error" && st.waMessages.message === r.error;
      st.waMessages = paneError(r.error);
      st.messagesKey = "";
      setFlash(r.error);
      if (!sameError && !typing()) draw();
    }
  }

  function retryMessages() {
    st.waMessages = paneLoading();
    st.messagesKey = "";
    setFlash("");
    draw();
    void loadMessages();
  }

  /** Baixa, no máximo 2 por vez, a foto e o áudio das mensagens abertas que ainda não estão no cache. */
  function loadMedia(card: KanbanCard, view: PanelMessages) {
    for (const m of view.messages) {
      if (autoMedia(m.media))
        queueMedia(
          `${card.id}/${m.id}`,
          () => PainelBridge.waMedia(card, m.id),
          false,
          m.media,
        );
    }
    pumpMedia();
  }

  /** As fotos, figurinhas e áudios mais recentes da conversa ao vivo; os mais antigos, quando aparecem. */
  function loadLiveMedia(chat: string, conv: PanelConversation) {
    const wanted = conv.messages
      .filter((m) => autoMedia(liveMediaKind(m)))
      .slice(-MAX_LIVE_MEDIA);
    for (const m of wanted)
      queueMedia(
        liveMediaKey(chat, m.id),
        () => PainelBridge.waLiveMedia(chat, m.id),
        false,
        liveMediaKind(m) ?? undefined,
      );
    pumpMedia();
  }

  /** O que carrega sozinho; vídeo e documento só com o clique. */
  function autoMedia(kind: string | null): boolean {
    return (
      kind === "image" ||
      kind === "sticker" ||
      kind === "audio" ||
      kind === "voice"
    );
  }

  function liveMediaKey(chat: string, messageId: string): string {
    return `${LIVE_PREFIX}${chat}/${messageId}`;
  }

  function queueMedia(
    key: string,
    load: () => Promise<AskResult<PanelMedia | boolean>>,
    userInitiated = false,
    kind?: string,
  ) {
    if (st.media.has(key)) return;
    st.media.set(key, { state: "loading", url: "", el: null, userInitiated });
    st.mediaQueue.push(() => void fetchMedia(key, load, userInitiated, kind));
  }

  function pumpMedia() {
    while (st.mediaActive < MAX_MEDIA_DOWNLOADS && st.mediaQueue.length > 0) {
      const next = st.mediaQueue.shift();
      if (!next) break;
      st.mediaActive++;
      next();
    }
  }

  async function fetchMedia(
    key: string,
    load: () => Promise<AskResult<PanelMedia | boolean>>,
    userInitiated = false,
    kind?: string,
  ) {
    const mine = st;
    const r = await load();
    // Escondido (ou recomeçado) no meio do caminho: nada de URL novo para vazar.
    if (!shown || st !== mine || mine.media.get(key)?.state !== "loading")
      return;
    mine.mediaActive--;
    let entry: MediaEntry = {
      state: "fail",
      url: "",
      el: null,
      error: r.ok ? undefined : r.error,
      userInitiated,
    };
    if (r.ok && r.value === true) {
      entry = { state: "ok", url: "", el: null, userInitiated }; // documento salvo
    } else if (r.ok && typeof r.value === "object") {
      try {
        entry = {
          state: "ok",
          url: mediaUrl(r.value),
          el: null,
          userInitiated,
        };
      } catch {
        // continua "fail"
      }
    }
    // "Salvar como" cancelado: volta ao botão.
    if (r.ok && r.value === false) mine.media.delete(key);
    else mine.media.set(key, entry);
    if (userInitiated && entry.state === "ok" && entry.url) {
      announce((kind && LOADED_LABELS[kind]) || "Mídia carregada.", {
        politeness: "polite",
      });
    }
    pumpMedia();
    // Só o balão da mídia muda: a rolagem e o que se digita ficam como estão.
    repaintMedia(key);
  }

  function repaintMedia(key: string) {
    for (const slot of body.querySelectorAll<HTMLElement>(".pn-media-slot"))
      if (slot.getAttribute("data-media-key") === key) mediaSlots.get(slot)?.();
  }

  /**
   * A mídia dentro do balão, sempre com alguma coisa à vista: a mídia pronta, ou o rótulo com o
   * estado (carregar, carregando, falhou e tentar de novo). Foto, figurinha e áudio carregam ao
   * aparecer na tela; vídeo e documento, só com o clique.
   */
  function mediaSlot(o: {
    key: string;
    kind: string;
    label: string;
    caption: string;
    load: () => Promise<AskResult<PanelMedia | boolean>>;
  }): HTMLElement {
    const statusSlot = liveBannerSlot({
      class: "pn-media-status",
      hideWhenEmpty: true,
    });
    const slot = h(
      "div",
      {
        class: "pn-media-slot",
        "data-media-key": o.key,
      },
      statusSlot.el,
    );
    const doc = o.kind === "document";
    const request = (userInitiated: boolean) => {
      if (userInitiated) {
        statusSlot.clear();
      }
      if (st.media.get(o.key)?.state !== "loading") st.media.delete(o.key);
      queueMedia(o.key, o.load, userInitiated, o.kind);
      paint(false);
      pumpMedia();
    };
    const button = (text: string) =>
      actionButton(text, () => request(true), "plain", undefined, false);
    const clearSlotContent = () => {
      for (const child of Array.from(slot.childNodes)) {
        if (child !== statusSlot.el) slot.removeChild(child);
      }
    };
    const paint = (initial = false) => {
      const entry = st.media.get(o.key);
      const loading = entry?.state === "loading";
      const anchoredOnSlot = document.activeElement === slot;
      if (loading) {
        slot.setAttribute("aria-busy", "true");
        slot.setAttribute("tabindex", "-1");
      } else {
        slot.removeAttribute("aria-busy");
        slot.removeAttribute("tabindex");
      }

      preserveFocusAroundRedraw(
        slot,
        () => {
          clearSlotContent();
          if (entry?.state === "ok" && !doc) {
            const node = mediaNode(o.key, o.kind);
            if (node) slot.append(node);
            if (o.caption)
              slot.append(h("div", { class: "pn-caption", text: o.caption }));
            statusSlot.clear();
            return;
          }
          if (o.label)
            slot.append(h("div", { class: "pn-wtext", text: o.label }));
          // A transcrição de um áudio aparece mesmo antes de o player carregar.
          const heard =
            o.kind === "audio" || o.kind === "voice" ? o.caption : "";
          if (heard && heard !== o.label)
            slot.append(h("div", { class: "pn-caption", text: heard }));
          if (loading) {
            statusSlot.show(doc ? "Salvando…" : "Carregando…", {
              politeness: "polite",
              class: "pn-media-status",
              silent: initial || !entry.userInitiated,
            });
          } else if (entry?.state === "fail") {
            statusSlot.show(
              entry.error ??
                "Não consegui carregar. A mídia pode ter expirado no WhatsApp.",
              {
                politeness: "assertive",
                class: "pn-media-status is-error",
                silent: initial || !entry.userInitiated,
              },
            );
            slot.append(button("Tentar de novo"));
          } else if (doc) {
            if (entry) {
              statusSlot.show("Salvo.", {
                politeness: "polite",
                class: "pn-media-status",
                silent: initial || !entry.userInitiated,
              });
            } else {
              statusSlot.clear();
            }
            slot.append(button("Salvar como"));
          } else {
            statusSlot.clear();
            slot.append(button(LOAD_LABELS[o.kind] ?? "Carregar"));
            if (autoMedia(o.kind)) whenVisible(slot, () => request(false));
          }
        },
        { fallback: slot },
      );

      if (anchoredOnSlot && !loading) {
        const next = getFocusable(slot)[0];
        if (next && typeof next.focus === "function") {
          next.focus();
        } else if (entry?.state === "ok" && !doc) {
          slot.setAttribute("tabindex", "-1");
          slot.focus();
        }
      }
    };
    mediaSlots.set(slot, () => paint(false));
    paint(true);
    return slot;
  }

  /** Pede a mídia quando o balão aparece na tela (sem IntersectionObserver, fica o botão). */
  function whenVisible(el: HTMLElement, run: () => void) {
    const Observer = globalThis.IntersectionObserver;
    if (!Observer) return;
    mediaObserver ??= new Observer((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting || e.target.isConnected === false) continue;
        mediaObserver?.unobserve(e.target);
        visibleRuns.get(e.target)?.();
      }
    });
    visibleRuns.set(el, run);
    mediaObserver.observe(el);
  }

  /** Todas as conversas do WhatsApp (até 100): lidas ao abrir a aba Conversas e a cada leitura de fundo nela. */
  async function loadChats() {
    if (!shown || area !== "whatsapp") return;
    const mine = st;
    const r = await PainelBridge.waChats();
    if (
      !shown ||
      st !== mine ||
      area !== "whatsapp" ||
      !r.ok ||
      !isChatList(r.value)
    )
      return;
    const key = JSON.stringify(
      r.value.map((c) => [
        c.id,
        c.name,
        c.unread,
        c.lastActivity,
        c.last?.id ?? null,
      ]),
    );
    const same = st.chats !== null && key === st.chatsKey;
    st.chats = r.value;
    st.chatsKey = key;
    if (same) return;
    withRows(keepSelection);
    if (area === "whatsapp") {
      if (typing()) st.waDirty = true;
      else draw();
    }
  }

  /** As conversas silenciadas (o "Silenciadas" no fim da lista): lidas ao abrir a aba Conversas e ao silenciar ou reativar. */
  async function loadIgnored() {
    const mine = st;
    const r = await Bridge.whatsappIgnored();
    if (!shown || st !== mine) return;
    // Sem resposta (null ou fora do formato): a lista fica vazia, nada quebra.
    const next = Array.isArray(r)
      ? r
          .filter((x) => typeof x?.id === "string")
          .map((x) => ({
            id: x.id,
            name: typeof x.name === "string" ? x.name : x.id,
          }))
      : [];
    if (JSON.stringify(next) === JSON.stringify(st.ignored)) return;
    st.ignored = next;
    if (area === "whatsapp") {
      if (typing()) st.waDirty = true;
      else draw();
    }
  }

  /** As cotas do OpenUsage: leitura avulsa na abertura ou ao clicar em Tentar novamente (nunca no timer). */
  async function loadOpenUsage() {
    const mine = st;
    const seq = ++openusageSeq;
    // Sem resposta do Rust, a coluna de cotas diz "indisponível" (nunca fica lendo, nunca mostra 0 %).
    const openusage = await Bridge.openusageCotas().catch(
      (): CotasOpenUsage => ({ estado: "indisponivel", contas: [] }),
    );
    if (!shown || st !== mine || seq !== openusageSeq) return;
    st.openusage = openusage;
    if (area === "agentes" && !typing()) draw();
  }

  function retryOpenUsage() {
    st.openusage = null;
    if (area === "agentes") draw();
    void loadOpenUsage();
  }

  /** Os tokens de hoje e o histórico de sessões: lidos só na leitura de quando o painel abre (nunca no timer). */
  async function loadAgentsToday() {
    const mine = st;
    void loadOpenUsage();
    const [, snapshot] = await Promise.all([
      UsoHoje.load().catch(() => false),
      Bridge.agentUsageRead().catch(() => null),
    ]);
    if (!shown || st !== mine) return;
    st.todayUsage = UsoHoje.today;
    st.history = snapshot?.sourceAvailable ? snapshot.history : null;
    if ((area === "agentes" || area === "dia") && !typing()) draw();
  }

  /** O chat (jid) da conversa ao vivo escolhida, ou null quando é um cartão do quadro ou nada. */
  function selectedLiveChat(): string | null {
    return st.waSelected?.startsWith(LIVE_PREFIX)
      ? st.waSelected.slice(LIVE_PREFIX.length)
      : null;
  }

  function resetLive() {
    st.liveThread = null;
    st.liveKey = "";
    st.genError = "";
    st.generating = false;
  }

  /** As linhas ao vivo da lista (sem as que têm cartão no quadro), da mais recente para a mais antiga. */
  function liveRows(): PanelChatRow[] {
    const known = new Set(
      whatsappCards(currentBoard()).map((c) =>
        c.title.trim().toLocaleLowerCase("pt-BR"),
      ),
    );
    const view = WhatsApp.view;
    const base = st.chats ?? [];
    const merged = st.chats
      ? view.on
        ? mergeLive(base, view.conversations)
        : base
      : rowsFromView(liveWa());
    return sortChats(
      merged.filter(
        (r) => !known.has(r.name.trim().toLocaleLowerCase("pt-BR")),
      ),
    );
  }

  /** As não lidas do Meu dia: as que o Rust aponta (valem com o "não perturbe"), senão as da lista. */
  function diaChats(): PanelChatRow[] {
    const view = WhatsApp.view;
    return view.on && view.pending
      ? view.pending.map((c) => ({ ...c, last: null }))
      : liveRows();
  }

  /** A conversa ao vivo aberta: o que o gateway devolveu juntado com o que o cartão pequeno já recebeu (o webhook chega antes da próxima leitura). */
  function liveConv(): PanelConversation | null {
    const chat = selectedLiveChat();
    if (chat === null) return null;
    const fromView = WhatsApp.view.conversations.find((c) => c.id === chat);
    const read =
      st.liveThread && st.liveThread.id === chat ? st.liveThread : null;
    if (read && fromView)
      return {
        ...read,
        messages: mergeMessages(
          read.messages,
          fromView.messages,
          LIVE_MESSAGES,
        ),
      };
    if (read) return read;
    return fromView ? asConversation(fromView) : null;
  }

  /** Lê de novo a conversa ao vivo aberta (o que chegou e o que o dono mandou pelo celular). */
  async function loadLive() {
    const chat = selectedLiveChat();
    if (!shown || area !== "whatsapp" || chat === null) return;
    const mine = st;
    const seq = ++liveSeq;
    const r = await PainelBridge.waConversation(chat);
    if (
      !shown ||
      st !== mine ||
      area !== "whatsapp" ||
      selectedLiveChat() !== chat ||
      !r.ok ||
      !isConversation(r.value) ||
      seq < liveApplied
    )
      return;
    liveApplied = seq;
    const key = JSON.stringify(
      r.value.messages.map((m) => [m.id, m.text, m.date, m.media.kind]),
    );
    const same =
      st.liveThread !== null && st.liveThread.id === chat && key === st.liveKey;
    st.liveThread = r.value;
    st.liveKey = key;
    if (same) return;
    loadLiveMedia(chat, r.value);
    if (typing()) st.waDirty = true;
    else draw();
  }

  /** O timer de 5 s só roda com o painel à mostra, na aba Conversas e com uma conversa ao vivo escolhida. */
  function syncLiveTimer() {
    const want = shown && area === "whatsapp" && selectedLiveChat() !== null;
    if (want && liveTimer === null)
      liveTimer = window.setInterval(() => void loadLive(), LIVE_CHAT_MS);
    if (!want && liveTimer !== null) {
      window.clearInterval(liveTimer);
      liveTimer = null;
    }
  }

  async function loadMailBody() {
    if (!shown || area !== "email" || st.mailBody.status === "ready") return;
    const card = mailCards(currentBoard()).find(
      (c) => c.id === st.mailSelected,
    );
    if (!card) return loadLiveMailBody();
    if (st.mailFailed === card.id) return;
    const r = await PainelBridge.mailDetail(card);
    if (!shown || st.mailSelected !== card.id) return;
    if (r.ok) {
      if (r.value) {
        st.mailBody = paneReady(r.value);
        st.mailFailed = null;
      } else {
        st.mailBody = paneLoading();
      }
    } else {
      st.mailBody = paneError(r.error);
      st.mailFailed = card.id;
    }
    if (area === "email" && !typing()) draw();
  }

  /** O corpo de um e-mail não lido que ainda não está no quadro (vem direto da caixa ou da triagem). */
  async function loadLiveMailBody() {
    const m =
      liveMail().find((x) => mailLiveId(x) === st.mailSelected) ??
      st.triage?.items.find((x) => mailLiveId(x.message) === st.mailSelected)
        ?.message;
    if (!m) return;
    const liveId = mailLiveId(m);
    if (st.mailFailed === liveId) return;
    const r = await MailBridge.detail(m);
    if (!shown || st.mailSelected !== liveId) return;
    if (r) {
      st.mailBody = paneReady(r);
      st.mailFailed = null;
    } else {
      st.mailBody = paneError("Não foi possível ler este e-mail.");
      st.mailFailed = liveId;
    }
    if (area === "email" && !typing()) draw();
  }

  function retryMailBody() {
    st.mailFailed = null;
    st.mailBody = paneLoading();
    draw();
    void loadMailBody();
  }

  // ── O que a pílula conta e o quadro ainda não tem ──

  function liveWa(): WaConversation[] {
    return liveChats(WhatsApp.view, whatsappCards(currentBoard()));
  }

  function liveMail(): MailMessage[] {
    return unreadMails(
      State.integrations[MAIL_ID]?.data as Partial<MailCardData> | undefined,
      mailCards(currentBoard()),
    ).filter((m) => !st.deletedLive.has(mailLiveId(m)));
  }

  function mailLiveId(m: MailMessage): string {
    return LIVE_PREFIX + messageId(m);
  }

  function startTimer() {
    if (timer === null)
      timer = window.setInterval(() => void refresh(), REFRESH_MS);
  }

  function stopTimer() {
    if (timer !== null) window.clearInterval(timer);
    timer = null;
  }

  // ── As sessões dos agentes (vêm do estado da ilha, sem timer) ──

  function currentRows(): AgentRow[] {
    return sortRows(
      agentRows(State.tasks, State.pendingApproval, State.approvalQueue),
    );
  }

  /** O pedido de permissão da sessão, se for o que está à mostra na ilha agora. */
  function currentRequest(row: AgentRow): ApprovalInfo | null {
    const req = State.pendingApproval;
    return req && req.pillId === row.id ? req : null;
  }

  function task(id: string): AgentTask | undefined {
    return State.tasks.find((x) => x.id === id);
  }

  // ── Desenho ──

  function setFlash(
    text: string,
    undo: (() => void) | null = null,
    undoLabel = "Restaurar",
  ) {
    st.flashText = text;
    st.flashUndo = undo;
    st.flashUndoLabel = undoLabel;
    drawFlash();
  }

  function drawFlash() {
    if (!st.flashText) {
      flash.clear();
      return;
    }
    const extra: (HTMLElement | string)[] = [];
    if (st.flashUndo) {
      const undo = st.flashUndo;
      extra.push(
        h("button", {
          type: "button",
          class: "pn-btn plain",
          text: st.flashUndoLabel,
          onclick: () => undo(),
        }),
      );
    }
    // MailCraft fechado: um clique abre. Aberto sem `--control`, só lê: um clique reabre com o canal.
    const closed = st.flashText.includes("falar com o MailCraft");
    if (
      closed ||
      st.flashText.includes("canal de controle") ||
      st.flashText.includes("--control") ||
      st.restarting
    ) {
      const fix = actionButton(
        closed
          ? st.restarting
            ? "Abrindo…"
            : "Abrir MailCraft"
          : st.restarting
            ? "Reiniciando…"
            : "Reiniciar MailCraft com controle",
        () => void restartMailCraft(closed),
        "primary",
        undefined,
        st.restarting,
      );
      extra.push(" ", fix);
    }
    flash.show(st.flashText, {
      children: extra.length > 0 ? extra : undefined,
    });
  }

  async function restartMailCraft(closed: boolean) {
    if (st.restarting) return;
    st.restarting = true;
    drawFlash();
    let failure = "";
    try {
      await (closed
        ? MailBridge.openMailCraft(true)
        : MailBridge.restartMailCraft());
    } catch (err) {
      failure = userErrorText(
        err,
        closed
          ? "Não foi possível abrir o MailCraft."
          : "Não foi possível reiniciar o MailCraft.",
        {
          context: "painel.restartMailCraft",
        },
      );
    }
    if (!shown) return;
    st.restarting = false;
    if (failure) return setFlash(failure);
    setFlash(
      closed
        ? "MailCraft aberto. Tente de novo."
        : "MailCraft reaberto com controle. Já dá para excluir.",
    );
    await refresh();
  }

  function agentMoodCounts(): { needing: number; working: number } {
    const rows = roundRows ?? currentRows();
    return {
      needing: rows.filter((r) => r.mood === "needs").length,
      working: rows.filter((r) => r.mood === "working").length,
    };
  }

  function currentHojeCounts(): HojeCounts {
    const waiting = whatsappCards(currentBoard()).filter(
      (c) => c.column === "precisa",
    ).length;
    const unreadChats = liveRows().filter((r) => r.unread > 0).length;
    const tasksToday = contadorTarefas(paneData(st.tasks), todayIsoLocal());
    const { needing, working } = agentMoodCounts();
    return hojeCounts(
      waiting,
      unreadChats,
      liveMail().length,
      needing,
      tasksToday,
      working,
    );
  }

  function currentGithubPending(): number {
    const ghConn = githubConnection(State.integrations["integration_github"]);
    return githubAttentionCount(
      ghConn.kind === "ready" ? ghConn.pulse : null,
      st.proposals,
    );
  }

  /** Os contadores de cada aba (conversas esperando, e-mails não lidos, agentes aguardando/trabalhando, GitHub pendente, tarefas de hoje). */
  function tabCounts(): Partial<
    Record<PainelArea, { n: number; label: string; ariaLabel?: string }>
  > {
    const counts = currentHojeCounts();
    const { needing, working } = agentMoodCounts();
    const ghPending = currentGithubPending();
    return {
      whatsapp: { n: counts.conversas, label: t("Waiting conversations") },
      email: { n: counts.emails, label: t("Unread e-mails") },
      agentes: {
        n: counts.agentes,
        label: t("Agents waiting"),
        ariaLabel: agentsTabLabel(needing, working),
      },
      github: { n: ghPending, label: t("GitHub pending items") },
      dia: { n: counts.tarefas, label: t("Tasks today") },
    };
  }

  // A faixa é redesenhada a cada 20 s: quem está com o foco nela (teclado) continua com ele.
  function drawToday() {
    preserveFocusAroundRedraw(today, paintToday);
  }

  /**
   * A faixa Hoje (seção 1): o próximo compromisso com a contagem e "Entrar" quando tem link, e o clima,
   * numa linha só. Lê o que já está em IlhaInfo; não liga timer nenhum.
   */
  function paintToday() {
    clear(today);
    if (!shown) return;
    const now = Date.now();
    // Na aba Meu dia o compromisso já está em destaque em Agenda de hoje; omitimos aqui para não duplicar.
    const next = area === "dia" ? null : nextEvent(IlhaInfo.events, now);
    const line = h("div", { class: "pn-today-line" });
    if (next) {
      const link = next.link;
      const join = link
        ? actionButton(t("Join"), () => void IlhaBridge.join(link))
        : null;
      join?.setAttribute("data-focus-key", "today:join");
      line.append(
        h(
          "div",
          { class: "pn-today-event" },
          h("span", { class: "pn-today-title", text: next.title }),
          h("span", {
            class: "pn-today-when",
            text: `${eventTime(next)} · ${countdown(next.startMs, now)}`,
          }),
          join,
        ),
      );
    }
    if (IlhaInfo.weatherOn && IlhaInfo.weather)
      line.append(
        h("span", {
          class: "pn-today-weather",
          text: weatherLine(IlhaInfo.weather, now),
        }),
      );
    // O chat do Lumen, de qualquer aba: abre dentro do painel.
    const ask = actionButton(
      t("Ask Lumen"),
      openChat,
      "plain",
      ICONS.bubbleRound,
    );
    ask.classList.add("pn-ask");
    ask.setAttribute("data-focus-key", "today:ask");
    ask.setAttribute("aria-label", t("Ask Lumen"));
    ask.setAttribute("aria-haspopup", "dialog");
    ask.setAttribute("aria-expanded", chatOpen ? "true" : "false");
    ask.title = t("Ask Lumen");
    line.append(ask);
    today.append(line);
  }

  function drawTabs() {
    clear(tabs);
    clear(tabDescriptions);
    const counts = shown ? tabCounts() : {};
    if (shown)
      st.badgeSignature = headerBadgeSignature(
        currentHojeCounts(),
        currentGithubPending(),
      );
    const items: TabItem<PainelArea>[] = [];
    for (const a of AREAS) {
      const count = counts[a];
      const name = AREA_NAMES[a]();
      // O contador mora na própria aba (antes era uma fileira à parte): zerado, some.
      const badge =
        count && count.n > 0
          ? h("span", { class: "pn-tab-badge", text: String(count.n) })
          : null;
      const countText =
        badge && count
          ? count.ariaLabel || `${count.n} ${count.label}`
          : undefined;
      const { el: tab } = badgedControl({
        attrs: {
          class: a === area ? "pn-tab on" : "pn-tab",
          title: countText,
          onclick: () => select(a),
        },
        label: name,
        badge,
        description: countText,
        descriptionContainer: tabDescriptions,
        idPrefix: "pn-tab-desc",
      });
      tabs.append(tab);
      items.push({ key: a, tab, id: `pn-tab-${a}` });
    }
    wireTablist<PainelArea>({
      tablist: tabs,
      tabs: items,
      panel: body,
      panelId: "pn-body",
      label: t("Big panel tabs"),
      active: area,
      onSelect: (next) => select(next),
      focusAfterSelect: focusTab,
    });
  }

  function focusTab() {
    (tabs.querySelector(".pn-tab.on") as HTMLElement | null)?.focus();
  }

  function pillRole(
    x: AgentTask,
    rows: AgentRow[],
  ): "nav" | "idle-agent" | "media" | "info" {
    if (x.id === MAIL_ID || x.id === WHATSAPP_ID || x.id === GITHUB_ID)
      return "nav";
    if (MEDIA_PILL_IDS.has(x.id)) return "media";
    if (x.source === "agent" || x.source === "claudeCode") {
      return rows.some((r) => r.id === x.id) ? "nav" : "idle-agent";
    }
    return "info";
  }

  /** As pílulas do canto: as mesmas da ilha mais o agente focado quando ativo, até 4; o clique leva para a aba delas. */
  function drawPills() {
    const focused = State.tasks.find((x) => x.id === State.focusId) ?? null;
    const focusedActive =
      focused !== null &&
      focused.source !== "n8n" &&
      (focused.state !== "idle" ||
        focused.steps.length > 0 ||
        !!focused.sessionId ||
        !!focused.finalLine ||
        State.pendingApproval?.pillId === focused.id ||
        State.approvalQueue.some((q) => q.pillId === focused.id));
    const tasks = focusedActive
      ? [...State.otherTasks.slice(0, 3), focused]
      : State.otherTasks.slice(0, 4);
    const rows = roundRows ?? currentRows();
    const key = tasks
      .map(
        (x) =>
          `${x.id}:${x.color}:${x.pillBadge ?? ""}:${x.id === State.focusId ? "1" : "0"}:${x.state}:${pillRole(x, rows)}`,
      )
      .join("|");
    if (key === st.pillsKey) return;
    st.pillsKey = key;
    clear(pills);
    for (const x of tasks) {
      const role = pillRole(x, rows);
      const pill = buildPill(x, () => pickPill(x));
      if (x.id === State.focusId) pill.classList.add("focused");
      if (role === "idle-agent") {
        pill.classList.add("pn-pill-idle");
        pill.setAttribute("aria-label", `${x.name} — Ocioso`);
        pill.title = `${x.name} — Ocioso`;
        pill.append(h("span", { class: "pn-pill-state", text: "Ocioso" }));
      } else if (role === "media" || role === "info") {
        pill.classList.add("pn-pill-info");
        pill.setAttribute("aria-disabled", "true");
        pill.setAttribute("aria-label", `${x.name} — Na ilha`);
        pill.title = `${x.name} é acompanhado pela ilha`;
        pill.append(h("span", { class: "pn-pill-state", text: "Na ilha" }));
      }
      pills.append(pill);
    }
    pruneMiniBots();
  }

  function pickPill(x: AgentTask) {
    if (x.id === MAIL_ID) return select("email");
    if (x.id === WHATSAPP_ID) return select("whatsapp");
    if (x.id === GITHUB_ID) return select("github");
    if (MEDIA_PILL_IDS.has(x.id)) {
      setFlash(`${x.name} é controlado pela ilha e não tem aba no painel.`);
      return;
    }
    const rows = currentRows();
    if (rows.some((r) => r.id === x.id)) {
      st.agentSelected = x.id;
      st.agentToday = false;
      select("agentes");
      return;
    }
    if (x.source === "agent" || x.source === "claudeCode") {
      st.agentSelected = null;
      st.agentToday = true;
      select("agentes");
      setFlash(`${x.name} está ocioso no momento.`);
      return;
    }
    setFlash(`${x.name} é acompanhado pela ilha.`);
  }

  function empty(text: string): HTMLElement {
    return h("div", { class: "pn-empty", text });
  }

  function listRow(
    selected: boolean,
    onclick: () => void,
    ...children: (HTMLElement | null)[]
  ): HTMLElement {
    const text = h("div", { class: "pn-row-text" });
    for (const c of children) if (c) text.append(c);
    return h(
      "button",
      {
        type: "button",
        class: selected ? "pn-row on" : "pn-row",
        "aria-current": selected ? "true" : undefined,
        onclick,
      },
      h("span", { class: "pn-dot" }),
      text,
    );
  }

  function pane(
    title: string,
    iconPath: string | null,
    ...children: (HTMLElement | null)[]
  ): HTMLElement {
    const el = h(
      "aside",
      { class: "pn-pane pn-list", "aria-label": title },
      paneHead(title, iconPath),
    );
    for (const c of children) if (c) el.append(c);
    return el;
  }

  function split(list: HTMLElement, detail: HTMLElement): HTMLElement {
    return h("div", { class: "pn-split" }, list, detail);
  }

  function actionButton(
    label: string,
    run: () => void,
    kind: "primary" | "plain" | "danger" = "plain",
    icon?: string,
    disabled = false,
    ariaLabel?: string,
  ): HTMLButtonElement {
    const b = h(
      "button",
      {
        type: "button",
        class: `pn-btn ${kind}`,
        "aria-label": ariaLabel,
        onclick: run,
      },
      icon ? svg(icon, 16, { stroke: 1.8 }) : null,
      h("span", { text: label }),
    );
    b.disabled = disabled;
    return b;
  }

  /** "Excluir" age no primeiro clique: a mensagem vai para Excluídos e o aviso traz o "Restaurar". */
  function deleteButton(
    run: () => void,
    ariaLabel?: string,
  ): HTMLButtonElement {
    return h(
      "button",
      {
        type: "button",
        class: "pn-btn danger",
        "aria-label": ariaLabel,
        onclick: run,
      },
      svg(PATHS.trash, 16, { stroke: 1.8 }),
      h("span", { text: t("Delete e-mail") }),
    ) as HTMLButtonElement;
  }

  // ── Conversas ──

  function messagesView(): HTMLElement {
    const list = scrollableRegion(
      h("div", { class: "pn-messages", "aria-live": "polite" }),
      "Mensagens da conversa",
    );
    if (st.waMessages.status === "loading") {
      resetBannerDedupe("painel-wa-messages-err", "assertive");
      list.append(empty(t("Loading…")));
      return list;
    }
    if (st.waMessages.status === "error") {
      list.append(
        paneErrorView({
          message: st.waMessages.message,
          onRetry: retryMessages,
          dedupeKey: "painel-wa-messages-err",
        }),
      );
      return list;
    }
    resetBannerDedupe("painel-wa-messages-err", "assertive");
    const messagesData = st.waMessages.data;
    if (messagesData.more)
      list.append(h("div", { class: "pn-more", text: messagesData.more }));
    for (const group of groupByDayAt(messagesData.messages, (m) => m.ts)) {
      list.append(
        h("div", { class: "pn-daysep" }, h("span", { text: group.label })),
      );
      for (const m of group.items) {
        const who = m.fromMe ? t("You") : m.from || "?";
        const card = whatsappCards(currentBoard()).find(
          (c) => c.id === st.waSelected,
        );
        // O rótulo "[imagem]" sozinho não repete o que já se vê.
        const bubble =
          card && m.media
            ? h(
                "div",
                { class: "pn-bubble pn-media-bubble" },
                mediaSlot({
                  key: `${card.id}/${m.id}`,
                  kind: m.media,
                  label: m.text,
                  caption: /^\[[^\]]+\]$/.test(m.text) ? "" : m.text,
                  load: () =>
                    m.media === "document"
                      ? PainelBridge.waSaveDocument({ card: card.id }, m.id)
                      : PainelBridge.waMedia(card, m.id),
                }),
              )
            : h("div", { class: "pn-bubble", text: m.text });
        list.append(
          h(
            "div",
            { class: m.fromMe ? "pn-msg me" : "pn-msg", title: who },
            bubble,
            h("div", { class: "pn-time", text: messageTime(m.ts) }),
          ),
        );
      }
    }
    return list;
  }

  /** O elemento da mídia já baixada (o mesmo nó a cada desenho, para a imagem não piscar). */
  function mediaNode(key: string, kind: string): HTMLElement | null {
    const entry = st.media.get(key);
    if (entry?.state !== "ok") return null;
    if (!entry.el) {
      if (kind === "video") {
        entry.el = h("video", {
          class: "pn-video",
          controls: true,
          preload: "metadata",
          src: entry.url,
          "aria-label": "Vídeo",
        });
      } else if (kind === "audio" || kind === "voice") {
        entry.el = h("audio", {
          class: "pn-audio",
          controls: true,
          preload: "none",
          src: entry.url,
          "aria-label": "Mensagem de áudio",
        });
      } else {
        const img = h("img", {
          class: "pn-photo",
          src: entry.url,
          alt: "Foto",
          decoding: "sync",
        });
        const btn = h(
          "button",
          {
            type: "button",
            class: "pn-photo-btn",
            "aria-label": "Foto",
            onclick: () => openZoom(key, btn),
          },
          img,
        );
        img.addEventListener("click", (e) => {
          e.stopPropagation();
          openZoom(key, btn);
        });
        entry.el = btn;
      }
    }
    return entry.el;
  }

  function finishZoomClose(restoreFocus: boolean) {
    st.zoomKey = null;
    clear(zoomDialog);
    zoomDialog.remove();
    const target = zoomTrigger;
    zoomTrigger = null;
    if (
      restoreFocus &&
      target &&
      target.isConnected !== false &&
      typeof target.focus === "function"
    ) {
      target.focus();
    }
  }

  function closeZoom(restoreFocus = true) {
    if (!zoomDialog.open && !st.zoomKey && !zoomDialog.parentNode) return;
    if (!restoreFocus) zoomTrigger = null;
    if (typeof zoomDialog.close === "function" && zoomDialog.open) {
      zoomDialog.close();
    } else {
      zoomDialog.removeAttribute("open");
      finishZoomClose(restoreFocus);
    }
  }

  /** A foto em tamanho maior em <dialog> nativo: foco no botão fechar, Esc fecha só a foto. */
  function openZoom(key: string, trigger?: HTMLElement | null) {
    const entry = st.media.get(key);
    if (entry?.state !== "ok") return;
    zoomTrigger = trigger ?? (document.activeElement as HTMLElement | null);
    st.zoomKey = key;
    clear(zoomDialog);
    const closeBtn = h(
      "button",
      {
        type: "button",
        class: "pn-zoom-close",
        "aria-label": t("Close"),
        title: t("Close"),
        onclick: (e: Event) => {
          e.stopPropagation();
          closeZoom(true);
        },
      },
      svg(ICONS.xmark, 16),
    );
    zoomDialog.append(
      closeBtn,
      h("img", { class: "pn-zoom-img", src: entry.url, alt: "Foto" }),
    );
    if (!zoomDialog.parentNode) pn.append(zoomDialog);
    if (typeof zoomDialog.showModal === "function") {
      if (!zoomDialog.open) zoomDialog.showModal();
    } else {
      zoomDialog.setAttribute("open", "");
    }
    closeBtn.focus();
  }

  zoomDialog.addEventListener("click", () => closeZoom(true));
  zoomDialog.addEventListener("close", () => finishZoomClose(true));

  /** O texto de uma mensagem ao vivo quando a mídia não aparece: o rótulo e o que o acompanha. */
  function liveText(m: WaMessage): string {
    const { label, value } = previewParts(m);
    return label === null ? value : value ? `${t(label)} · ${value}` : t(label);
  }

  /**
   * A conversa ao vivo no estilo do WhatsApp: separador de data, bolhas à esquerda e à direita com a
   * hora dentro, o nome de quem escreveu nos grupos, a foto e o áudio dentro da bolha (as mais
   * recentes; o resto fica como rótulo).
   */
  function liveMessagesView(conv: PanelConversation): HTMLElement {
    const list = scrollableRegion(
      h("div", { class: "pn-messages pn-wa", "aria-live": "polite" }),
      "Mensagens do WhatsApp",
    );
    const messages = conv.messages.slice(-LIVE_MESSAGES);
    let index = 0;
    for (const group of groupByDay(messages)) {
      list.append(
        h("div", { class: "pn-daysep" }, h("span", { text: group.label })),
      );
      for (const m of group.messages) {
        const author = showsAuthor(messages, index++, conv.isGroup);
        const kind = liveMediaKind(m);
        const bubble = h("div", {
          class: kind ? "pn-wbubble pn-media-bubble" : "pn-wbubble",
        });
        if (author) {
          const name = h("div", {
            class: "pn-author",
            text: m.senderName || conv.name,
          });
          name.style.setProperty("--h", String(authorHue(m.sender)));
          bubble.append(name);
        }
        const text = liveText(m);
        if (kind)
          bubble.append(
            mediaSlot({
              key: liveMediaKey(conv.id, m.id),
              kind,
              label: text,
              caption: m.text,
              load: () =>
                kind === "document"
                  ? PainelBridge.waSaveDocument({ chat: conv.id }, m.id)
                  : PainelBridge.waLiveMedia(conv.id, m.id),
            }),
          );
        else if (text) bubble.append(h("div", { class: "pn-wtext", text }));
        bubble.append(h("div", { class: "pn-wtime", text: clock(m.date) }));
        list.append(
          h(
            "div",
            {
              class: m.fromMe ? "pn-wmsg me" : "pn-wmsg",
              title: m.fromMe ? t("You") : m.senderName || conv.name,
            },
            bubble,
          ),
        );
      }
    }
    return list;
  }

  function hydrateWaDrafts() {
    st.waReplies.clear();
    for (const [id, text] of Object.entries(
      waDraftStore.list<string>(WA_LIVE_DRAFT_PREFIX),
    )) {
      if (typeof text === "string" && text.trim()) {
        st.waReplies.set(id, text);
      }
    }
    st.waCardDrafts.clear();
    for (const [id, text] of Object.entries(
      waDraftStore.list<string>(WA_CARD_DRAFT_PREFIX),
    )) {
      if (typeof text === "string" && text.trim()) {
        st.waCardDrafts.set(id, text);
      }
    }
  }

  function liveDraft(chatId: string): string {
    return st.waReplies.get(chatId) ?? "";
  }

  function setLiveDraft(chatId: string, text: string, immediate = false) {
    if (!text.trim()) {
      st.waReplies.delete(chatId);
      waDraftStore.clear(WA_LIVE_DRAFT_PREFIX + chatId);
      return;
    }
    const mine = st;
    st.waReplies.set(chatId, text);
    if (immediate) {
      waDraftStore.save(WA_LIVE_DRAFT_PREFIX + chatId, text);
    } else {
      waDraftStore.schedule(WA_LIVE_DRAFT_PREFIX + chatId, () => {
        const cur = mine.waReplies.get(chatId);
        return cur?.trim() ? cur : null;
      });
    }
  }

  function clearLiveDraft(chatId: string) {
    st.waReplies.delete(chatId);
    waDraftStore.clear(WA_LIVE_DRAFT_PREFIX + chatId);
  }

  function setCardDraft(card: KanbanCard, text: string) {
    const base = shownDraft(card);
    if (!text.trim() || text === base) {
      st.waCardDrafts.delete(card.id);
      waDraftStore.clear(WA_CARD_DRAFT_PREFIX + card.id);
      return;
    }
    const mine = st;
    st.waCardDrafts.set(card.id, text);
    waDraftStore.schedule(WA_CARD_DRAFT_PREFIX + card.id, () => {
      const cur = mine.waCardDrafts.get(card.id);
      return cur?.trim() && cur !== base ? cur : null;
    });
  }

  function clearCardDraft(cardId: string) {
    st.waCardDrafts.delete(cardId);
    waDraftStore.clear(WA_CARD_DRAFT_PREFIX + cardId);
  }

  function draftView(card: KanbanCard): HTMLElement | null {
    const draft = shownDraft(card);
    if (draft === null) {
      const why = statusNote(card);
      return why ? h("div", { class: "pn-suggest note", text: why }) : null;
    }
    const current = st.waCardDrafts.get(card.id) ?? draft;
    const field = h("textarea", {
      class: "pn-draft",
      rows: 2,
      "aria-label": t("Suggested reply"),
      spellcheck: false,
    }) as HTMLTextAreaElement;
    field.value = current;
    const approve = actionButton(
      t("Approve"),
      () => void approveCard(card, field.value),
      "primary",
    );
    const sync = () => {
      setCardDraft(card, field.value);
      approve.disabled = !canApprove(card, field.value) || busy;
    };
    field.addEventListener("input", sync);
    field.addEventListener("blur", () => {
      waDraftStore.flush(WA_CARD_DRAFT_PREFIX + card.id);
    });
    approve.disabled = !canApprove(card, current) || busy;
    return h(
      "div",
      { class: "pn-suggest" },
      h(
        "div",
        { class: "pn-suggest-main" },
        h(
          "div",
          { class: "pn-suggest-title" },
          svg(PATHS.sparkle, 18, { fill: "currentColor" }),
          h("span", { text: t("Suggested reply") }),
        ),
        field,
      ),
      h(
        "div",
        { class: "pn-suggest-side" },
        approve,
        card.draftExpiresAt
          ? h("span", {
              class: "pn-small",
              text: expiresLabel(card.draftExpiresAt),
            })
          : null,
      ),
      h("div", { class: "pn-small pn-suggest-hint", text: approveHint() }),
    );
  }

  /** Abre (marca como lida) a conversa da ligação, ou fecha a que estava aberta. */
  function markOpen(chat: string | null) {
    if (waOpened === chat) return;
    if (waOpened) void Bridge.whatsappClose(waOpened);
    waOpened = chat;
    if (chat) void Bridge.whatsappOpen(chat);
  }

  /** "Enviar": o mesmo caminho do cartão da ilha; só com a ligação conectada e só pelo clique. */
  async function sendLive(conv: PanelConversation) {
    const text = liveDraft(conv.id);
    if (st.sendingLive || !canSendNow(text)) return;
    st.sendingLive = true;
    if (st.liveSendBtn) st.liveSendBtn.disabled = true;
    let sent: boolean | null;
    try {
      sent =
        (await sendReply(
          conv.id,
          text,
          () => shown && liveDraft(conv.id) === text,
          () => {
            clearLiveDraft(conv.id);
          },
        )) ?? null;
    } finally {
      st.sendingLive = false;
    }
    if (!shown) return;
    if (sent) {
      setFlash("");
    } else if (!WhatsApp.view.sendError) {
      setFlash("Não foi possível enviar a mensagem.");
    }
    draw();
  }

  function liveReplyView(conv: PanelConversation): HTMLElement {
    const connected = WhatsApp.view.link.state === "connected";
    const current = liveDraft(conv.id);
    const field = h("textarea", {
      class: "pn-draft",
      rows: 2,
      "aria-label": "Responder no WhatsApp",
      spellcheck: true,
    }) as HTMLTextAreaElement;
    field.value = current;
    const send = actionButton(
      "Enviar",
      () => void sendLive(conv),
      "primary",
      undefined,
      true,
    );
    st.liveSendBtn = send;
    // "Gerar resposta" só põe o texto no campo: o dono edita e clica em Enviar. Nada é enviado sozinho.
    const generate = actionButton(
      st.generating ? t("Generating…") : t("Generate reply"),
      () => void generateLive(conv),
      "plain",
      PATHS.sparkle,
      st.generating || conv.messages.length === 0,
    );
    const discard = h("button", {
      type: "button",
      class: "pn-draft-discard",
      text: t("Discard"),
      onclick: () => {
        clearLiveDraft(conv.id);
        draw();
        (
          body.querySelector(".pn-draft") as HTMLTextAreaElement | null
        )?.focus();
      },
    });
    const draftBar = h(
      "div",
      { class: "pn-draft-bar" },
      h("span", { class: "pn-draft-status", text: t("Draft saved") }),
      discard,
    );
    const box = h(
      "div",
      { class: "pn-suggest" },
      h("div", { class: "pn-suggest-main" }, field),
      h("div", { class: "pn-suggest-side" }, generate, send),
    );
    const updateControls = (text: string) => {
      if (text.trim().length > 0) {
        if (!draftBar.parentNode) box.prepend(draftBar);
      } else if (draftBar.parentNode) {
        draftBar.remove();
      }
      send.disabled =
        st.sendingLive || !connected || !canSend(text, WhatsApp.view.sending);
    };
    const sync = () => {
      setLiveDraft(conv.id, field.value);
      updateControls(field.value);
    };
    field.addEventListener("input", sync);
    // A mudança que chegou enquanto o dono digitava aparece quando ele sai do campo (a não ser que vá para outro controle do painel, que já redesenha).
    field.addEventListener("blur", (e) => {
      waDraftStore.flush(WA_LIVE_DRAFT_PREFIX + conv.id);
      const next = (e as FocusEvent).relatedTarget as Node | null;
      if (st.waDirty && shown && !(next && body.contains(next))) {
        keepSelection();
        draw();
      }
    });
    updateControls(current);
    const err = WhatsApp.view.sendError;
    const note = connected
      ? err
        ? sendErrorLabel(err)
        : null
      : whatsappLinkWarning(WhatsApp.view);
    if (!note) resetBannerDedupe("painel-wa-note");
    if (!st.genError) resetBannerDedupe("painel-wa-gen-err", "assertive");
    return h(
      "div",
      {},
      box,
      note
        ? connected
          ? alertBanner({
              class: "pn-error",
              text: note,
              dedupeKey: "painel-wa-note",
            })
          : statusBanner({
              class: "pn-small",
              text: note,
              dedupeKey: "painel-wa-note",
            })
        : null,
      st.genError
        ? alertBanner({
            class: "pn-error",
            text: st.genError,
            dedupeKey: "painel-wa-gen-err",
          })
        : null,
    );
  }

  /** "Gerar resposta": pede o texto ao modelo e o põe no campo; quem edita e envia é o dono. */
  async function generateLive(conv: PanelConversation) {
    if (st.generating) return;
    const mine = st;
    st.generating = true;
    st.genError = "";
    draw();
    const r = await PainelBridge.waGenerate(conv.id);
    if (!shown || st !== mine) return;
    st.generating = false;
    if (r.ok && typeof r.value === "string" && r.value.trim()) {
      setLiveDraft(conv.id, r.value, true);
    } else {
      st.genError = r.ok ? "O modelo não devolveu uma resposta." : r.error;
    }
    draw();
    if (!st.genError && selectedLiveChat() === conv.id)
      (body.querySelector(".pn-draft") as HTMLTextAreaElement | null)?.focus();
  }

  /** Uma linha da lista de conversas ao vivo: iniciais, nome, hora, prévia (ou rascunho) e a bolinha de não lidas. */
  function chatRow(r: PanelChatRow): HTMLElement {
    const on = LIVE_PREFIX + r.id === st.waSelected;
    const avatar = avatarOf(r.name, r.id, r.isGroup, r.id);
    const draft = liveDraft(r.id).trim().replace(/\s+/g, " ");
    const hasDraft = draft.length > 0;
    const line = r.last ? preview(r.last, r.isGroup) : "";
    const sub = hasDraft
      ? h(
          "div",
          { class: "pn-row-sub" },
          h("span", {
            class: "pn-chat-draft-prefix",
            text: `${t("Draft")}: `,
          }),
          draft,
        )
      : h("div", { class: "pn-row-sub", text: line });
    return h(
      "button",
      {
        type: "button",
        class: `pn-row pn-chat${on ? " on" : ""}${r.unread > 0 ? " unread" : ""}${hasDraft ? " has-draft" : ""}`,
        "aria-current": on ? "true" : undefined,
        "data-focus-key": `wa:chat:${r.id}`,
        onclick: () => pickLive(r),
      },
      avatar,
      h(
        "div",
        { class: "pn-row-text" },
        h(
          "div",
          { class: "pn-chat-top" },
          h("div", { class: "pn-row-title", text: r.name }),
          h("span", { class: "pn-chat-time", text: chatTime(r.lastActivity) }),
        ),
        h(
          "div",
          { class: "pn-chat-bottom" },
          sub,
          r.unread > 0
            ? h(
                "span",
                { class: "pn-badge" },
                r.unread > 99 ? "99+" : String(r.unread),
                h("span", {
                  class: "pn-sr",
                  text: r.unread === 1 ? " nova" : " novas",
                }),
              )
            : null,
        ),
      ),
    );
  }

  function pickLive(r: PanelChatRow) {
    waDraftStore.flush();
    st.waSelected = LIVE_PREFIX + r.id;
    st.waMessages = paneLoading();
    st.waIgnoreArmed = false;
    st.waSilenceOpen = false;
    st.scrollEnd = true;
    resetLive();
    markOpen(r.id);
    draw();
    void loadLive();
  }

  /** Um cabeçalho de seção da lista (o mesmo da aba GitHub): o título e a contagem. */
  function sectionHead(title: string, count: number): HTMLElement {
    return sectionHeading(title, count);
  }

  function registerAvatarNode(chat: string, el: HTMLElement) {
    let nodes = avatarNodes.get(chat);
    if (!nodes) {
      nodes = new Set();
      avatarNodes.set(chat, nodes);
    }
    nodes.add(el);
  }

  function applyAvatarImage(el: HTMLElement, url: string) {
    clear(el);
    el.append(h("img", { src: url, alt: "" }));
  }

  function queueAvatar(chat: string) {
    const key = `avatar:${chat}`;
    if (st.media.has(key)) return;
    st.media.set(key, { state: "loading", url: "", el: null });
    st.avatarQueue.push(() => void fetchAvatar(chat, key));
    pumpAvatars();
  }

  function pumpAvatars() {
    while (
      st.avatarActive < MAX_AVATAR_DOWNLOADS &&
      st.avatarQueue.length > 0
    ) {
      const next = st.avatarQueue.shift();
      if (!next) break;
      st.avatarActive++;
      next();
    }
  }

  async function fetchAvatar(chat: string, key: string) {
    const mine = st;
    try {
      const r = await PainelBridge.waAvatar(chat);
      if (!shown || st !== mine || mine.media.get(key)?.state !== "loading") {
        return;
      }
      if (!r.ok || !r.value?.base64) {
        mine.media.set(key, { state: "fail", url: "", el: null });
        return;
      }
      let url: string;
      try {
        url = mediaUrl(r.value);
      } catch {
        mine.media.set(key, { state: "fail", url: "", el: null });
        return;
      }
      mine.media.set(key, { state: "ok", url, el: null });
      const nodes = avatarNodes.get(chat);
      if (nodes) {
        for (const node of nodes) {
          if (node.isConnected === false || !node.parentNode) {
            nodes.delete(node);
            continue;
          }
          applyAvatarImage(node, url);
        }
        if (nodes.size === 0) avatarNodes.delete(chat);
      }
    } catch {
      if (shown && st === mine && mine.media.get(key)?.state === "loading") {
        mine.media.set(key, { state: "fail", url: "", el: null });
      }
    } finally {
      if (st === mine) {
        mine.avatarActive = Math.max(0, mine.avatarActive - 1);
        if (shown) pumpAvatars();
      }
    }
  }

  /** A foto de perfil por cima das iniciais; pedida uma vez quando aparece, e sem foto elas ficam. */
  function paintAvatar(el: HTMLElement, chat: string) {
    registerAvatarNode(chat, el);
    const key = `avatar:${chat}`;
    const entry = st.media.get(key);
    if (entry?.state === "ok") {
      applyAvatarImage(el, entry.url);
    }
    if (entry) return;
    if (globalThis.IntersectionObserver) {
      whenVisible(el, () => queueAvatar(chat));
    } else {
      queueAvatar(chat);
    }
  }

  /** O avatar de uma pessoa: as iniciais na cor de quem é (a mesma cor em toda a ilha). */
  function avatarOf(
    name: string,
    key: string,
    group = false,
    chat?: string,
  ): HTMLElement {
    const avatar = h("span", {
      class: group ? "pn-avatar group" : "pn-avatar",
      text: initials(name),
      "aria-hidden": "true",
    });
    avatar.style.setProperty("--h", String(authorHue(key)));
    if (chat) {
      avatar.setAttribute("data-avatar", chat);
      paintAvatar(avatar, chat);
    }
    return avatar;
  }

  /** O cabeçalho da conversa aberta: o avatar, o nome e a hora da última mensagem. */
  function chatHead(
    name: string,
    key: string,
    last: number,
    chat?: string,
    group = false,
  ): HTMLElement {
    return h(
      "div",
      { class: "pn-chat-head" },
      avatarOf(name, key, group, chat),
      h(
        "div",
        { class: "pn-chat-head-text" },
        h("h2", { class: "pn-title", text: name }),
        last
          ? h("div", {
              class: "pn-small",
              text: t("Last message at {time}", { time: clock(last) }),
            })
          : null,
      ),
    );
  }

  /** Um cartão aberto do quadro na lista: avatar, nome, hora, o resumo e "Rascunho pronto" quando já há resposta. */
  function cardRow(c: KanbanCard): HTMLElement {
    const ready = shownDraft(c) !== null;
    const on = c.id === st.waSelected;
    return h(
      "button",
      {
        type: "button",
        class: on ? "pn-row pn-chat on" : "pn-row pn-chat",
        "aria-current": on ? "true" : undefined,
        "data-focus-key": `wa:card:${c.id}`,
        onclick: () => pickCard(c),
      },
      avatarOf(c.title, c.id, c.group),
      h(
        "div",
        { class: "pn-row-text" },
        h(
          "div",
          { class: "pn-chat-top" },
          h("div", { class: "pn-row-title", text: c.title }),
          h("span", { class: "pn-chat-time", text: chatTime(c.lastTs) }),
        ),
        h(
          "div",
          { class: "pn-chat-bottom" },
          h("div", {
            class: "pn-row-sub",
            text: c.summary ? c.summary : lastLabel(c.lastTs),
          }),
        ),
        ready
          ? h(
              "div",
              { class: "pn-chat-meta" },
              h("span", { class: "pn-tag rascunho", text: t("Draft ready") }),
            )
          : null,
      ),
    );
  }

  function pickCard(c: KanbanCard) {
    waDraftStore.flush();
    st.waSelected = c.id;
    st.scrollEnd = true;
    st.waMessages = paneLoading();
    st.messagesKey = "";
    st.waIgnoreArmed = false;
    st.waSilenceOpen = false;
    resetLive();
    markOpen(null);
    draw();
    void loadMessages();
  }

  /** Sem conversa escolhida (ou sem WhatsApp): o estado da ligação em palavras, e o botão para os ajustes. */
  function waState(): HTMLElement {
    const note =
      whatsappNote(currentBoard()) ??
      whatsappLinkWarning(WhatsApp.view) ??
      t("Choose a conversation.");
    return h(
      "div",
      { class: "pn-state" },
      h("div", { class: "pn-state-text", text: note }),
      h(
        "div",
        { class: "pn-actions" },
        actionButton(
          t("Open WhatsApp settings"),
          () => void Bridge.openSettingsWindow("integrations"),
          "primary",
        ),
      ),
    );
  }

  /** Os não lidos de todas as conversas: a lista do gateway quando já chegou, senão a visão da ilha. */
  function unreadTotal(): number {
    if (st.chats !== null)
      return st.chats.reduce((n, c) => n + Math.max(0, c.unread), 0);
    return WhatsApp.view.unread;
  }

  /**
   * "Marcar todas como lidas no Lumen" (a mesma opção da ilha): zera os não lidos da caixa do Lumen e
   * nada é enviado ao WhatsApp. Dois cliques, como em "Silenciar conversa": o primeiro pede a confirmação.
   */
  function readAllBar(): HTMLElement | null {
    if (unreadTotal() <= 0) return null;
    const label = (armed: boolean) =>
      armed ? t("Confirm: mark all as read") : t("Mark all as read in Lumen");
    const text = h("span", { text: label(st.waReadAllArmed) });
    const button = h(
      "button",
      {
        type: "button",
        class: "pn-btn plain pn-wa-read-all",
        onclick: () => {
          if (!st.waReadAllArmed) {
            st.waReadAllArmed = true;
            text.textContent = label(true);
            return;
          }
          st.waReadAllArmed = false;
          void markAllChatsRead();
        },
      },
      text,
    );
    return h("div", { class: "pn-wa-read-all-row" }, button);
  }

  /** Zera os não lidos na caixa do Lumen (o comando da ilha); depois relê as conversas e o quadro. */
  async function markAllChatsRead() {
    if (!shown) return;
    let ok = true;
    try {
      await Bridge.whatsappMarkAllRead();
    } catch {
      ok = false;
    }
    if (!shown) return;
    setFlash(
      ok
        ? t("Messages marked as read in Lumen.")
        : t("Could not mark as read. Try again."),
    );
    await Promise.all([loadChats(), loadBoard()]);
    if (shown && area === "whatsapp") draw();
  }

  /** "Não perturbe" da aba Conversas, sempre à vista: ligado, mostra até quando e o Desligar; desligado, abre as durações. */
  function dndBar(): HTMLElement {
    const until = silenceLabel(WhatsApp.view.silencedUntil, Date.now());
    if (until !== null) {
      return h(
        "div",
        { class: "pn-wa-dnd on" },
        h(
          "div",
          { class: "pn-wa-dnd-head" },
          h("span", { class: "pn-wa-dnd-title", text: "Não perturbe" }),
          h("span", { class: "pn-wa-dnd-label", text: until }),
          actionButton("Desligar", () => {
            void Bridge.whatsappSetSilence(0);
            setFlash("Não perturbe desligado.");
          }),
        ),
      );
    }
    const options = h("div", {
      class: "pn-wa-dnd-options",
      style: st.waDndOpen ? "" : "display:none",
    });
    const toggle = actionButton("Não perturbe", () => {
      st.waDndOpen = !st.waDndOpen;
      options.style.display = st.waDndOpen ? "" : "none";
      toggle.classList.toggle("on", st.waDndOpen);
      toggle.setAttribute("aria-expanded", st.waDndOpen ? "true" : "false");
    });
    toggle.classList.toggle("on", st.waDndOpen);
    toggle.setAttribute("aria-expanded", st.waDndOpen ? "true" : "false");
    for (const { option, label } of SILENCE_OPTIONS) {
      options.append(
        actionButton(label, () => {
          st.waDndOpen = false;
          toggle.classList.remove("on");
          toggle.setAttribute("aria-expanded", "false");
          options.style.display = "none";
          void Bridge.whatsappSetSilence(silenceUntil(option, Date.now()));
          setFlash(
            "Não perturbe ligado.",
            () => void Bridge.whatsappSetSilence(0),
            "Desfazer",
          );
        }),
      );
    }
    options.append(
      h("div", {
        class: "pn-small",
        text: "As mensagens continuam chegando e ficam como não lidas; nada toca nem aparece na ilha até o fim.",
      }),
    );
    return h(
      "div",
      { class: "pn-wa-dnd" },
      h("div", { class: "pn-wa-dnd-head" }, toggle),
      options,
    );
  }

  /** Silencia uma conversa (já confirmada): sai da lista e da ilha; o aviso traz o Desfazer. */
  async function silenceChat(id: string) {
    clearLiveDraft(id);
    st.waSelected = null;
    st.waMessages = paneLoading();
    st.waSilenceOpen = false;
    resetLive();
    markOpen(null);
    draw();
    await Bridge.whatsappIgnore(id);
    setFlash(
      "Conversa silenciada: não aparece nem avisa mais.",
      () => void unignoreChat(id),
      "Desfazer",
    );
    await Promise.all([loadIgnored(), loadChats()]);
    void loadLive();
  }

  /** Reativa uma conversa silenciada (o "Reativar" da lista ou o Desfazer do aviso) e recarrega as duas listas. */
  async function unignoreChat(id: string) {
    await Bridge.whatsappUnignore(id);
    setFlash("Conversa reativada.");
    await Promise.all([loadIgnored(), loadChats()]);
  }

  /** As conversas silenciadas no fim da lista: um cabeçalho que abre e fecha e, aberto, uma linha por conversa com o Reativar. */
  function ignoredBlock(): HTMLElement {
    const list = h(
      "div",
      {
        class: "pn-wa-ignored-list",
        style: st.ignoredOpen ? "" : "display:none",
      },
      ...st.ignored.map((x) =>
        h(
          "div",
          { class: "pn-wa-ignored-row" },
          avatarOf(x.name, x.id),
          h("span", { class: "pn-wa-ignored-name", text: x.name }),
          actionButton("Reativar", () => void unignoreChat(x.id)),
        ),
      ),
    );
    const head = h(
      "button",
      {
        type: "button",
        class: st.ignoredOpen ? "pn-wa-ignored-head on" : "pn-wa-ignored-head",
        "aria-expanded": st.ignoredOpen ? "true" : "false",
        onclick: () => {
          st.ignoredOpen = !st.ignoredOpen;
          list.style.display = st.ignoredOpen ? "" : "none";
          head.classList.toggle("on", st.ignoredOpen);
          head.setAttribute("aria-expanded", st.ignoredOpen ? "true" : "false");
        },
      },
      h("span", { text: `Silenciadas (${st.ignored.length})` }),
    );
    return h("div", { class: "pn-wa-ignored" }, head, list);
  }

  /** Silenciar na conversa aberta: esta conversa (um segundo clique confirma) ou o WhatsApp por um tempo. */
  function liveSilenceView(conv: PanelConversation): HTMLElement {
    const options = h("div", {
      class: "pn-wa-silence-row",
      style: st.waSilenceOpen ? "" : "display:none",
    });
    const all = actionButton(
      "Silenciar WhatsApp",
      () => {
        st.waSilenceOpen = !st.waSilenceOpen;
        setExpanded(all, st.waSilenceOpen, {
          controls: options,
          controlsIdPrefix: "pn-wa-silence-opts",
          activeClass: "on",
          syncTarget: "display",
        });
      },
      "plain",
    );
    setExpanded(all, st.waSilenceOpen, {
      controls: options,
      controlsIdPrefix: "pn-wa-silence-opts",
      activeClass: "on",
      syncTarget: "display",
    });
    const ignore = actionButton(
      st.waIgnoreArmed ? "Confirmar: silenciar" : "Silenciar conversa",
      () => {
        if (!st.waIgnoreArmed) {
          st.waIgnoreArmed = true;
          const label = ignore.querySelector("span");
          if (label) label.textContent = "Confirmar: silenciar";
          return;
        }
        st.waIgnoreArmed = false;
        void silenceChat(conv.id);
      },
      "plain",
    );
    for (const { option, label } of SILENCE_OPTIONS) {
      options.append(
        actionButton(
          label,
          () => {
            st.waSilenceOpen = false;
            setExpanded(all, false, {
              controls: options,
              activeClass: "on",
              syncTarget: "display",
            });
            void Bridge.whatsappSetSilence(silenceUntil(option, Date.now()));
          },
          "plain",
        ),
      );
    }
    return h(
      "div",
      { class: "pn-wa-silence" },
      h("div", { class: "pn-wa-silence-row" }, ignore, all),
      options,
    );
  }

  function drawWhatsapp(): HTMLElement {
    const cards = whatsappCards(currentBoard());
    const live = liveRows();
    if (!st.loadedOnce) return empty(t("Loading…"));
    // Sem conversa nenhuma, a lista diz que não há nada e o lado direito diz o estado da ligação (e leva aos ajustes).
    // As silenciadas continuam listadas aqui: com todas silenciadas, é daqui que se reativa uma.
    if (cards.length === 0 && live.length === 0)
      return split(
        pane(
          "WhatsApp",
          ICONS.bubbleRound,
          dndBar(),
          empty(t("No conversation is waiting for you.")),
          st.ignored.length > 0 ? ignoredBlock() : null,
        ),
        waState(),
      );
    // A busca do topo filtra os cartões do quadro (Esperando você, Em andamento) e as conversas recentes.
    const search = h("input", {
      type: "search",
      class: "pn-search",
      placeholder: t("Search conversations"),
      "aria-label": t("Search conversations"),
      spellcheck: false,
      autocomplete: "off",
    }) as HTMLInputElement;
    search.value = st.chatQuery;
    const rows = scrollableRegion(
      h("div", { class: "pn-rows" }),
      "Lista de conversas",
    );
    const masterList = wireMasterList({ list: rows });
    // "Esperando você" são os cartões em "precisa" (bate com o contador da aba); os demais abertos ("afazer", "esperando") ficam em "Em andamento".
    const waiting = cards.filter((c) => c.column === "precisa");
    const inProgress = cards.filter((c) => c.column !== "precisa");
    const clearBtn = h("button", {
      type: "button",
      class: "pn-clear-filters",
      "data-focus-key": "wa:clear-filters",
      text: "Limpar filtros",
      onclick: () => {
        st.chatQuery = "";
        search.value = "";
        syncClear();
        fill();
        search.focus();
      },
    });
    const clearBar = h(
      "div",
      { class: "pn-filters-bar pn-filters-bar-end" },
      clearBtn,
    );
    const syncClear = () => {
      const active = st.chatQuery.trim().length > 0;
      clearBar.hidden = !active;
      clearBar.style.display = active ? "" : "none";
    };
    syncClear();
    const fill = () => {
      clear(rows);
      const shownWaiting = filterCards(waiting, st.chatQuery);
      const shownInProgress = filterCards(inProgress, st.chatQuery);
      const shownLive = filterChats(live, st.chatQuery);
      if (shownWaiting.length > 0)
        rows.append(
          sectionHead(t("Waiting for you"), shownWaiting.length),
          ...shownWaiting.map(cardRow),
        );
      if (shownInProgress.length > 0)
        rows.append(
          sectionHead(t("In progress"), shownInProgress.length),
          ...shownInProgress.map(cardRow),
        );
      if (shownLive.length > 0)
        rows.append(
          sectionHead(t("Recents"), shownLive.length),
          ...shownLive.map(chatRow),
        );
      if (
        st.chatQuery.trim() &&
        shownWaiting.length + shownInProgress.length + shownLive.length === 0
      )
        rows.append(
          h("div", {
            class: "pn-small pn-nomatch",
            text: t("No conversation matches your search."),
          }),
        );
      // No fim da lista, as conversas silenciadas (para reativar), se houver.
      if (st.ignored.length > 0) rows.append(ignoredBlock());
      masterList.sync();
    };
    fill();
    search.addEventListener("input", () => {
      st.chatQuery = search.value;
      syncClear();
      fill();
    });
    search.addEventListener("blur", (e) => {
      const next = (e as FocusEvent).relatedTarget as Node | null;
      if (st.waDirty && shown && !(next && body.contains(next))) draw();
    });
    const card = cards.find((c) => c.id === st.waSelected) ?? null;
    const conv = card ? null : liveConv();
    const warning = whatsappLinkWarning(WhatsApp.view);
    // A busca leva a lupa à esquerda (o ícone é decorativo: o campo tem o seu rótulo).
    const searchBox = h(
      "div",
      { class: "pn-search-wrap" },
      svg(PATHS.search, 16, { stroke: 1.8 }),
      search,
      h("kbd", {
        class: "pn-search-kbd",
        "aria-hidden": "true",
        text: "Ctrl+F",
      }),
    );
    if (!warning) resetBannerDedupe("painel-wa-warning", "polite");
    const list = pane(
      "WhatsApp",
      ICONS.bubbleRound,
      dndBar(),
      warning
        ? statusBanner({
            class: "pn-small",
            text: warning,
            dedupeKey: "painel-wa-warning",
          })
        : null,
      searchBox,
      clearBar,
      readAllBar(),
      rows,
    );
    const detail = h("div", { class: "pn-pane pn-detail" });
    if (card) {
      detail.append(
        chatHead(card.title, card.id, card.lastTs, undefined, card.group),
        messagesView(),
      );
      if (card.receipt)
        detail.append(
          h("div", { class: "pn-small", text: receiptLine(card.receipt) }),
        );
      const draft = draftView(card);
      if (draft) detail.append(draft);
      detail.append(
        ...criarTarefaView(
          `conversa:${card.id}`,
          textoDaConversa(card.title, paneData(st.waMessages)?.messages ?? []),
        ),
      );
    } else if (conv) {
      detail.append(
        chatHead(
          conv.name,
          conv.id,
          conv.messages[conv.messages.length - 1]?.date ?? 0,
          conv.id,
          conv.isGroup,
        ),
        liveSilenceView(conv),
        liveMessagesView(conv),
        liveReplyView(conv),
      );
      detail.append(
        ...criarTarefaView(
          `conversa:${conv.id}`,
          textoDaConversa(conv.name, conv.messages),
        ),
      );
    } else if (selectedLiveChat() !== null) {
      detail.append(empty(t("Loading…")));
    } else {
      detail.append(waState());
    }
    return split(list, detail);
  }

  // ── E-mails ──

  /** Uma linha da lista de e-mails: o avatar do remetente, o nome, a data, o assunto, a etiqueta da triagem e a bolinha de não lido. */
  function mailRow(x: MailItem): HTMLElement {
    const on = x.id === st.mailSelected && st.mailMode === "message";
    return h(
      "button",
      {
        type: "button",
        class: on ? "pn-row pn-mail on" : "pn-row pn-mail",
        "aria-current": on ? "true" : undefined,
        "data-focus-key": `mail:row:${x.id}`,
        onclick: () => pickMail(x),
      },
      h("span", {
        class: "pn-avatar sm",
        text: initials(x.sender),
        "aria-hidden": "true",
      }),
      h(
        "div",
        { class: "pn-row-text" },
        h(
          "div",
          { class: "pn-chat-top" },
          h("div", { class: "pn-row-title", text: x.sender }),
          h("span", { class: "pn-chat-time", text: mailDate(x.at) }),
        ),
        h(
          "div",
          { class: "pn-chat-bottom" },
          h("div", { class: "pn-row-sub", text: x.subject }),
          x.tag
            ? h("span", { class: `pn-tag ${x.tag}`, text: TAG_NAMES[x.tag]() })
            : null,
          x.unread
            ? h("span", {
                class: "pn-unread",
                role: "img",
                "aria-label": t("Unread mail"),
              })
            : null,
        ),
      ),
    );
  }

  /** Troca o e-mail aberto e zera o corpo; sem isso o corpo do anterior fica sob o assunto novo. */
  function escolherEmail(id: string) {
    st.mailSelected = id;
    st.mailBody = paneLoading();
    st.mailFailed = null;
    st.mailMode = "message";
  }

  function pickMail(x: MailItem) {
    escolherEmail(x.id);
    draw();
    void loadMailBody();
  }

  /**
   * A "Caixa de entrada" sem e-mail escolhido: as não lidas, Resumir caixa e Fazer triagem (o único lugar
   * deles), o último resumo, Quem mais escreveu (filtra a lista), os rascunhos prontos (rolam até a seção)
   * e Limpar a caixa, que abre a limpeza do quadro no Hub.
   */
  function inboxView(o: {
    unread: number;
    senders: Remetente[];
    drafts: number;
  }): HTMLElement[] {
    const out: HTMLElement[] = [
      h("h2", { class: "pn-title", text: t("Inbox") }),
      h("div", {
        class: "pn-caixa-count",
        text: t("Unread: {n}", { n: String(o.unread) }),
      }),
      h("div", { class: "pn-small", text: t("Choose an e-mail.") }),
      h(
        "div",
        { class: "pn-actions" },
        actionButton(
          t("Summarize inbox"),
          () => void summarizeInbox(),
          "primary",
          PATHS.list,
          st.mailBusy !== null,
        ),
        actionButton(
          t("Run triage"),
          () => void runTriage(),
          "plain",
          PATHS.funnel,
          st.mailBusy !== null,
        ),
      ),
    ];
    if (st.summary) {
      out.push(
        h("div", {
          class: "pn-small",
          text: `${t("Last summary")} · ${t("Messages analyzed: {n}", { n: String(st.summary.count) })}`,
        }),
      );
      out.push(
        h(
          "div",
          { class: "pn-actions" },
          actionButton(t("See summary"), () => {
            st.mailMode = "summary";
            draw();
          }),
        ),
      );
    }
    if (o.senders.length > 0) {
      out.push(sectionHead(t("Who else wrote"), o.senders.length));
      out.push(
        h(
          "div",
          { class: "pn-chips pn-senders" },
          ...o.senders.map((s) =>
            h("button", {
              type: "button",
              class: st.mailFrom === s.name ? "pn-chip on" : "pn-chip",
              "aria-pressed": st.mailFrom === s.name ? "true" : "false",
              "data-focus-key": `mail:sender:${s.name}`,
              text: `${s.name} · ${s.count}`,
              onclick: () => pickSender(s.name),
            }),
          ),
        ),
      );
    }
    if (o.drafts > 0)
      out.push(
        h(
          "div",
          { class: "pn-actions" },
          actionButton(`${t("Drafts ready")}: ${o.drafts}`, showDrafts),
        ),
      );
    out.push(
      h(
        "div",
        { class: "pn-actions" },
        actionButton(
          t("Clean inbox"),
          () => void Bridge.openSettingsWindow("kanban"),
          "plain",
          PATHS.trash,
        ),
      ),
    );
    return out;
  }

  /** Escolhe um remetente para filtrar a lista (um segundo clique tira o filtro). */
  function pickSender(name: string) {
    st.mailFrom = st.mailFrom === name ? null : name;
    draw();
  }

  /** O link "Rascunhos prontos": a lista volta a Todas e rola até a seção dos rascunhos. */
  function showDrafts() {
    st.mailFilter = "todas";
    st.mailFrom = null;
    st.mailQuery = "";
    draw();
    (
      body.querySelector(".pn-secao-rascunhos") as HTMLElement | null
    )?.scrollIntoView?.({ block: "start" });
  }

  /** Nos resumos e na triagem, a volta para a Caixa de entrada (que tem os botões de resumir e triar). */
  function backToInbox(): HTMLElement {
    return h(
      "div",
      { class: "pn-actions" },
      actionButton(t("Back to inbox"), () => {
        st.mailMode = "message";
        st.mailSelected = null;
        st.mailBody = paneLoading();
        st.mailFailed = null;
        st.summaryError = "";
        st.triageError = "";
        draw();
      }),
    );
  }

  /** "Criar tarefa" no e-mail: propõe a partir do assunto, do remetente e do começo do texto (200 caracteres). */
  function mailTaskView(
    id: string,
    assunto: string,
    remetente: string,
  ): HTMLElement[] {
    return criarTarefaView(
      `email:${id}`,
      textoDoEmail(assunto, remetente, paneData(st.mailBody)?.text ?? null),
    );
  }

  function drawMail(): HTMLElement {
    const board = currentBoard();
    const cards = mailCards(board);
    const live = liveMail();
    if (!st.loadedOnce) return empty(t("Loading…"));
    const why = mailAreaNote(st.mailState, board);
    if ((why !== null || cards.length === 0) && live.length === 0)
      return h(
        "div",
        { class: "pn-pane pn-empty-pane" },
        empty(why ?? t("No e-mail is waiting for you.")),
      );
    // A etiqueta da triagem, quando já houve triagem: a mesma linha de quem está na caixa ou no quadro.
    const tags = st.triage
      ? tagsByMail(st.triage.items)
      : new Map<string, TriageTag>();
    const items: MailItem[] = [
      ...cards.map(
        (c): MailItem => ({
          id: c.id,
          card: c,
          message: null,
          sender: c.mail?.sender ?? c.title,
          subject: c.mail?.subject || c.title,
          at: c.lastTs,
          unread: false,
          tag: null,
        }),
      ),
      ...live.map(
        (m): MailItem => ({
          id: mailLiveId(m),
          card: null,
          message: m,
          sender: senderName(m),
          subject: m.subject,
          at: m.date,
          unread: true,
          tag: null,
        }),
      ),
    ].map((x) => ({
      ...x,
      tag: tags.get(mailKey(x.sender, x.subject)) ?? null,
    }));
    // Os filtros de triagem só aparecem depois da triagem; um filtro que sumiu volta para Todas.
    const choices = st.triage
      ? MAIL_FILTERS
      : (["todas", "naoLidas"] as MailFilter[]);
    if (!choices.includes(st.mailFilter)) st.mailFilter = "todas";
    // O remetente escolhido em "Quem mais escreveu" filtra junto com o filtro de sempre e a busca.
    const byFilter = items.filter(
      (x) =>
        keepMail(st.mailFilter, x.unread, x.tag) &&
        (st.mailFrom === null || x.sender === st.mailFrom),
    );
    const search = h("input", {
      type: "search",
      class: "pn-search",
      placeholder: t("Search e-mails"),
      "aria-label": t("Search e-mails"),
      spellcheck: false,
      autocomplete: "off",
    }) as HTMLInputElement;
    search.value = st.mailQuery;
    const searchBox = h(
      "div",
      { class: "pn-search-wrap" },
      svg(PATHS.search, 16, { stroke: 1.8 }),
      search,
      h("kbd", {
        class: "pn-search-kbd",
        "aria-hidden": "true",
        text: "Ctrl+F",
      }),
    );
    const chips = filterGroup(
      t("Inbox filters"),
      "pn-chips pn-mail-filters",
      ...choices.map((f) =>
        h("button", {
          type: "button",
          class: f === st.mailFilter ? "pn-chip on" : "pn-chip",
          "aria-pressed": f === st.mailFilter ? "true" : "false",
          "data-focus-key": `mail:filter:${f}`,
          text: MAIL_FILTER_NAMES[f](),
          onclick: () => {
            st.mailFilter = f;
            draw();
          },
        }),
      ),
    );
    if (st.mailFrom !== null) {
      chips.append(
        h("button", {
          type: "button",
          class: "pn-chip on",
          "aria-pressed": "true",
          "data-focus-key": `mail:from:${st.mailFrom}`,
          text: t("From: {name}", { name: st.mailFrom }),
          onclick: () => pickSender(st.mailFrom ?? ""),
        }),
      );
    }
    const clearMailBtn = h("button", {
      type: "button",
      class: "pn-clear-filters",
      "data-focus-key": "mail:clear-filters",
      text: "Limpar filtros",
      onclick: () => {
        st.mailQuery = "";
        st.mailFilter = "todas";
        st.mailFrom = null;
        draw();
      },
    });
    const syncClearMail = () => {
      const hasFilter =
        st.mailQuery.trim().length > 0 ||
        st.mailFilter !== "todas" ||
        st.mailFrom !== null;
      if (hasFilter) {
        if (clearMailBtn.parentNode !== chips) chips.append(clearMailBtn);
      } else {
        clearMailBtn.remove();
      }
    };
    syncClearMail();
    const rows = scrollableRegion(
      h("div", { class: "pn-rows" }),
      "Lista de e-mails",
    );
    const masterList = wireMasterList({ list: rows });
    const fill = () => {
      clear(rows);
      const visible = filterMailItems(byFilter, st.mailQuery, (tag) =>
        TAG_NAMES[tag](),
      );
      const drafts = visible.filter(
        (x) => x.card !== null && shownDraft(x.card) !== null,
      );
      const rest = visible.filter((x) => !drafts.includes(x));
      if (drafts.length > 0) {
        const draftsHead = sectionHead(t("Drafts ready"), drafts.length);
        draftsHead.classList.add("pn-secao-rascunhos");
        rows.append(draftsHead, ...drafts.map(mailRow));
      }
      for (const g of groupMails(rest, (x) => x.at))
        rows.append(
          sectionHead(mailGroupLabel(g.id), g.items.length),
          ...g.items.map(mailRow),
        );
      if (visible.length === 0)
        rows.append(
          h("div", {
            class: "pn-small pn-nomatch",
            text: t("No e-mail matches this filter."),
          }),
        );
      masterList.sync();
    };
    fill();
    search.addEventListener("input", () => {
      st.mailQuery = search.value;
      syncClearMail();
      fill();
    });
    const list = pane(t("Inbox"), ICONS.envelope, searchBox, chips, rows);
    // Rola: em 125 % e 150 % a Caixa (quem mais escreveu, Limpar a caixa) passa da altura da ilha.
    const detail = scrollableRegion(
      h("div", { class: "pn-pane pn-detail pn-detail-scroll" }),
      "Detalhes do e-mail",
    );
    if (st.mailMode === "summary")
      detail.append(...summaryView(), backToInbox());
    else if (st.mailMode === "triage")
      detail.append(...triageView(), backToInbox());
    else {
      const picked = items.find((x) => x.id === st.mailSelected) ?? null;
      const triageMessage =
        picked === null && st.mailSelected !== null
          ? (st.triage?.items.find(
              (x) =>
                mailLiveId(x.message) === st.mailSelected &&
                !st.deletedLive.has(mailLiveId(x.message)),
            )?.message ?? null)
          : null;
      // Com um e-mail aberto, a volta para a Caixa de entrada (onde estão Resumir caixa e Fazer triagem).
      if (picked?.card)
        detail.append(backToInbox(), ...messageView(picked.card));
      else if (picked?.message)
        detail.append(backToInbox(), ...liveMailView(picked.message));
      else if (triageMessage)
        detail.append(backToInbox(), ...liveMailView(triageMessage));
      else {
        const drafted = cards.filter((c) => shownDraft(c) !== null).length;
        detail.append(
          ...inboxView({
            unread: live.length,
            senders: remetentesMais(items.map((x) => x.sender)),
            drafts: drafted,
          }),
        );
      }
    }
    return split(list, detail);
  }

  function messageView(card: KanbanCard): HTMLElement[] {
    const sender = card.mail?.sender ?? card.title;
    const out: HTMLElement[] = [
      h("h2", { class: "pn-title", text: card.mail?.subject || card.title }),
      h(
        "div",
        { class: "pn-from" },
        h("span", { class: "pn-avatar", text: initials(sender) }),
        h(
          "div",
          {},
          h("div", { class: "pn-from-name", text: sender }),
          h("div", { class: "pn-small", text: mailDate(card.lastTs) }),
        ),
      ),
    ];
    if (card.summary)
      out.push(h("div", { class: "pn-summary", text: card.summary }));
    if (st.mailBody.status === "error") {
      out.push(
        paneErrorView({
          message: st.mailBody.message,
          onRetry: retryMailBody,
          dedupeKey: "painel-mail-err",
        }),
      );
    } else {
      resetBannerDedupe("painel-mail-err", "assertive");
      if (st.mailBody.status === "ready") {
        out.push(
          scrollableRegion(
            h("div", { class: "pn-mail-body", text: st.mailBody.data.text }),
            "Corpo do e-mail",
          ),
        );
        if (st.mailBody.data.attachments.length > 0) {
          out.push(
            h("div", {
              class: "pn-small",
              text: `${t("Attachments")}: ${st.mailBody.data.attachments.join(", ")}`,
            }),
          );
        }
      } else {
        out.push(empty(t("Loading…")));
      }
    }
    out.push(
      h(
        "div",
        { class: "pn-actions" },
        deleteButton(() => void deleteMail(card)),
        actionButton(t("Open"), () => void mailAction(card, "open")),
        actionButton(
          t("Reply as draft"),
          () => void mailAction(card, "reply"),
          "primary",
        ),
      ),
    );
    out.push(
      ...mailTaskView(card.id, card.mail?.subject || card.title, sender),
    );
    return out;
  }

  /** Um e-mail não lido que ainda não está no quadro: lido direto da caixa, com Abrir e Responder. */
  function liveMailView(m: MailMessage): HTMLElement[] {
    const sender = senderName(m);
    const out: HTMLElement[] = [
      h("h2", { class: "pn-title", text: m.subject || sender }),
      h(
        "div",
        { class: "pn-from" },
        h("span", { class: "pn-avatar", text: initials(sender) }),
        h(
          "div",
          {},
          h("div", { class: "pn-from-name", text: sender }),
          h("div", { class: "pn-small", text: mailDate(m.date) }),
        ),
      ),
    ];
    if (st.mailBody.status === "error") {
      out.push(
        paneErrorView({
          message: st.mailBody.message,
          onRetry: retryMailBody,
          dedupeKey: "painel-mail-err",
        }),
      );
    } else {
      resetBannerDedupe("painel-mail-err", "assertive");
      if (st.mailBody.status === "ready") {
        out.push(
          scrollableRegion(
            h("div", { class: "pn-mail-body", text: st.mailBody.data.text }),
            "Corpo do e-mail",
          ),
        );
        if (st.mailBody.data.attachments.length > 0) {
          out.push(
            h("div", {
              class: "pn-small",
              text: `${t("Attachments")}: ${st.mailBody.data.attachments.join(", ")}`,
            }),
          );
        }
      } else {
        out.push(empty(t("Loading…")));
      }
    }
    out.push(
      h(
        "div",
        { class: "pn-actions" },
        deleteButton(() => void deleteLiveMail(m)),
        actionButton(t("Open"), () => void openLiveMail(m)),
        actionButton(
          t("Reply as draft"),
          () => void replyLiveMail(m),
          "primary",
        ),
      ),
    );
    out.push(...mailTaskView(mailLiveId(m), m.subject || sender, sender));
    return out;
  }

  function summaryView(): HTMLElement[] {
    const head = h("h2", { class: "pn-title", text: t("Inbox summary") });
    if (st.mailBusy === "summary")
      return [head, empty(t("Summarizing the inbox…"))];
    if (st.summaryError) {
      return [
        head,
        paneErrorView({
          message: st.summaryError,
          onRetry: () => void summarizeInbox(),
          dedupeKey: "painel-summary-err",
        }),
      ];
    }
    resetBannerDedupe("painel-summary-err", "assertive");
    if (!st.summary) return [head, empty(t("Summarize inbox"))];
    const icons = [PATHS.flag, ICONS.taskCheck, PATHS.bell];
    const out: HTMLElement[] = [
      head,
      h("div", {
        class: "pn-small",
        text: t("Messages analyzed: {n}", { n: String(st.summary.count) }),
      }),
    ];
    const sections = scrollableRegion(
      h("div", { class: "pn-sections" }),
      "Resumo da caixa de entrada",
    );
    summarySections(st.summary.summary).forEach((s, i) => {
      const card = h(
        "div",
        { class: "pn-section" },
        svg(icons[i % icons.length], 22, { stroke: 1.7 }),
      );
      const text = h("div", { class: "pn-section-text md" });
      if (s.title)
        text.append(h("div", { class: "pn-section-title", text: s.title }));
      const md = h("div", { class: "pn-section-body" });
      renderMarkdown(md, s.body);
      text.append(md);
      card.append(text);
      sections.append(card);
    });
    out.push(sections);
    for (const w of st.summary.warnings)
      out.push(h("div", { class: "pn-small", text: w }));
    return out;
  }

  const TAG_NAMES: Record<TriageTag, () => string> = {
    importante: () => t("Important"),
    revisar: () => t("Review"),
    manter: () => t("Keep"),
    apagar: () => t("Delete"),
  };
  const MAIL_FILTER_NAMES: Record<MailFilter, () => string> = {
    todas: () => t("All messages"),
    naoLidas: () => t("Unread mail"),
    importantes: () => t("Important ones"),
    revisar: () => t("Review"),
  };
  const FILTER_NAMES: Record<TriageFilter, () => string> = {
    todas: () => t("All messages"),
    importantes: () => t("Important ones"),
    revisar: () => t("Review"),
  };

  function triageView(): HTMLElement[] {
    const head = h("h2", { class: "pn-title", text: t("Mail triage") });
    if (st.mailBusy === "triage")
      return [head, empty(t("Running the triage…"))];
    if (st.triageError) {
      return [
        head,
        paneErrorView({
          message: st.triageError,
          onRetry: () => void runTriage(),
          dedupeKey: "painel-triage-err",
        }),
      ];
    }
    resetBannerDedupe("painel-triage-err", "assertive");
    if (!st.triage) return [head, empty(t("Run triage"))];
    const out: HTMLElement[] = [
      head,
      h("div", {
        class: "pn-small",
        text: t("Messages analyzed: {n}", {
          n: String(st.triage.items.length),
        }),
      }),
    ];
    if (st.triage.note)
      out.push(h("div", { class: "pn-small", text: st.triage.note }));
    out.push(
      filterGroup(
        t("Triage filters"),
        "pn-chips",
        ...TRIAGE_FILTERS.map((f) =>
          h("button", {
            type: "button",
            class: f === st.triageFilter ? "pn-chip on" : "pn-chip",
            "aria-pressed": f === st.triageFilter ? "true" : "false",
            "data-focus-key": `mail:triage-filter:${f}`,
            text: FILTER_NAMES[f](),
            onclick: () => {
              st.triageFilter = f;
              draw();
            },
          }),
        ),
      ),
    );
    const list = scrollableRegion(
      h("div", { class: "pn-triage" }),
      "Triagem de e-mails",
    );
    for (const item of triageRows(st.triage.items, st.triageFilter)) {
      const tag = triageTag(item);
      const m = item.message;
      const from = senderName(m);
      const itemSubject = [from.trim(), m.subject.trim()]
        .filter(Boolean)
        .join(" — ");
      list.append(
        h(
          "div",
          { class: "pn-triage-row" },
          h("span", { class: "pn-avatar sm", text: initials(from) }),
          h(
            "div",
            { class: "pn-triage-who" },
            h("span", { class: "pn-from-name", text: from }),
            h("span", { class: "pn-triage-subject pn-small", text: m.subject }),
          ),
          h(
            "div",
            { class: "pn-triage-actions" },
            h("span", { class: `pn-tag ${tag}`, text: TAG_NAMES[tag]() }),
            actionButton(
              t("Open"),
              () => void openTriage(item),
              "plain",
              undefined,
              false,
              itemActionLabel(t("Open"), itemSubject),
            ),
            deleteButton(
              () => void deleteTriage(item),
              itemActionLabel(t("Delete e-mail"), itemSubject),
            ),
          ),
          h("div", { class: "pn-triage-why pn-small", text: item.reason }),
        ),
      );
    }
    out.push(list);
    return out;
  }

  // ── Agentes ──

  function openDelegatedSession(card: KanbanCard) {
    const match = matchSessionCard(card, currentRows());
    if (match) {
      const x = task(match.id);
      if (x) {
        if (isCodexAgent(x.name) && x.sessionId)
          void Bridge.openCodexSession(x.sessionId);
        else if (x.id === "agent_claude-desktop")
          void Bridge.openClaudeDesktop();
        else void Bridge.openSession(x.sessionId ?? null, x.sessionCwd ?? null);
        return;
      }
    }
    const parts = card.title.split(" · ").map((p) => p.trim());
    const agent = parts[0] ?? "";
    const project = parts.length >= 2 ? parts.slice(1).join(" · ") : null;
    if (isCodexAgent(agent)) {
      const hist =
        st.history?.find(
          (s) =>
            isCodexAgent(s.agent) &&
            project &&
            (s.project ?? "").trim().toLocaleLowerCase("pt-BR") ===
              project.toLocaleLowerCase("pt-BR"),
        ) ?? null;
      void Bridge.openCodexSession(hist?.sessionId ?? card.id);
    } else {
      void Bridge.openSession(card.id, project);
    }
  }

  /** O agente e o projeto numa linha só: "Claude Code · painel". */
  function agentTitulo(r: AgentRow): string {
    return r.folder ? `${r.name} · ${r.folder}` : r.name;
  }

  /** O estado e a última ação em frase curta: "Trabalhando… · Rodou git ls-files". Sem comando inteiro. */
  function agentSub(r: AgentRow): string {
    const estado = stateLabel(r.state);
    return r.doing ? `${estado} · ${resumoDoPasso(r.doing)}` : estado;
  }

  /** O estado de uma sessão do histórico, na mesma cor e nas mesmas palavras da lista ao vivo. */
  function historyStatus(state: HistoryState): SessionStatus {
    switch (state) {
      case "active":
        return "working";
      case "done":
        return "ended";
      case "error":
        return "error";
      default:
        return "idle";
    }
  }

  /** Uma sessão de hoje que não está ativa: agente · projeto, estado e hora. Escolhida, o detalhe mostra à direita. */
  function historyRow(s: HistorySession): HTMLElement {
    const status = historyStatus(s.state);
    const ms = s.lastActiveAt ? Date.parse(s.lastActiveAt) : Number.NaN;
    const when = Number.isFinite(ms) ? messageTime(ms) : t("Unknown time");
    const li = listRow(
      st.agentHistory === s.sessionId,
      () => {
        st.agentHistory = s.sessionId;
        st.agentSelected = null;
        st.agentToday = false;
        draw();
      },
      h("div", {
        class: "pn-row-title",
        text: `${s.agent} · ${s.project ?? t("Project not identified")}`,
      }),
      h("div", {
        class: "pn-row-sub",
        text: `${historyStateLabel(s.state)} · ${when}`,
      }),
    );
    li.classList.add(`st-${status}`);
    li.setAttribute("data-focus-key", `agent:history:${s.sessionId}`);
    li.append(
      h("span", {
        class: `pn-chip-status ${status}`,
        text: statusLabel(status),
      }),
    );
    return li;
  }

  function drawAgents(): HTMLElement {
    const rows = roundRows ?? currentRows();
    const why = agentsNote(rows);
    const row = rows.find((r) => r.id === st.agentSelected) ?? null;
    const sessaoDeHoje =
      row === null && st.agentHistory !== null
        ? ((st.history ?? []).find((s) => s.sessionId === st.agentHistory) ??
          null)
        : null;
    const showingNanobot =
      row === null && sessaoDeHoje === null && !st.agentToday;
    const nanobotBtn = listRow(
      showingNanobot,
      () => {
        st.agentSelected = null;
        st.agentHistory = null;
        st.agentToday = false;
        draw();
        if (!st.nanobot.loaded && !st.nanobot.loading) void loadNanobot();
      },
      h("div", { class: "pn-row-title", text: "nanobot" }),
    );
    nanobotBtn.classList.add("pn-agent-nanobot");
    nanobotBtn.setAttribute("data-focus-key", "agent:nanobot");
    const todayBtn = listRow(
      row === null && sessaoDeHoje === null && st.agentToday,
      () => {
        st.agentSelected = null;
        st.agentHistory = null;
        st.agentToday = true;
        draw();
      },
      h("div", { class: "pn-row-title", text: t("Today in the agents") }),
    );
    todayBtn.classList.add("pn-agent-today");
    todayBtn.setAttribute("data-focus-key", "agent:today");
    const list: HTMLElement[] = [
      nanobotBtn,
      todayBtn,
      ...rows.map((r) => {
        const status = sessionStatus(r);
        const li = listRow(
          r.id === st.agentSelected,
          () => {
            st.agentSelected = r.id;
            st.agentHistory = null;
            st.agentToday = false;
            draw();
          },
          h("div", { class: "pn-row-title", text: agentTitulo(r) }),
          h("div", { class: "pn-row-sub", text: agentSub(r) }),
          moodTag(r),
        );
        li.classList.add(`st-${status}`);
        li.setAttribute("data-focus-key", `agent:row:${r.id}`);
        li.append(
          h("span", {
            class: `pn-chip-status ${status}`,
            text: statusLabel(status),
          }),
        );
        return li;
      }),
    ];
    if (why) list.push(empty(why));
    // As de hoje que não estão ativas: o histórico local, sem repetir as que a ilha já mostra.
    const ativas = new Set(
      State.tasks.map((x) => x.sessionId ?? "").filter((id) => id !== ""),
    );
    const deHoje = sessoesDeHoje(st.history ?? [], ativas);
    if (deHoje.length > 0) {
      list.push(sectionHeading(t("Sessions today"), deHoje.length));
      for (const s of deHoje) list.push(historyRow(s));
    }
    const fixedNanobotDetail = showingNanobot && !st.launchOpen;
    const detail = fixedNanobotDetail
      ? h("div", { class: "pn-pane pn-detail" })
      : scrollableRegion(
          h("div", { class: "pn-pane pn-detail pn-detail-scroll" }),
          "Detalhes do agente",
        );
    // O formulário abre sob demanda; a aprovação continua explícita.
    if (st.launchOpen) {
      const launch = launchCard();
      launch.sync();
      detail.append(launch.el);
    }
    if (showingNanobot) {
      State.painelNanobotVisible = shown;
      if (nanobotController) {
        nanobotController.sync(st.nanobot);
      } else {
        nanobotController = createNanobotPaneController(
          st.nanobot,
          nanobotCallbacks(),
        );
      }
      detail.append(nanobotController.el);
      if (st.scrollEnd) {
        nanobotController.stickToBottom();
        st.scrollEnd = false;
      }
    } else {
      State.painelNanobotVisible = false;
      destroyNanobotController();
      if (row) detail.append(...agentDetail(row));
      else if (sessaoDeHoje) detail.append(...historyDetail(sessaoDeHoje));
      else if (st.agentToday)
        detail.append(
          ...todayAgentsDetail({
            today: st.todayUsage,
            delegated: delegatedSessions(currentBoard()?.cards ?? []),
            onOpenDelegated: openDelegatedSession,
          }),
        );
    }
    const agentRows = scrollableRegion(
      h("div", { class: "pn-rows" }, ...list),
      "Sessões dos agentes",
    );
    wireMasterList({ list: agentRows });
    const sessions = pane(t("Sessions"), null, agentRows);
    const toggle = h(
      "button",
      {
        type: "button",
        class: st.launchOpen ? "pn-launch-toggle on" : "pn-launch-toggle",
        "aria-expanded": String(st.launchOpen),
        onclick: () => {
          st.launchOpen = !st.launchOpen;
          draw();
          if (st.launchOpen) launchCard().focus?.();
        },
      },
      h("span", { text: `+ ${t("New session")}` }),
    );
    sessions.querySelector(".pn-pane-head")?.append(toggle);
    const cotas = cotasPane(cotasView(st.openusage), {
      onRetry: retryOpenUsage,
      collapsed: st.cotasCollapsed,
      onToggleCollapse: () => {
        st.cotasCollapsed = !st.cotasCollapsed;
        draw();
      },
    });
    return split(
      scrollableRegion(
        h("div", { class: "pn-col pn-nb-side" }, sessions, cotas),
        "Sessões e cotas",
      ),
      detail,
    );
  }

  /** A aba GitHub: os dados que a ilha já lê da integração, e as propostas dos ajudantes (o mesmo cartão de antes). */
  function drawGithub(): HTMLElement {
    return githubTab({
      info: State.integrations["integration_github"],
      proposals: st.proposals,
      selected: st.githubSelected,
      select: (key) => {
        fecharTriagemSilenciosa();
        st.githubSelected = key;
        draw();
      },
      query:
        st.githubView === "repositorios" ? st.githubReposQuery : st.githubQuery,
      onQuery: (query) => {
        if (st.githubView === "repositorios") st.githubReposQuery = query;
        else st.githubQuery = query;
      },
      onlyFavorites: st.githubReposOnlyFavorites,
      onOnlyFavorites: (next) => {
        st.githubReposOnlyFavorites = next;
      },
      connect: () => void Bridge.openSettingsWindow("integrations"),
      retry: refreshGithub,
      proposalDetail,
      copyLink: copyPrLink,
      view: st.githubView,
      onView: (view) => {
        if (view === st.githubView) return;
        st.githubView = view;
        if (view === "repositorios") {
          loadGithubRepos();
          return;
        }
        fecharTriagemSilenciosa();
        draw();
      },
      repos: st.githubRepos,
      triagem: st.githubView === "repositorios" ? st.githubTriagem : null,
      onTriagem: (repo) => abrirTriagem(repo),
      onTriagemFechar: () => fecharTriagem(),
      onTriagemFiltro: (filtro) => filtrarTriagem(filtro),
      reloadTriagem: () => {
        const aberta = st.githubTriagem;
        if (aberta) abrirTriagem(aberta.repo, aberta.filtro);
      },
      favoritos:
        st.githubView === "repositorios" ? githubFavoritos() : undefined,
      onFavorito: (nome) => {
        st.githubFavoritos = alternarFavorito(githubFavoritos(), nome);
        gravarGithubFavoritos(st.githubFavoritos);
        draw();
      },
      reloadRepos: loadGithubRepos,
    });
  }

  /** Os favoritos de repositório (local), lidos do navegador uma vez por abertura do painel. */
  function githubFavoritos(): Set<string> {
    if (!st.githubFavoritos) {
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(FAVORITOS_KEY);
      } catch {
        // Armazenamento indisponível: a lista de favoritos fica só nesta abertura.
      }
      st.githubFavoritos = lerFavoritos(raw);
    }
    return st.githubFavoritos;
  }

  function gravarGithubFavoritos(favoritos: Set<string>) {
    try {
      localStorage.setItem(FAVORITOS_KEY, JSON.stringify([...favoritos]));
    } catch {
      // Sem armazenamento, o favorito vale até fechar o painel.
    }
  }

  function balancoConcluidoSemana(): string {
    if (st.balancoDismissedWeek !== null) return st.balancoDismissedWeek;
    try {
      const saved = localStorage.getItem(BALANCO_CARD_DISMISSED_KEY) ?? "";
      st.balancoDismissedWeek = saved;
      return saved;
    } catch {
      return "";
    }
  }

  function concluirBalancoSemana(weekKey: string) {
    st.balancoDismissedWeek = weekKey;
    try {
      localStorage.setItem(BALANCO_CARD_DISMISSED_KEY, weekKey);
      localStorage.setItem(LAST_BALANCO_BUBBLE_KEY, weekKey);
    } catch {
      // Sem armazenamento, a dispensa vale durante esta abertura do painel.
    }
    draw();
  }

  /**
   * Lê a triagem de um repositório (PRs, issues e release) pela conta do `gh`. Sem cache: cada leitura vai ao
   * GitHub. Zera antes, para os dados de outro repositório não ficarem à vista, e só a última leitura pedida
   * vale: a resposta de um repositório anterior (ou de antes de fechar o painel) é descartada.
   */
  function abrirTriagem(repo: string, filtro: FiltroPr = "todas") {
    const seq = ++triagemSeq;
    st.githubSelected = repoInventoryKey(repo);
    st.githubTriagem = { repo, filtro, estado: { kind: "loading" } };
    draw();
    void GithubTriagemBridge.ler(repo).then((r) => {
      const aberta = st.githubTriagem;
      if (
        !shown ||
        !aberta ||
        !triagemAindaValida(aberta.repo, triagemSeq, repo, seq)
      )
        return;
      const estado: TriagemEstado = !r.ok
        ? { kind: "error", text: r.error }
        : r.value.repo === repo
          ? { kind: "ready", triagem: r.value }
          : { kind: "error", text: t("Could not read this repository.") };
      st.githubTriagem = { ...aberta, estado };
      draw();
    });
  }

  /** Fecha a triagem e descarta a leitura que ainda estiver no ar. */
  function fecharTriagem() {
    fecharTriagemSilenciosa();
    draw();
  }

  function fecharTriagemSilenciosa() {
    triagemSeq++;
    st.githubTriagem = null;
  }

  function filtrarTriagem(filtro: FiltroPr) {
    if (!st.githubTriagem) return;
    st.githubTriagem = { ...st.githubTriagem, filtro };
    draw();
  }

  /**
   * Lê a lista de repositórios da conta do `gh`. Zera antes: os dados da conta anterior não ficam à vista.
   * O Rust só devolve a conta que está valendo, e o cache das outras já foi apagado.
   */
  function loadGithubRepos() {
    const seq = ++reposSeq;
    st.githubRepos = { kind: "loading" };
    draw();
    void GithubContaBridge.inventario().then((r) => {
      if (!shown || seq !== reposSeq) return;
      st.githubRepos = r.ok
        ? { kind: "ready", inv: r.value }
        : { kind: "error", text: r.error };
      draw();
    });
  }

  /** "Copiar link" do PR ou comando de clone: copia para a área de transferência e mostra o aviso correspondente. */
  function copyPrLink(url: string, successMessage = t("Link copied")) {
    let copied: Promise<void> | undefined;
    try {
      copied = navigator.clipboard?.writeText(url);
    } catch {
      setFlash(t("Could not copy"));
      return;
    }
    if (!copied) {
      setFlash(t("Could not copy"));
      return;
    }
    void copied.then(
      () => setFlash(successMessage),
      () => setFlash(t("Could not copy")),
    );
  }

  /** A aba Meu dia: central operacional com Precisa de você, Em andamento, Nova tarefa e Tarefas (só o que já está em memória). */
  function drawDia(): HTMLElement {
    const now = Date.now();
    const agendaState: AgendaState = !IlhaInfo.loaded
      ? "lendo"
      : nothingConnected(IlhaInfo.sources)
        ? "desligada"
        : "ligada";
    const tarefas = mapPaneState(st.tasks, (items) =>
      tarefasDeHoje(items, todayIsoLocal()),
    );
    const rows = roundRows ?? currentRows();
    const precisa = precisaDeVoce({
      rows,
      pendingApproval: State.pendingApproval,
      pendingQuestions: st.pendingQuestions,
      waCards: whatsappCards(currentBoard()),
      liveChats: diaChats(),
      mailCards: mailCards(currentBoard()),
      liveMails: liveMail(),
      proposals: st.proposals,
      boardPending: pendencias(currentBoard()),
    });
    const liveSessionIds = State.tasks
      .map((x) => x.sessionId ?? "")
      .filter((sid) => sid.trim() !== "");
    const agentes = emAndamento(rows, {
      history: st.history,
      delegated: delegatedSessions(currentBoard()?.cards ?? []),
      liveSessionIds,
    });
    const tarefasData = paneData(tarefas);
    const agendaSemFalha =
      agendaState === "ligada" &&
      !IlhaInfo.sources.some(
        (src) => src.state === "reconnect" || src.state === "offline",
      );
    const tarefasAtivasDia =
      agendaSemFalha && tarefasData != null
        ? tarefasData.atrasadas.length + tarefasData.hoje.length
        : null;
    const nowDate = new Date(now);
    const balancoDevido = balancoSemanalDevido(
      nowDate,
      balancoConcluidoSemana(),
      State.settings.falaFecharDiaHora,
    );
    const balancoWeek = balancoDevido
      ? semanaDoBalanco(nowDate, State.settings.falaFecharDiaHora)
      : null;
    if (
      balancoWeek !== null &&
      st.balancoWeekKeyLoaded !== balancoWeek &&
      !st.balancoLoading
    ) {
      st.balancoLoading = true;
      void Promise.all([
        IlhaInfo.pastWeekEvents(nowDate).catch(() => null),
        Bridge.proativoOpenPromisesSummary(true).catch(() => null),
      ]).then(([pastEvents, openPromises]) => {
        st.balancoLoading = false;
        st.balancoWeekKeyLoaded = balancoWeek;
        st.balancoPastEvents = pastEvents;
        st.balancoOpenPromises = openPromises;
        draw();
      });
    }
    const balancoEvents =
      st.balancoWeekKeyLoaded === balancoWeek && st.balancoPastEvents != null
        ? st.balancoPastEvents
        : agendaSemFalha
          ? IlhaInfo.events
          : null;
    const balancoSemanal =
      balancoWeek !== null
        ? calcularBalancoSemanal({
            tasks: paneData(st.tasks) ?? [],
            cards: currentBoard()?.cards ?? [],
            promises:
              st.balancoWeekKeyLoaded === balancoWeek
                ? (st.balancoOpenPromises ?? [])
                : undefined,
            events: balancoEvents,
            now: nowDate,
          })
        : null;
    return diaTab({
      now,
      balancoSemanal,
      onBalancoDismiss: (weekKey) => concluirBalancoSemana(weekKey),
      onBalancoReschedule: (taskId, dueDate, previousDueDate = null) => {
        const dueLabel = formatarDiaSugeridoBalanco(dueDate);
        void TasksBridge.update({
          id: taskId,
          due_date: dueDate,
          clear_snooze: true,
        })
          .then(() => {
            setFlash(
              `Tarefa movida para ${dueLabel}.`,
              () => {
                void TasksBridge.update({
                  id: taskId,
                  due_date: previousDueDate,
                })
                  .then(() => {
                    setFlash("Prazo da tarefa restaurado.");
                    void loadTasks();
                  })
                  .catch((e) =>
                    setFlash(
                      userErrorText(e, "Não deu para desfazer a mudança."),
                    ),
                  );
              },
              "Desfazer",
            );
            void loadTasks();
          })
          .catch((e) =>
            setFlash(userErrorText(e, "Não deu para mover a tarefa.")),
          );
      },
      onBalancoDropTask: (taskId) => {
        void TasksBridge.delete(taskId)
          .then(() => {
            setFlash(
              "Tarefa removida.",
              () => {
                void TasksBridge.restore(taskId)
                  .then(() => {
                    setFlash("Tarefa restaurada.");
                    void loadTasks();
                  })
                  .catch((e) =>
                    setFlash(
                      userErrorText(e, "Não deu para restaurar a tarefa."),
                    ),
                  );
              },
              "Restaurar",
            );
            void loadTasks();
          })
          .catch((e) =>
            setFlash(userErrorText(e, "Não deu para remover a tarefa.")),
          );
      },
      onBalancoResolvePromise: (promise, previousColumn) => {
        const boardCard =
          promise.channel == null
            ? currentBoard()?.cards.find((c) => c.id === promise.id)
            : undefined;
        if (boardCard) {
          const priorColumn = previousColumn ?? boardCard.column;
          void PainelBridge.move(boardCard, "feito")
            .then((r) => {
              if (!r.ok) {
                setFlash(failureText(r.error));
                void loadBoard();
                return;
              }
              st.board = paneReady(r.value);
              setFlash(
                "Promessa marcada como resolvida.",
                () => {
                  const refreshed = currentBoard()?.cards.find(
                    (c) => c.id === boardCard.id,
                  );
                  if (!refreshed) return;
                  void PainelBridge.move(refreshed, priorColumn)
                    .then((ur) => {
                      if (!ur.ok) {
                        setFlash(failureText(ur.error));
                        void loadBoard();
                        return;
                      }
                      st.board = paneReady(ur.value);
                      setFlash("Promessa reaberta.");
                      drawToday();
                      draw();
                    })
                    .catch((e) =>
                      setFlash(
                        userErrorText(e, "Não deu para reabrir a promessa."),
                      ),
                    );
                },
                "Desfazer",
              );
              drawToday();
              draw();
            })
            .catch((e) =>
              setFlash(userErrorText(e, "Não deu para atualizar a promessa.")),
            );
          return;
        }
        void AvisosBridge.closePromise(promise.id, true)
          .then((res) => {
            if (!res.ok) {
              setFlash(
                userErrorText(res.error, "Não deu para atualizar a promessa."),
              );
              return;
            }
            setFlash("Promessa marcada como resolvida.");
            st.balancoOpenPromises = (st.balancoOpenPromises ?? []).filter(
              (p) => p.id !== promise.id,
            );
            draw();
            void Bridge.proativoOpenPromisesSummary(true)
              .then((fresh) => {
                if (fresh) {
                  st.balancoOpenPromises = fresh;
                  draw();
                }
              })
              .catch(() => {});
          })
          .catch((e) =>
            setFlash(userErrorText(e, "Não deu para atualizar a promessa.")),
          );
      },
      agenda: agendaHoje(IlhaInfo.events, now, tarefasAtivasDia),
      agendaState,
      permissaoCard: precisa.permissaoRow
        ? permissionCard(precisa.permissaoRow, true)
        : null,
      precisa: precisa.itens,
      needsFilter: st.diaNeedsFilter,
      needsExpanded: st.diaNeedsExpanded,
      onNeedsFilter: (filter) => {
        st.diaNeedsFilter = filter;
        st.diaNeedsExpanded = false;
        draw();
        const chip = Array.from(
          body.querySelectorAll<HTMLElement>(".pn-dia-filter"),
        ).find((el) => el.getAttribute("data-dia-filter") === filter);
        chip?.focus();
      },
      onNeedsToggleExpand: () => {
        st.diaNeedsExpanded = !st.diaNeedsExpanded;
        draw();
        body.querySelector<HTMLElement>(".pn-dia-needs-more")?.focus();
      },
      agentes,
      pauta: st.pauta,
      esperando: st.esperando,
      esperandoFilter: st.esperandoFilter,
      esperandoFeedback: st.esperandoFeedback,
      esperandoBusy: st.esperandoBusy,
      retryEsperando: retryPreparedActions,
      onEsperandoFilter: (filter) => {
        st.esperandoFilter = filter;
        draw();
      },
      onEsperandoExecute: (item, draftOverride) => {
        if (!item.decisionToken || st.esperandoBusy.has(item.id)) return;
        st.esperandoBusy.add(item.id);
        draw();
        void EsperandoVoceBridge.execute(
          item.id,
          item.decisionToken,
          draftOverride,
        )
          .then((res) => {
            if (!shown) return;
            if (!res.ok) {
              st.esperandoFeedback = res.error;
              return;
            }
            st.esperandoFeedback =
              res.value.card.receipt?.message ?? "Ação preparada pronta.";
            void loadPreparedActions();
            dispatchPreparedActionRoute(res.value.nextRoute, {
              kanban: () => select("whatsapp"),
              tasks: () => select("dia"),
              agenda: () => void Bridge.openSettingsWindow("agenda"),
              vigia: () => void Bridge.openSettingsWindow("vigia"),
              integrations: () =>
                void Bridge.openSettingsWindow("integrations"),
            });
          })
          .finally(() => {
            st.esperandoBusy.delete(item.id);
            if (shown) draw();
          });
      },
      onEsperandoAskLumen: (item) => {
        State.setPreparedActionContext(buildPreparedActionChatContext(item));
        openChat();
      },
      onEsperandoDismiss: (item) => {
        if (
          !canDismissAction(item, Date.now()) ||
          st.esperandoBusy.has(item.id)
        ) {
          return;
        }
        const token = item.decisionToken ?? "";
        st.esperandoBusy.add(item.id);
        draw();
        void EsperandoVoceBridge.dismiss(item.id, token)
          .then((res) => {
            if (!shown) return;
            st.esperandoFeedback = res.ok
              ? (res.value.receipt?.message ?? "Dispensado.")
              : res.error;
            void loadPreparedActions();
          })
          .finally(() => {
            st.esperandoBusy.delete(item.id);
            if (shown) draw();
          });
      },
      onEsperandoSnooze: (item, durationMs, feedback) => {
        if (!item.decisionToken || st.esperandoBusy.has(item.id)) return;
        st.esperandoBusy.add(item.id);
        draw();
        void EsperandoVoceBridge.snooze(item.id, item.decisionToken, durationMs)
          .then((res) => {
            if (!shown) return;
            if (!res.ok) {
              st.esperandoFeedback = res.error;
              return;
            }
            if (st.esperando.status === "ready") {
              st.esperando = {
                ...st.esperando,
                data: st.esperando.data.filter((p) => p.id !== item.id),
              };
            }
            st.esperandoFeedback = feedback;
            void loadPreparedActions();
          })
          .finally(() => {
            st.esperandoBusy.delete(item.id);
            if (shown) draw();
          });
      },
      onEsperandoReprepare: (item) => {
        if (st.esperandoBusy.has(item.id)) return;
        st.esperandoBusy.add(item.id);
        draw();
        void EsperandoVoceBridge.reprepare(item.id)
          .then((res) => {
            if (!shown) return;
            if (!res.ok) {
              st.esperandoFeedback = res.error;
              return;
            }
            st.esperandoFeedback =
              "Novo rascunho preparado com validade de 24 horas.";
            void loadPreparedActions();
          })
          .finally(() => {
            st.esperandoBusy.delete(item.id);
            if (shown) draw();
          });
      },
      onEsperandoConfirmTask: async (item, input) => {
        if (!item.decisionToken || st.esperandoBusy.has(item.id)) return;
        st.esperandoBusy.add(item.id);
        try {
          const res = await EsperandoVoceBridge.confirmTask(
            item.id,
            item.decisionToken,
            input,
          );
          if (!shown) return;
          if (!res.ok) {
            st.esperandoFeedback = res.error;
            throw new Error(res.error);
          }
          st.esperandoFeedback =
            res.value.card.receipt?.message ??
            "Tarefa salva após sua confirmação.";
          void loadTasks();
          void loadPreparedActions();
        } finally {
          st.esperandoBusy.delete(item.id);
        }
      },
      ...(() => {
        const memHandlers = createMemoryQueueHandlers({
          busy: st.esperandoBusy,
          isAlive: () => shown,
          setFeedback: (msg) => {
            st.esperandoFeedback = msg;
          },
          removeItem: (itemId) => {
            if (st.esperando.status === "ready") {
              st.esperando = {
                ...st.esperando,
                data: st.esperando.data.filter((p) => p.id !== itemId),
              };
            }
          },
          reload: () => {
            void loadPreparedActions();
          },
          draw: () => draw(),
        });
        return {
          onEsperandoConfirmMemory: memHandlers.onConfirmMemory,
          onEsperandoEditMemory: memHandlers.onEditMemory,
          onEsperandoForgetMemory: memHandlers.onForgetMemory,
        };
      })(),
      onEsperandoAskRadarLumen: (prompt) => openChat(prompt),
      retryPauta,
      openPauta: openPautaItem,
      cobrarPauta: (item) => void cobrarPautaItem(item),
      pautaCobrarBusy: st.pautaCobrarBusy,
      openPrecisa: (item) => {
        const target = item.target;
        if (target.area === "whatsapp") {
          st.waSelected = target.id;
          select("whatsapp");
        } else if (target.area === "email") {
          escolherEmail(target.id);
          select("email");
        } else if (target.area === "github") {
          st.githubSelected = target.key;
          select("github");
        } else if (target.area === "quadro") {
          const card = currentBoard()?.cards.find((c) => c.id === target.id);
          if (card) openBoardCard(card);
          else select("quadro");
        } else if (target.area === "agentes") {
          if (target.showCard) actions.showCardFor(target.id);
          else {
            st.agentSelected = target.id;
            select("agentes");
          }
        }
      },
      completePrecisaQuadro: (item) => {
        if (item.target.area === "quadro") {
          void completeBoardPending(item.target.id);
        }
      },
      questionBusy: st.questionBusy,
      questionReply: st.questionReply,
      dismissQuestionReply: () => {
        st.questionReply = null;
        draw(nextDiaNeedsFocusKey());
      },
      openChat: () => openChat(),
      answerQuestion: (question, answer) => {
        if (st.questionBusy.has(question.id)) return;
        const activeBusy = st.questionBusy;
        const knownQuestionIds = new Set(st.pendingQuestions.map((q) => q.id));
        activeBusy.add(question.id);
        st.questionReply = null;
        draw();
        void MochiBridge.answerQuestion(question.id, answer)
          .then((reply) => {
            const cleanReply = stripMochiToolMarkup(reply?.text ?? "");
            if (cleanReply) {
              const nextId = Math.max(
                Date.now(),
                State.chatHistory.reduce((max, m) => Math.max(max, m.id), 0) +
                  1,
              );
              State.chatHistory.push({
                id: nextId,
                role: "assistant",
                content: cleanReply,
              });
              chat?.sync();
            }
            if (!shown) return;
            st.pendingQuestions = st.pendingQuestions.filter(
              (q) => q.id !== question.id,
            );
            const hasNewQuestion = st.pendingQuestions.some(
              (q) => !knownQuestionIds.has(q.id),
            );
            if (cleanReply) {
              if (!hasNewQuestion) {
                st.questionReply = {
                  question: question.text,
                  text: cleanReply,
                };
                announce(questionReplyAnnouncement(cleanReply), {
                  politeness: "polite",
                });
              }
            } else {
              setFlash("Resposta enviada ao assistente.");
            }
          })
          .catch((err) => {
            if (!shown) return;
            setFlash(
              err instanceof Error
                ? err.message
                : "Não foi possível enviar a resposta.",
            );
          })
          .finally(() => {
            activeBusy.delete(question.id);
            st.questionBusy.delete(question.id);
            if (shown) draw();
          });
      },
      cancelQuestion: (questionId) => {
        if (st.questionBusy.has(questionId)) return;
        void MochiBridge.cancelQuestion(questionId).then(() => {
          st.pendingQuestions = st.pendingQuestions.filter(
            (q) => q.id !== questionId,
          );
          if (shown) draw(nextDiaNeedsFocusKey());
        });
      },
      openAgente: (row) => {
        if (row.canOpen) openAgent(row);
        else {
          st.agentSelected = row.id;
          st.agentToday = false;
          select("agentes");
        }
      },
      openRecent: (session) => defaultOpenRecent(session),
      openDelegated: (card) => openDelegatedSession(card),
      openAgentsToday: () => {
        st.agentToday = true;
        st.agentSelected = null;
        select("agentes");
      },
    });
  }

  function clearBoardHighlight() {
    if (highlightTimer !== null) {
      clearTimeout(highlightTimer);
      highlightTimer = null;
    }
    st.quadroHighlight = null;
  }

  function openBoardCard(card: KanbanCard) {
    if (card.column === "feito") st.quadroDone = true;
    clearBoardHighlight();
    st.quadroHighlight = card.id;
    highlightTimer = setTimeout(() => {
      highlightTimer = null;
      if (st.quadroHighlight === card.id) {
        st.quadroHighlight = null;
        if (shown && area === "quadro") draw();
      }
    }, 2600);
    select("quadro");
  }

  function quadroColumnsList(): TriageColumnList {
    const cards = currentBoard()?.cards ?? [];
    const tasks = paneData(st.tasks) ?? [];
    const todoGroups = groupTodosByColumn(tasks, todayIsoLocal());
    const cols = colunasDoQuadro(st.quadroDone);
    return cols.map((column) => ({
      column,
      cardIds: [
        ...todoGroups[column].map((item) => todoTriageId(item.id)),
        ...cards.filter((c) => c.column === column).map((c) => c.id),
      ],
    }));
  }

  function questionReplyAnnouncement(text: string): string {
    const normalized = text.replace(/\s+/g, " ").trim();
    const limit = 200;
    const summary =
      normalized.length > limit
        ? `${normalized.slice(0, limit - 1).trimEnd()}…`
        : normalized;
    return `Resposta do assistente: ${summary}`;
  }

  function nextDiaNeedsFocusKey(): string {
    const nextQ = st.pendingQuestions[0];
    if (nextQ) {
      if (nextQ.fields.length > 0) {
        const firstField = nextQ.fields[0];
        if (
          firstField.tipo === "escolha_multipla" &&
          (firstField.opcoes?.length ?? 0) > 0
        ) {
          return `dia:question:${nextQ.id}:field:${firstField.id}:opt:0`;
        }
        return `dia:question:${nextQ.id}:field:${firstField.id}`;
      }
      if (nextQ.options.length > 0) {
        return `dia:question:${nextQ.id}:opt:0`;
      }
      return `dia:question:${nextQ.id}:input`;
    }
    return "dia:needs:next";
  }

  function focusDiaNeedsOrTab(): void {
    const needsPane = body.querySelector(".pn-dia-needs") as HTMLElement | null;
    const nextInNeeds = needsPane ? (getFocusable(needsPane)[0] ?? null) : null;
    if (nextInNeeds) {
      nextInNeeds.focus();
    } else {
      focusTab();
    }
  }

  function findByFocusKey(key: string): HTMLElement | null {
    return (
      Array.from(body.querySelectorAll<HTMLElement>("[data-focus-key]")).find(
        (el) => el.getAttribute("data-focus-key") === key,
      ) ?? null
    );
  }

  function isDisabledEl(el: HTMLElement): boolean {
    return Boolean(
      (el as HTMLButtonElement).disabled || el.hasAttribute("disabled"),
    );
  }

  function focusByKey(key: string): boolean {
    const el = findByFocusKey(key);
    if (!el || isDisabledEl(el)) return false;
    el.focus();
    return true;
  }

  function focusQuadroColumnHeader(column?: KanbanColumn | null): boolean {
    const cols = Array.from(body.querySelectorAll<HTMLElement>(".pn-q-col"));
    const targetCol =
      (column
        ? cols.find((el) => el.getAttribute("data-column") === column)
        : null) ??
      cols[0] ??
      null;
    const headingEl = targetCol?.querySelectorAll<HTMLElement>("h2")[0] ?? null;
    if (!headingEl) return false;
    headingEl.focus();
    return true;
  }

  function focusQuadroCard(cardId: string | null, focusDom = true) {
    quadroTriage.setFocused(cardId);
    const allCards = Array.from(
      body.querySelectorAll?.(".pn-q-card") ?? [],
    ) as HTMLElement[];
    const firstId = allCards[0]?.getAttribute("data-card-id") ?? null;
    const hasCard =
      cardId !== null &&
      allCards.some((el) => el.getAttribute("data-card-id") === cardId);
    const tabbableId = hasCard ? cardId : firstId;
    let targetEl: HTMLElement | null = null;
    for (const el of allCards) {
      const id = el.getAttribute("data-card-id");
      const match = cardId !== null && id === cardId;
      el.classList.toggle("pn-q-card-focused", match);
      el.setAttribute("tabindex", id === tabbableId ? "0" : "-1");
      if (match) targetEl = el;
    }
    if (focusDom && targetEl) targetEl.focus?.();
  }

  function handleQuadroFocusout(event: Event) {
    const e = event as FocusEvent;
    const colsEl = body.querySelector?.(".pn-q-cols") as HTMLElement | null;
    const nextTarget = e.relatedTarget as Node | null;
    if (colsEl && nextTarget && colsEl.contains(nextTarget)) return;
    if (quadroTriage.focusedCardId !== null) {
      focusQuadroCard(null, false);
    }
  }

  function drawQuadro(): HTMLElement {
    const now = Date.now();
    const todayIso = todayIsoLocal(new Date(now));
    const view = abaQuadro({
      now,
      todayIso,
      boardState: st.board,
      tasksState: st.tasks,
      onRetryTasks: retryTasks,
      taskText: st.diaText,
      taskThinking: st.diaBusy && st.propostaDe === "quadro",
      taskProposal: st.propostaDe === "quadro" ? st.diaProposal : null,
      taskShortcuts: st.tasksShortcuts,
      taskEditing: st.propostaDe === "quadro" && st.diaEditing,
      taskError: st.propostaDe === "quadro" ? st.diaError : "",
      onTaskTyped: (text) => {
        st.diaText = text;
      },
      onTaskPropose: () => void proposeTask(st.diaText, "quadro"),
      onTaskCreate: (overrides) => void createTask(overrides),
      onTaskEditProposal: () => {
        st.diaEditing = true;
        draw();
      },
      onTaskConfirmed: () => void proposalConfirmed(),
      onTaskDiscardProposal: discardProposalToQuadro,
      onToggleTask: (item) => {
        if (item.done) {
          void TasksBridge.toggleDone(item.id, false).then(
            () => void loadTasks(),
            (err) => setFlash(failureText(err)),
          );
        } else {
          void finishTask(item);
        }
      },
      onSnoozeTask: (item) => void snoozeTask(item),
      onTomorrowTask: (item) => void rescheduleTaskTomorrow(item),
      onMoveTask: (item, to) => void moveTask(item, to),
      editingTaskId: st.editingTaskId,
      editingTaskSaving: st.editingTaskSaving,
      editingTaskError: st.editingTaskError,
      onOpenTask: (item) => {
        st.editingTaskId = st.editingTaskId === item.id ? null : item.id;
        st.editingTaskError = "";
        draw();
        if (st.editingTaskId === item.id) {
          const input = body.querySelector(
            ".pn-q-task-editor .pn-dia-edit-input",
          ) as HTMLInputElement | null;
          input?.focus();
        }
      },
      onSaveTask: (input) => void saveEditedTask(input),
      onCancelEditTask: () => {
        st.editingTaskId = null;
        st.editingTaskError = "";
        draw();
      },
      onOpenTaskInHub: (item) => void TasksBridge.openPage(item.id),
      showDone: st.quadroDone,
      busy,
      actionError: st.quadroActionError,
      onRetry: retryBoard,
      highlightCardId: st.quadroHighlight,
      focusedCardId: quadroTriage.focusedCardId,
      open: (card, to) => {
        if (to === "whatsapp") st.waSelected = card.id;
        if (to === "email") escolherEmail(card.id);
        if (to === "agentes") {
          const match = matchSessionCard(card, currentRows());
          if (match) {
            st.agentSelected = match.id;
            st.agentToday = false;
          } else {
            st.agentSelected = null;
            st.agentToday = true;
          }
        }
        if (card.kind === "tarefa") {
          const wanted = card.title.trim().toLocaleLowerCase("pt-BR");
          const taskItems = paneData(st.tasks) ?? [];
          const openTasks = taskItems.filter(
            (item) => !item.done && !item.deleted_at,
          );
          const allTasks = taskItems.filter((item) => !item.deleted_at);
          const matched =
            openTasks.find((item) => item.id === card.id) ??
            openTasks.find(
              (item) => item.text.trim().toLocaleLowerCase("pt-BR") === wanted,
            ) ??
            allTasks.find((item) => item.id === card.id) ??
            allTasks.find(
              (item) => item.text.trim().toLocaleLowerCase("pt-BR") === wanted,
            ) ??
            null;
          if (matched) {
            st.editingTaskId = matched.id;
            st.editingTaskError = "";
          } else {
            st.editingTaskId = null;
            st.diaText = card.title;
          }
          if (area !== "quadro") select("quadro");
          else draw();
          const focusTarget = (
            matched
              ? body.querySelector(".pn-q-task-editor .pn-dia-edit-input")
              : body.querySelector(".pn-q-task-input")
          ) as HTMLInputElement | null;
          focusTarget?.focus();
          return;
        }
        select(to);
      },
      move: (card, to) => void moveCard(card, to),
      orbit: st.orbit,
      orbitComplete: (card) => void completeOrbitCard(card),
      orbitReschedule: (card, dueOn, dueTime) =>
        void rescheduleOrbitCard(card, dueOn, dueTime),
      orbitRemind: (card, dueOn, dueTime) =>
        void remindOrbitCard(card, dueOn, dueTime),
      redraw: (focusKey) => draw(focusKey),
      toggleDone: () => {
        st.quadroDone = !st.quadroDone;
        draw();
      },
      onFocusCard: (cardId) => quadroTriage.setFocused(cardId),
      onDragStateChange: (dragging) => {
        if (dragging) {
          quadroTriage.startDrag("__panel__");
        } else {
          const { shouldFlushRefresh } = quadroTriage.endDrag();
          if (shouldFlushRefresh && shown && area === "quadro") {
            void refresh();
          }
        }
      },
    });
    const colsEl = view.querySelector?.(".pn-q-cols") as HTMLElement | null;
    colsEl?.addEventListener("focusout", handleQuadroFocusout);
    return view;
  }

  /** Depois de gravar no Orbit: o aviso (ou o conflito), o quadro e os tokens lidos de novo. */
  async function afterOrbitWrite(
    r: AskResult<OrbitActionResult>,
    okText: string,
  ) {
    if (r.ok) {
      fecharEditorOrbit();
      st.quadroActionError = "";
      setFlash(r.value.conflict ? conflictNote(r.value.current) : okText);
    } else {
      st.quadroActionError = failureText(r.error);
    }
    const b = await PainelBridge.board();
    if (!shown) return;
    if (b.ok) st.board = paneReady(b.value);
    const cards = await PainelBridge.orbitCards();
    if (!shown) return;
    st.orbit = {};
    if (cards.ok && Array.isArray(cards.value))
      for (const c of cards.value) st.orbit[c.id] = c;
    drawToday();
    draw();
  }

  /** "Concluir" num cartão do Orbit: o mesmo clique de aprovação da M1 e a gravação pelo MCP dele. */
  async function completeOrbitCard(card: OrbitCard) {
    if (busy) return;
    const previousColumns = quadroColumnsList();
    const previousColumn =
      currentBoard()?.cards.find((c) => c.id === card.id)?.column ?? null;
    busy = true;
    st.quadroActionError = "";
    draw();
    const r = await PainelBridge.orbitComplete(card);
    busy = false;
    if (!shown) return;
    await afterOrbitWrite(r, "Pendência concluída no Orbit.");
    if (!shown || area !== "quadro") return;
    if (r.ok) {
      const nextFocus = resolveAfterMoveFocus(
        previousColumns,
        quadroColumnsList(),
        card.id,
      );
      if (nextFocus) {
        focusQuadroCard(nextFocus, true);
      } else {
        focusQuadroColumnHeader(previousColumn);
      }
    } else if (!focusByKey(`quadro:orbit:${card.id}:done`)) {
      if (!focusByKey(`quadro:orbit:${card.id}:edit`)) {
        focusQuadroCard(card.id, true);
      }
    }
  }

  /** "Salvar prazo": muda data e hora no Orbit; data vazia tira o prazo. */
  async function rescheduleOrbitCard(
    card: OrbitCard,
    dueOn: string,
    dueTime: string,
  ) {
    if (busy) return;
    busy = true;
    st.quadroActionError = "";
    draw();
    const r = await PainelBridge.orbitReschedule(card, dueOn, dueTime);
    busy = false;
    if (!shown) return;
    await afterOrbitWrite(
      r,
      dueOn ? "Prazo atualizado no Orbit." : "Prazo removido no Orbit.",
    );
    if (!shown || area !== "quadro") return;
    const targetKey = r.ok
      ? `quadro:orbit:${card.id}:edit`
      : `quadro:orbit:${card.id}:save`;
    if (!focusByKey(targetKey) && !focusByKey(`quadro:orbit:${card.id}:edit`)) {
      focusQuadroCard(card.id, true);
    }
  }

  /** "Criar alarme": uma tarefa do Lumen com a data e a hora escolhidas. Nada é gravado no Orbit. */
  async function remindOrbitCard(
    card: OrbitCard,
    dueOn: string,
    dueTime: string,
  ) {
    if (busy) return;
    if (!dueOn || !dueTime) {
      st.quadroActionError = "Escolha a data e a hora do alarme.";
      draw(`quadro:orbit:${card.id}:${dueOn ? "time" : "date"}`);
      return;
    }
    busy = true;
    st.quadroActionError = "";
    draw();
    try {
      await TasksBridge.confirmProposal({
        text: `Orbit: ${card.title}`,
        due_date: dueOn,
        due_time: dueTime,
        alert_minutes: (st.tasksShortcuts ?? DEFAULT_SHORTCUT_SETTINGS)
          .default_alert_minutes,
      });
    } catch (err) {
      busy = false;
      if (!shown) return;
      st.quadroActionError = failureText(err);
      draw(`quadro:orbit:${card.id}:alarm`);
      return;
    }
    busy = false;
    if (!shown) return;
    fecharEditorOrbit();
    setFlash(
      `Alarme criado para ${dueOn.split("-").reverse().slice(0, 2).join("/")} ${dueTime}.`,
    );
    draw(`quadro:orbit:${card.id}:edit`);
    void loadTasks();
  }

  /** "Mover para…" na aba Quadro: o Rust devolve o quadro com os tokens novos; em erro, lê de novo. */
  async function moveCard(
    card: KanbanCard,
    to: KanbanColumn,
    opts?: { isUndo?: boolean; restoreFocus?: boolean },
  ) {
    if (busy) return;
    if (!canDropCard(card, to)) return;
    const previousColumns = quadroColumnsList();
    busy = true;
    st.quadroActionError = "";
    draw();
    const r = await PainelBridge.move(card, to);
    busy = false;
    if (!shown) return;
    if (r.ok) {
      st.board = paneReady(r.value);
      if (opts?.isUndo) {
        quadroTriage.clearUndo();
        setFlash(undoneBannerText(card.title, to));
      } else {
        quadroTriage.setUndo(recordMoveUndo(card, to));
        setFlash(
          movedBannerText(card.title, to),
          () => void undoBoardMove(),
          t("Undo"),
        );
      }
    } else {
      st.quadroActionError = failureText(r.error);
      const b = await PainelBridge.board();
      if (!shown) return;
      if (b.ok) st.board = paneReady(b.value);
    }
    draw();
    if (r.ok && opts?.restoreFocus && area === "quadro") {
      const nextFocus = opts.isUndo
        ? card.id
        : resolveAfterMoveFocus(previousColumns, quadroColumnsList(), card.id);
      if (nextFocus) focusQuadroCard(nextFocus, true);
    }
  }

  async function undoBoardMove() {
    if (busy || !shown) return;
    if (quadroTriage.pendingUndo?.kind === "todo") {
      await undoTaskMove(quadroTriage.pendingUndo);
      return;
    }
    const resolved = resolveUndoMove(quadroTriage.pendingUndo, currentBoard());
    if (!resolved) {
      quadroTriage.clearUndo();
      setFlash("");
      return;
    }
    await moveCard(resolved.card, resolved.to, {
      isUndo: true,
      restoreFocus: true,
    });
  }

  function handleQuadroKeydown(event: Event) {
    if (
      !shown ||
      area !== "quadro" ||
      chatOpen ||
      busy ||
      st.zoomKey ||
      zoomDialog.open ||
      handledQuadroKeys.has(event)
    )
      return;
    handledQuadroKeys.add(event);
    const e = event as KeyboardEvent;
    const cards = currentBoard()?.cards ?? [];
    const tasks = paneData(st.tasks) ?? [];
    const focusedCard = quadroTriage.focusedCardId
      ? (cards.find((c) => c.id === quadroTriage.focusedCardId) ?? null)
      : null;
    const focusedTodoTaskId =
      !focusedCard && quadroTriage.focusedCardId
        ? parseTodoTriageId(quadroTriage.focusedCardId)
        : null;
    const focusedTodoItem = focusedTodoTaskId
      ? (tasks.find((item) => item.id === focusedTodoTaskId) ?? null)
      : null;
    const focusedTodo =
      focusedTodoItem && quadroTriage.focusedCardId
        ? {
            id: quadroTriage.focusedCardId,
            item: focusedTodoItem,
            todayIso: todayIsoLocal(new Date()),
          }
        : null;
    const colsEl = body.querySelector?.(".pn-q-cols") as HTMLElement | null;
    const inBoardFocus = Boolean(
      colsEl && e.target && colsEl.contains(e.target as Node),
    );
    const action = resolveTriageShortcut({
      key: e.key,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      editable: isEditableTarget(e.target),
      inBoardFocus,
      columns: quadroColumnsList(),
      focusedCard,
      focusedTodo,
      hasUndo: quadroTriage.pendingUndo !== null,
    });
    if (!action) return;
    e.preventDefault();
    if (action.kind === "focus") {
      focusQuadroCard(action.cardId, true);
    } else if (action.kind === "move") {
      const targetTodoId = parseTodoTriageId(action.cardId);
      if (targetTodoId) {
        const targetTodo = tasks.find((item) => item.id === targetTodoId);
        if (targetTodo) {
          void moveTask(targetTodo, action.to, { restoreFocus: true });
        }
      } else {
        const target = cards.find((c) => c.id === action.cardId);
        if (target) void moveCard(target, action.to, { restoreFocus: true });
      }
    } else if (action.kind === "undo") {
      void undoBoardMove();
    }
  }

  /** "Pergunte ao Lumen": o chat abre dentro do painel, com o foco no campo. O mesmo histórico do chat da ilha. */
  function openChat(prefill?: string) {
    if (!shown) return;
    const trimmedPrefill =
      typeof prefill === "string" ? prefill.trim() || undefined : undefined;
    if (chatOpen) {
      chat?.sync();
      if (trimmedPrefill) {
        chat?.prefill?.(trimmedPrefill);
      } else {
        chat?.focus?.();
      }
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    chatTrigger =
      active && pn.contains(active) && !chatDrawer.contains(active)
        ? active
        : today.querySelector<HTMLElement>(".pn-ask");
    if (!chat) {
      chat = buildPrompt(() => chat?.sync(), {
        active: () => shown && chatOpen,
        embedded: true,
      });
      const card = chat.el.children[0] as HTMLElement;
      const close = h(
        "button",
        {
          type: "button",
          class: "pn-chat-close",
          "aria-label": t("Close"),
          title: t("Close"),
          onclick: () => closeChat(),
        },
        svg(ICONS.xmark, 12),
      );
      chatDrawer.append(close, card);
    }
    chatOpen = true;
    chatDrawer.classList.add("on");
    releaseChatTrap?.({ restoreFocus: false });
    releaseChatTrap = trapFocus(chatDrawer, {
      autoFocus: false,
      onEscape: () => {
        if (chat?.command?.("dismissOverlay")) return;
        closeChat();
      },
      shouldHandleEscape: () => !chatDrawer.querySelector(".chat-body.picking"),
      trigger: () => today.querySelector<HTMLElement>(".pn-ask"),
      inertTargets: [body, header],
      restoreFocus: () => {
        if (
          chatTrigger &&
          chatTrigger.isConnected !== false &&
          pn.contains(chatTrigger)
        ) {
          return chatTrigger;
        }
        return today.querySelector<HTMLElement>(".pn-ask");
      },
    });
    chat.sync();
    if (trimmedPrefill) {
      chat.prefill?.(trimmedPrefill);
    } else {
      chat.focus?.();
    }
  }

  function closeChat(restoreFocus = true) {
    if (!chatOpen) return;
    chatOpen = false;
    chatDrawer.classList.remove("on");
    const release = releaseChatTrap;
    releaseChatTrap = null;
    release?.({ restoreFocus });
    chatTrigger = null;
    chat?.sync();
  }

  /** A chave do que a aba GitHub mostra: muda quando a integração muda (sem timer). */
  function ghKey(): string {
    const info = State.integrations["integration_github"];
    const conn = githubConnection(info);
    const data =
      conn.kind === "ready"
        ? [
            conn.pulse,
            conn.stats,
            conn.activity?.total,
            conn.activity?.fetchedAt,
            conn.error,
          ]
        : conn.kind;
    return JSON.stringify([
      info?.configured ?? false,
      info?.error ?? null,
      data,
    ]);
  }

  /** O cartão de uma proposta: o texto congelado, onde ela está e, se o dono quiser, publicar (um clique) ou descartar. */
  function proposalDetail(p: Proposta): HTMLElement[] {
    const out: HTMLElement[] = [
      h("h2", {
        class: "pn-title",
        text: `${tipoDaProposta(p)} · ${alvoDaProposta(p)}`,
      }),
      h("div", { class: "pn-sub", text: p.titulo }),
      h("div", { class: "pn-small", text: situacaoDaProposta(p) }),
    ];
    if (p.recibo?.link)
      out.push(
        h("div", {
          class: "pn-small",
          text: t("Link: {link}", { link: p.recibo.link }),
        }),
      );
    if (p.aviso) out.push(h("div", { class: "pn-small", text: t(p.aviso) }));
    if (proposalError?.id === p.id)
      out.push(h("div", { class: "pn-small", text: proposalError.text }));
    if (!p.terminou && p.corpo)
      out.push(
        h("div", {
          class: "pn-small",
          text: t("The helper did not finish; this is what it had."),
        }),
      );
    if (p.corpo) out.push(h("div", { class: "pn-code", text: p.corpo }));
    if (p.diff) {
      out.push(h("div", { class: "pn-small", text: t("Proposed change") }));
      out.push(h("div", { class: "pn-code", text: p.diff }));
    }
    if (p.estado === "awaiting") {
      const refresh = (r: { ok: boolean; value?: unknown }) => {
        if (r.ok && Array.isArray(r.value))
          st.proposals = r.value as Proposta[];
        draw();
      };
      const buttons: HTMLElement[] = [];
      if (podePublicar(p)) {
        buttons.push(
          actionButton(t("Publish"), () => {
            proposalError = null;
            void AjudantesBridge.publicar(p.id).then((r) => {
              if (!r.ok) proposalError = { id: p.id, text: r.error };
              refresh(r);
              // A lista pode ter mudado por baixo (outro clique ou o Autônomo): relê para o cartão mostrar o recibo.
              void AjudantesBridge.propostas().then(refresh);
            });
          }),
        );
      }
      if (podeAbrirPrRascunho(p)) {
        // O clique de risco alto vem na ilha, toda vez; este botão só pede a prévia.
        buttons.push(
          actionButton(t("Open draft PR"), () => {
            proposalError = null;
            void AjudantesBridge.abrirPr(p.id).then((r) => {
              if (!r.ok) proposalError = { id: p.id, text: r.error };
              refresh(r);
              void AjudantesBridge.propostas().then(refresh);
            });
          }),
        );
      }
      buttons.push(
        actionButton(t("Discard"), () => {
          void AjudantesBridge.descartar(p.id).then(refresh);
        }),
      );
      out.push(h("div", { class: "pn-actions" }, ...buttons));
    }
    return out;
  }

  function permissionCard(row: AgentRow, compact = false): HTMLElement {
    const req = currentRequest(row);
    const card = h("div", {
      class: compact ? "pn-perm pn-perm-inline" : "pn-perm",
    });
    const askedQuestion = row.waiting === "question";
    // O cartão só tem os botões quando é a permissão que está à mostra na ilha agora: uma pergunta, a
    // fila e as ferramentas do Lumen continuam sendo respondidas no cartão da ilha.
    const inline =
      req !== null &&
      !askedQuestion &&
      req.coucouKind !== "mochi_tool" &&
      req.coucouKind !== "proativo_passo";
    if (req && req.requestId !== st.shownFor) {
      st.shownFor = req.requestId;
      shownAt = performance.now();
    }
    const label = askedQuestion
      ? stateLabel("question")
      : t("Permission requested");
    const headEl = h(
      "div",
      { class: "pn-perm-head" },
      compact ? null : svg(PATHS.bolt, 20, { fill: "currentColor" }),
      h("span", {
        text: compact ? `${row.name} · ${label}` : label,
      }),
    );
    if (inline && req) {
      const guarded = (d: "allow" | "deny") => () => {
        if (State.pendingApproval?.requestId !== req.requestId) return;
        if (performance.now() - shownAt < CLICK_GUARD_MS) return;
        actions.decide(d);
      };
      const acts = h(
        "div",
        { class: "pn-actions" },
        actionButton(t("Deny"), guarded("deny")),
        actionButton(t("Approve"), guarded("allow"), "primary"),
      );
      if (compact) {
        card.classList.add("pn-perm-compact");
        const line = req.command ? `${req.tool} · ${req.command}` : req.tool;
        card.append(
          h(
            "div",
            { class: "pn-perm-inline-main" },
            headEl,
            h("div", { class: "pn-code", text: line }),
          ),
          acts,
        );
      } else {
        card.append(headEl);
        card.append(h("div", { class: "pn-perm-tool", text: req.tool }));
        if (req.command)
          card.append(h("div", { class: "pn-code", text: req.command }));
        card.append(acts);
      }
    } else {
      card.append(headEl);
      card.append(
        h("div", {
          class: "pn-perm-tool",
          text:
            askedQuestion || !row.waitingTool
              ? t("Waiting for your answer. Reply on the island card.")
              : t("Waiting for you: {tool}. Approve on the island card.", {
                  tool: row.waitingTool,
                }),
        }),
      );
      card.append(
        h(
          "div",
          { class: "pn-actions" },
          actionButton(
            t("Show the card"),
            () => actions.showCardFor(row.id),
            "primary",
          ),
        ),
      );
    }
    return card;
  }

  /**
   * O humor da sessão só quando diz algo que a etiqueta do estado não diz: "Perguntou algo" (o turno
   * terminou com uma pergunta, e a etiqueta diria só "Terminou"). Os outros repetiam a etiqueta.
   */
  function moodTag(row: AgentRow): HTMLElement | null {
    if (row.mood !== "asked") return null;
    return h(
      "div",
      { class: `pn-mood ${row.mood}` },
      h("span", { class: "pn-mood-dot" }),
      h("span", { text: MOOD_LABEL[row.mood] }),
    );
  }

  /**
   * O cabeçalho de chips da sessão: o estado escrito e há quanto tempo ela mexeu pela última vez (o
   * fim do turno ou o último passo). A pasta do projeto já está no subtítulo, então não repete aqui.
   */
  function agentMeta(row: AgentRow): HTMLElement {
    const status = sessionStatus(row);
    const last =
      row.endedAt ??
      [...row.activityTimes].reverse().find((x): x is number => x !== null) ??
      null;
    return h(
      "div",
      { class: "pn-chips pn-meta" },
      h("span", {
        class: `pn-chip-status ${status}`,
        text: statusLabel(status),
      }),
      last !== null
        ? h("span", { class: "pn-chip", text: ageLabel(last) })
        : null,
    );
  }

  function agentDetail(row: AgentRow): HTMLElement[] {
    const out: HTMLElement[] = [
      h("h2", { class: "pn-title", text: row.name }),
      h("div", {
        class: "pn-sub",
        text:
          row.title ||
          row.folder ||
          (row.doing ? resumoDoPasso(row.doing) : stateLabel(row.state)),
      }),
      agentMeta(row),
    ];
    const mood = moodTag(row);
    if (mood) out.push(mood);
    // Só Claude Code e Codex têm a conta de tokens de hoje (tokensDeHoje, o mesmo número da aba Agentes).
    const hoje = tokensDeHoje(st.todayUsage).find((x) => x.name === row.name);
    if (hoje)
      out.push(
        h("div", {
          class: "pn-small pn-agent-hoje",
          text: t("Today: {usage}", { usage: hoje.value }),
        }),
      );
    if (row.waiting) out.push(permissionCard(row));
    if (!row.waiting && sessionStatus(row) === "ended") {
      out.push(
        h(
          "div",
          { class: "pn-done" },
          h(
            "div",
            { class: "pn-done-head" },
            svg(ICONS.check, 22, { stroke: 2.6 }),
            h("span", { text: t("Session completed") }),
          ),
          row.finalLine
            ? h("div", { class: "pn-done-text", text: row.finalLine })
            : null,
          row.endedAt
            ? h("div", {
                class: "pn-done-at",
                text: t("Completed at {time}", { time: clock(row.endedAt) }),
              })
            : null,
        ),
      );
    }
    const steps = row.activity;
    const activity = h(
      "div",
      { class: "pn-activity" },
      h(
        "div",
        { class: "pn-activity-head" },
        h("span", { class: "pn-dot-c", style: `background:${row.color}` }),
        h("span", { text: t("Session activity") }),
      ),
    );
    if (steps.length === 0)
      activity.append(
        h("div", { class: "pn-small", text: t("No activity recorded yet.") }),
      );
    else {
      const list = h("div", { class: "pn-steps" });
      steps.forEach((s, i) => {
        const at = row.activityTimes[i] ?? null;
        const step = h("div", {
          class:
            i === steps.length - 1 && sessionStatus(row) === "working"
              ? "pn-step now"
              : "pn-step",
        });
        if (at !== null)
          step.append(h("span", { class: "pn-step-at", text: clock(at) }));
        step.append(
          h("span", { class: "pn-step-text", text: resumoDoPasso(s) }),
        );
        list.append(step);
      });
      activity.append(list);
    }
    out.push(activity);
    if (row.canOpen)
      out.push(
        h(
          "div",
          { class: "pn-actions" },
          actionButton(t("Open"), () => openAgent(row)),
        ),
      );
    return out;
  }

  function draw(explicitFocusKey?: string) {
    cancelNanobotDeltaFrame();
    State.painelNanobotVisible = false;
    st.waDirty = false;
    st.tabSignature = currentTabSignature();
    // Quem está no fim (ou acabou de abrir a conversa) continua no fim; quem subiu fica onde estava.
    const old = body.querySelector(".pn-messages") as HTMLElement | null;
    const before = old?.scrollTop ?? 0;
    const stick =
      st.scrollEnd ||
      !old ||
      old.scrollHeight - old.scrollTop - old.clientHeight < 80;
    const oldNbLog = body.querySelector(".pn-nb-log") as HTMLElement | null;
    const beforeNbLog = oldNbLog?.scrollTop ?? 0;
    const stickNbLog =
      st.scrollEnd ||
      !oldNbLog ||
      oldNbLog.scrollHeight -
        oldNbLog.scrollTop -
        (oldNbLog.clientHeight || 0) <
        80;
    // O campo da nova sessão grande é reposto a cada desenho: quem digitava nele continua digitando.
    const active = document.activeElement as HTMLElement | null;
    const keepTabFocus = Boolean(active && tabs.contains(active));
    const keepFocus =
      bigLaunch && active && bigLaunch.el.contains(active) ? active : null;
    const keepFocusKey =
      explicitFocusKey ??
      (active && body.contains(active)
        ? (active.getAttribute?.("data-focus-key") ?? null)
        : null);
    const keepDiaFilter =
      area === "dia" && active && body.contains(active)
        ? active.getAttribute?.("data-dia-filter")
        : null;
    heading.textContent = AREA_NAMES[area]();
    drawTabs();
    if (keepTabFocus && !explicitFocusKey) focusTab();
    drawToday();
    drawPills();
    drawFlash();
    mediaObserver?.disconnect();
    avatarNodes.clear();
    if (area !== "agentes") destroyNanobotController();
    preserveFocusAroundRedraw(
      body,
      () => {
        clear(body);
        body.append(
          area === "dia"
            ? drawDia()
            : area === "quadro"
              ? drawQuadro()
              : area === "whatsapp"
                ? drawWhatsapp()
                : area === "email"
                  ? drawMail()
                  : area === "github"
                    ? drawGithub()
                    : drawAgents(),
        );
        if (keepFocus && body.contains(keepFocus)) keepFocus.focus();
        else if (keepFocusKey) {
          const restored = findByFocusKey(keepFocusKey);
          if (restored && !isDisabledEl(restored)) {
            restored.focus();
          } else if (
            keepFocusKey.endsWith(":clear-filters") ||
            keepFocusKey.startsWith("mail:from:")
          ) {
            (
              body.querySelector<HTMLElement>(".pn-chip") ??
              body.querySelector<HTMLElement>(".pn-search")
            )?.focus();
          } else if (
            area === "agentes" &&
            (keepFocusKey.startsWith("nanobot:picker:") ||
              keepFocusKey.startsWith("nanobot:provider:"))
          ) {
            if (st.nanobot.pickerOpen) {
              if (!focusByKey("nanobot:picker:close")) {
                focusByKey("nanobot:model-btn");
              }
            } else {
              focusByKey("nanobot:model-btn");
            }
          } else if (area === "agentes" && keepFocusKey === "nanobot:input") {
            if (!focusByKey("nanobot:action")) {
              focusByKey("nanobot:model-btn");
            }
          } else if (
            area === "agentes" &&
            (keepFocusKey === "nanobot:action" ||
              keepFocusKey === "nanobot:clear")
          ) {
            if (!focusByKey("nanobot:input")) {
              focusByKey("nanobot:model-btn");
            }
          } else if (
            area === "dia" &&
            (keepFocusKey === "dia:needs:next" ||
              keepFocusKey.startsWith("dia:question:") ||
              keepFocusKey.startsWith("dia:question-reply:"))
          ) {
            focusDiaNeedsOrTab();
          } else {
            const orbitMatch =
              /^quadro:orbit:(.+):(date|time|alarm|save|done|edit)$/.exec(
                keepFocusKey,
              );
            if (orbitMatch && area === "quadro") {
              const orbitId = orbitMatch[1];
              if (!focusByKey(`quadro:orbit:${orbitId}:edit`)) {
                const firstCardId = quadroColumnsList().find(
                  (col) => col.cardIds.length > 0,
                )?.cardIds[0];
                if (firstCardId) {
                  focusQuadroCard(firstCardId, true);
                } else {
                  focusQuadroColumnHeader();
                }
              }
            }
          }
        } else if (keepDiaFilter && area === "dia") {
          Array.from(body.querySelectorAll<HTMLElement>(".pn-dia-filter"))
            .find((el) => el.getAttribute("data-dia-filter") === keepDiaFilter)
            ?.focus();
        }
      },
      {
        fallback: () => tabs.querySelector(".pn-tab.on") as HTMLElement | null,
      },
    );
    threadPin?.destroy();
    threadPin = null;
    const thread = body.querySelector(".pn-messages") as HTMLElement | null;
    if (thread) {
      // O pin segue o fim enquanto fotos carregam e a ilha muda de tamanho.
      if (stick) {
        threadPin = pinToBottom(thread);
        threadPin.stick();
      } else thread.scrollTop = before;
      st.scrollEnd = false;
    }
    const nbLog = body.querySelector(".pn-nb-log") as HTMLElement | null;
    if (nbLog) {
      if (stickNbLog) nbLog.scrollTop = nbLog.scrollHeight;
      else nbLog.scrollTop = beforeNbLog;
      st.scrollEnd = false;
    }
    syncLiveTimer();
  }

  // ── Ações ──

  /** O pulso e "Sua atividade": o Rust só busca o que está velho ou nunca veio. */
  function refreshGithub() {
    void Bridge.githubRefresh("pulse");
    void Bridge.githubRefresh("activity");
  }

  function select(next: PainelArea) {
    area = next;
    nav.area = next;
    if (next !== "quadro") clearBoardHighlight();
    if (next !== "dia") {
      diaRedrawDeferred = false;
      st.editingTaskId = null;
      st.editingTaskError = "";
    }
    if (next !== "whatsapp") {
      closeZoom(false);
      markOpen(null);
      st.waReadAllArmed = false;
    }
    setFlash("");
    st.mailFailed = null;
    st.scrollEnd = true;
    draw();
    if (!shown) return;
    if (next === "dia") {
      void loadProposals();
    }
    if (next === "quadro") {
      void loadBoard();
    }
    if (next === "email") {
      void loadMailState();
      void loadMailBody();
    }
    if (next === "github") {
      if (!st.githubAsked) {
        st.githubAsked = true;
        refreshGithub();
      }
      void loadProposals();
    }
    if (next === "agentes") {
      void loadNanobot();
    }
    if (next === "whatsapp") {
      void loadMessages();
      const liveBefore = selectedLiveChat();
      if (liveBefore) void loadLive();
      void loadChats().then(() => {
        if (!shown || area !== "whatsapp") return;
        const liveAfter = selectedLiveChat();
        if (liveAfter && liveAfter !== liveBefore) void loadLive();
      });
      void loadIgnored();
    }
  }

  async function approveCard(card: KanbanCard, text: string) {
    if (busy) return;
    busy = true;
    setFlash(t("Approving…"));
    draw();
    const r = await PainelBridge.approve(card, text);
    busy = false;
    if (!shown) return;
    if (r.ok) {
      st.board = paneReady(r.value);
      setFlash(t("Confirmation window opened. Confirm the sending there."));
      clearCardDraft(card.id);
      keepSelection();
      draw();
    } else {
      setFlash(t("Could not approve: {error}", { error: r.error }));
      draw();
      await refresh();
    }
  }

  async function mailAction(card: KanbanCard, what: "reply" | "open") {
    const r =
      what === "reply"
        ? await PainelBridge.mailReply(card)
        : await PainelBridge.mailOpen(card);
    setFlash(
      r.ok
        ? what === "reply"
          ? t("Reply draft opened. Nothing was sent.")
          : ""
        : r.error,
    );
  }

  async function openLiveMail(m: MailMessage) {
    try {
      await MailBridge.openChecked(m);
      setFlash("");
    } catch (err) {
      setFlash(
        userErrorText(err, "Não foi possível abrir o e-mail.", {
          context: "painel.openLiveMail",
        }),
      );
    }
  }

  async function replyLiveMail(m: MailMessage) {
    try {
      await MailBridge.openChecked(m, true);
      if (shown) setFlash(t("Reply draft opened. Nothing was sent."));
    } catch (err) {
      if (shown) {
        setFlash(
          userErrorText(err, "Não foi possível abrir o rascunho de resposta.", {
            context: "painel.replyLiveMail",
          }),
        );
      }
    }
  }

  async function deleteMail(card: KanbanCard) {
    const r = await PainelBridge.mailDelete(card);
    if (!shown) return;
    if (!r.ok) return setFlash(r.error);
    st.mailSelected = null;
    st.mailBody = paneLoading();
    st.mailFailed = null;
    setFlash(t("Moved to Deleted items."), () => void undeleteMail());
    await refresh();
  }

  /** Excluir um e-mail não lido da caixa: vai para Excluídos (dá para desfazer) e sai da lista. */
  async function deleteLiveMail(m: MailMessage) {
    try {
      await MailBridge.actChecked(m, "delete");
    } catch (err) {
      return setFlash(
        userErrorText(err, "Não foi possível excluir o e-mail.", {
          context: "painel.deleteLiveMail",
        }),
      );
    }
    if (!shown) return;
    const id = mailLiveId(m);
    st.deletedLive.add(id);
    st.mailSelected = null;
    st.mailBody = paneLoading();
    st.mailFailed = null;
    keepSelection();
    setFlash(t("Moved to Deleted items."), () => void undeleteLiveMail(m));
    draw();
    void loadMailBody();
  }

  async function undeleteLiveMail(m: MailMessage) {
    try {
      await MailBridge.actChecked(m, "undelete");
    } catch (err) {
      return setFlash(
        userErrorText(err, "Não foi possível restaurar o e-mail.", {
          context: "painel.undeleteLiveMail",
        }),
      );
    }
    if (!shown) return;
    st.deletedLive.delete(mailLiveId(m));
    setFlash(t("Back in the inbox."));
    keepSelection();
    draw();
  }

  async function undeleteMail() {
    const r = await PainelBridge.mailUndelete();
    if (!shown) return;
    setFlash(r.ok ? t("Back in the inbox.") : r.error);
    if (r.ok) await refresh();
  }

  async function summarizeInbox() {
    if (st.mailBusy) return;
    const guard = captureSessionGuard();
    st.mailMode = "summary";
    st.mailBusy = "summary";
    st.summaryError = "";
    setFlash("");
    draw();
    let result: InboxSummaryResult | null = null;
    let failure = "";
    try {
      result = await MailBridge.summarizeInbox(INBOX_LIMIT);
    } catch (err) {
      failure = userErrorText(
        err,
        "Não foi possível resumir a caixa de e-mail.",
        {
          context: "painel.summarizeInbox",
        },
      );
    }
    // Escondido ou sessão reaberta: nada é guardado nem limpa o busy da nova sessão.
    if (!guard.isCurrent()) return;
    st.mailBusy = null;
    st.summary = result;
    st.summaryError = failure;
    if (failure) setFlash(failure);
    draw();
  }

  async function runTriage() {
    if (st.mailBusy) return;
    const guard = captureSessionGuard();
    st.mailMode = "triage";
    st.mailBusy = "triage";
    st.triageError = "";
    setFlash("");
    draw();
    let result: ClassifyResult | null = null;
    let failure = "";
    try {
      result = await MailBridge.classify(INBOX_LIMIT);
    } catch (err) {
      failure = userErrorText(
        err,
        "Não foi possível fazer a triagem dos e-mails.",
        {
          context: "painel.runTriage",
        },
      );
    }
    if (!guard.isCurrent()) return;
    st.mailBusy = null;
    st.triage = result;
    st.triageError = failure;
    if (failure) setFlash(failure);
    draw();
  }

  function openTriage(item: ClassifiedMail) {
    const m = item.message;
    const sender = senderName(m);
    const byName = mailKey(sender, m.subject);
    const byAddr = mailKey(m.address, m.subject);
    const card =
      mailCards(currentBoard()).find(
        (c) =>
          c.mail !== null &&
          (mailKey(c.mail.sender, c.mail.subject) === byName ||
            mailKey(c.mail.sender, c.mail.subject) === byAddr),
      ) ?? null;
    if (card) {
      pickMail({
        id: card.id,
        card,
        message: null,
        sender: card.mail?.sender ?? card.title,
        subject: card.mail?.subject || card.title,
        at: card.lastTs,
        unread: false,
        tag: triageTag(item),
      });
      return;
    }
    pickMail({
      id: mailLiveId(m),
      card: null,
      message: m,
      sender,
      subject: m.subject,
      at: m.date,
      unread: m.unread,
      tag: triageTag(item),
    });
  }

  async function deleteTriage(item: ClassifiedMail) {
    if (!st.triage) return;
    try {
      await MailBridge.actChecked(item.message, "delete");
    } catch (err) {
      return setFlash(
        userErrorText(err, "Não foi possível excluir o e-mail da triagem.", {
          context: "painel.deleteTriage",
        }),
      );
    }
    if (!shown || !st.triage) return;
    const at = st.triage.items.findIndex(
      (x) => messageId(x.message) === messageId(item.message),
    );
    if (at >= 0)
      st.triage = {
        ...st.triage,
        items: st.triage.items.filter((_, i) => i !== at),
      };
    setFlash(t("Moved to Deleted items."), () => void undeleteTriage(item, at));
    draw();
  }

  async function undeleteTriage(item: ClassifiedMail, at: number) {
    try {
      await MailBridge.actChecked(item.message, "undelete");
    } catch (err) {
      return setFlash(
        userErrorText(err, "Não foi possível restaurar o e-mail.", {
          context: "painel.undeleteTriage",
        }),
      );
    }
    if (!shown || !st.triage) return;
    const items = [...st.triage.items];
    items.splice(Math.max(0, at), 0, item);
    st.triage = { ...st.triage, items };
    setFlash(t("Back in the inbox."));
    draw();
  }

  function openAgent(row: AgentRow) {
    const x = task(row.id);
    if (!x) return;
    if (x.id === "agent_claude-desktop") void Bridge.openClaudeDesktop();
    else void Bridge.openSession(x.sessionId ?? null, x.sessionCwd ?? null);
  }

  // ── Meu dia: tarefas do Lumen (lidas ao abrir o painel e depois de cada comando; nenhum timer) ──

  /** Lê as tarefas de novo: ao abrir o painel e depois de concluir, adiar ou criar uma. */
  async function loadTasks() {
    // A pauta de hoje e a fila "Esperando você" dependem do estado vivo: relê junto, sem timer.
    void loadPauta();
    void loadPreparedActions();
    if (!IS_TAURI) {
      st.tasks = paneReady([]);
      st.tasksShortcuts = null;
      drawToday();
      if (area === "dia") requestDiaRedraw();
      else if (area === "quadro") draw();
      return;
    }
    try {
      const snap = await TasksBridge.stateOrThrow();
      if (!shown) return;
      st.tasks = paneReady(snap?.items ?? []);
      st.tasksShortcuts = snap?.shortcuts ?? null;
    } catch (err) {
      if (!shown) return;
      st.tasks = paneError(failureText(err));
    }
    drawToday();
    if (area === "dia") requestDiaRedraw();
    else if (area === "quadro") draw();
  }

  function retryTasks() {
    st.tasks = paneLoading();
    draw();
    void loadTasks();
  }

  /** AP01.2: a pauta de hoje para o Meu dia. Só lê (o aviso do dia não muda); fora do app, vazia. */
  async function loadPauta() {
    if (!IS_TAURI) {
      st.pauta = paneReady({ itens: [], indisponiveis: [] });
      requestDiaRedraw();
      return;
    }
    const r = await VigiaBridge.pautaDoDia();
    if (!shown) return;
    st.pauta = r.ok
      ? paneReady({
          ...r.value,
          itens: r.value?.itens ?? [],
          indisponiveis: r.value?.indisponiveis ?? [],
        })
      : paneError(r.error);
    requestDiaRedraw();
  }

  function retryPauta() {
    st.pauta = paneLoading();
    draw();
    void loadPauta();
  }

  /** Lê a fila unificada "Esperando você" sob demanda (ao abrir o painel ou em evento do Rust; zero timer). */
  async function loadPreparedActions() {
    if (!IS_TAURI) {
      st.esperando = paneReady([]);
      requestDiaRedraw();
      return;
    }
    const mine = st;
    const seq = ++preparedLoadSeq;
    const r = await EsperandoVoceBridge.list();
    if (!shown || st !== mine || seq !== preparedLoadSeq) return;
    st.esperando = r.ok ? paneReady(r.value ?? []) : paneError(r.error);
    requestDiaRedraw();
  }

  function retryPreparedActions() {
    st.esperando = paneLoading();
    draw();
    void loadPreparedActions();
  }

  /**
   * "Abrir" de um item da pauta (AP01.2): tarefa vai ao Hub em Tarefas; compromisso, à agenda do Hub;
   * nota, ao Anotador do Hub; promessa, aos Avisos do Hub (focando o cartão); conversa, à aba
   * Conversas do painel pelo id do cartão. Origem ambígua só abre a conversa: não cria compromisso
   * nem tarefa.
   */
  function openPautaItem(item: ItemPautaDia) {
    const acao = acaoDaPauta(item);
    if (!acao) return;
    if (acao.area === "tarefa") {
      void TasksBridge.openPage(acao.taskId);
    } else if (acao.area === "agenda") {
      void Bridge.openSettingsWindow("agenda");
    } else if (acao.area === "nota") {
      void Bridge.openSettingsWindow("notes");
    } else if (acao.area === "email") {
      void cobrarPautaItem(item);
    } else if (acao.area === "promessa") {
      void AvisosBridge.openPromise(acao.promessaId);
    } else {
      st.waSelected = acao.cartaoId;
      select("whatsapp");
    }
  }

  /**
   * "Cobrar" de um item aguardando resposta na pauta (L-DU10):
   * - WhatsApp: cria rascunho local no quadro via `proativo_followup_draft` (nunca envia).
   * - E-mail pessoal: salva rascunho de resposta via `vigia_pauta_cobrar_email` e abre a URL (nunca envia).
   */
  async function cobrarPautaItem(item: ItemPautaDia) {
    const cobrar = cobrarDaPauta(item);
    if (!cobrar) return;
    const busyKey = item.id;
    if (st.pautaCobrarBusy.has(busyKey)) return;
    const guard = captureSessionGuard();
    st.pautaCobrarBusy.add(busyKey);
    draw();
    try {
      if (cobrar.fonte === "conversa") {
        const r = await VigiaBridge.cobrarConversa(cobrar.cartaoId);
        if (!guard.isCurrent()) return;
        if (!r.ok) {
          setFlash(r.error);
          return;
        }
        setFlash(
          t("Follow-up draft prepared in the conversation. Nothing was sent."),
        );
        void loadBoard();
        return;
      }
      const r = await VigiaBridge.cobrarEmail(cobrar.emailId);
      if (!guard.isCurrent()) return;
      if (!r.ok) {
        setFlash(r.error);
        return;
      }
      setFlash(
        r.value?.note ||
          t(
            "Draft saved in your personal account for you to review. Nothing was sent.",
          ),
      );
    } catch (err) {
      if (!guard.isCurrent()) return;
      setFlash(failureText(err));
    } finally {
      if (guard.isCurrent()) {
        st.pautaCobrarBusy.delete(busyKey);
        draw();
      }
    }
  }

  /** Uma falha do comando normalizada em pt-BR simples. */
  function failureText(
    err: unknown,
    fallback = "Não foi possível concluir a ação no painel.",
  ): string {
    return userErrorText(err, fallback, { context: "painel.action" });
  }

  async function moveTask(
    item: TodoItem,
    to: KanbanColumn,
    opts?: { restoreFocus?: boolean },
  ) {
    if (busy) return;
    const transition = planTodoColumnTransition(item, to, new Date());
    if (!transition) return;
    const previousColumns = quadroColumnsList();
    const triageKey = todoTriageId(item.id);
    if (st.editingTaskId === item.id) {
      st.editingTaskId = null;
      st.editingTaskError = "";
    }
    busy = true;
    st.quadroActionError = "";
    draw();
    let spawnedOccurrenceId: string | null = null;
    try {
      ({ spawnedOccurrenceId } = await executeTodoColumnTransition(transition));
    } catch (err) {
      busy = false;
      if (!shown) return;
      st.quadroActionError = failureText(err);
      await loadTasks();
      return;
    }
    busy = false;
    if (!shown) return;
    quadroTriage.setUndo(
      recordTodoMoveUndo(item, transition, spawnedOccurrenceId),
    );
    setFlash(
      movedBannerText(item.text, to),
      () => void undoBoardMove(),
      t("Undo"),
    );
    await loadTasks();
    if (!shown) return;
    if (opts?.restoreFocus && area === "quadro") {
      const nextFocus = resolveAfterMoveFocus(
        previousColumns,
        quadroColumnsList(),
        triageKey,
      );
      if (nextFocus) focusQuadroCard(nextFocus, true);
    }
  }

  async function undoTaskMove(entry: PendingTodoMoveUndo) {
    if (busy || !shown) return;
    busy = true;
    st.quadroActionError = "";
    draw();
    try {
      await undoTodoColumnTransition(entry);
    } catch (err) {
      busy = false;
      if (!shown) return;
      st.quadroActionError = failureText(err);
      await loadTasks();
      return;
    }
    busy = false;
    if (!shown) return;
    quadroTriage.clearUndo();
    setFlash(undoneBannerText(entry.title, entry.from));
    await loadTasks();
    if (!shown) return;
    if (area === "quadro") {
      focusQuadroCard(todoTriageId(entry.taskId), true);
    }
  }

  /** "Concluir": o aviso traz "Desfazer", que reabre a tarefa (e remove ocorrência futura se recorrente). */
  async function finishTask(item: TodoItem) {
    if (st.editingTaskId === item.id) {
      st.editingTaskId = null;
      st.editingTaskError = "";
    }
    let outcome: ToggleDoneOutcome | undefined;
    try {
      outcome = await TasksBridge.toggleDone(item.id, true);
    } catch (err) {
      return setFlash(failureText(err));
    }
    if (!shown) return;
    const spawnedId = outcome?.next_occurrence?.id ?? null;
    setFlash(
      t("Task done"),
      () => void reopenTask(item.id, spawnedId),
      t("Undo"),
    );
    await loadTasks();
  }

  /** Salva edição inline de uma tarefa do Meu dia sem abrir o Hub. */
  async function saveEditedTask(input: UpdateTaskInput) {
    if (st.editingTaskSaving) return;
    const trimmed = input.text?.trim() ?? "";
    if (!trimmed) {
      st.editingTaskError = "Informe um título para a tarefa.";
      draw();
      return;
    }
    st.editingTaskSaving = true;
    st.editingTaskError = "";
    draw();
    try {
      await TasksBridge.update({ ...input, text: trimmed });
    } catch (err) {
      if (!shown) return;
      st.editingTaskSaving = false;
      st.editingTaskError = failureText(err);
      draw();
      return;
    }
    if (!shown) return;
    st.editingTaskSaving = false;
    st.editingTaskId = null;
    st.editingTaskError = "";
    setFlash(t("Task saved."));
    await loadTasks();
  }

  /** Conclui uma pendência do quadro direto em "Precisa de você", com aviso de desfazer. */
  async function completeBoardPending(cardId: string) {
    if (busy) return;
    const card = currentBoard()?.cards.find((c) => c.id === cardId);
    if (!card) return;
    const previousColumn = card.column;
    busy = true;
    draw();
    const r = await PainelBridge.move(card, "feito");
    busy = false;
    if (!shown) return;
    if (r.ok) {
      st.board = paneReady(r.value);
      setFlash(
        "Pendência concluída",
        () => void undoBoardPending(card.id, previousColumn),
        t("Undo"),
      );
      drawToday();
      draw();
    } else {
      setFlash(failureText(r.error));
      const b = await PainelBridge.board();
      if (!shown) return;
      if (b.ok) st.board = paneReady(b.value);
      draw();
    }
  }

  async function undoBoardPending(
    cardId: string,
    previousColumn: KanbanColumn,
  ) {
    if (busy) return;
    const card = currentBoard()?.cards.find((c) => c.id === cardId);
    if (!card) return;
    busy = true;
    draw();
    const r = await PainelBridge.move(card, previousColumn);
    busy = false;
    if (!shown) return;
    if (r.ok) {
      st.board = paneReady(r.value);
      setFlash("Pendência reaberta");
      drawToday();
      draw();
    } else {
      setFlash(failureText(r.error));
      const b = await PainelBridge.board();
      if (!shown) return;
      if (b.ok) st.board = paneReady(b.value);
      draw();
    }
  }

  async function reopenTask(id: string, spawnedOccurrenceId?: string | null) {
    try {
      if (spawnedOccurrenceId) {
        await TasksBridge.undoComplete(id, spawnedOccurrenceId);
      } else {
        await TasksBridge.toggleDone(id, false);
      }
    } catch (err) {
      return setFlash(failureText(err));
    }
    if (!shown) return;
    setFlash(t("Task reopened"));
    await loadTasks();
  }

  async function snoozeTask(item: TodoItem) {
    try {
      await TasksBridge.snooze(item.id, SNOOZE_MINUTES);
    } catch (err) {
      return setFlash(failureText(err));
    }
    if (!shown) return;
    setFlash(
      t("Task postponed 1 h"),
      () => void undoSnoozeTask(item.id),
      t("Undo"),
    );
    await loadTasks();
  }

  async function undoSnoozeTask(id: string) {
    try {
      await TasksBridge.update({ id, clear_snooze: true });
    } catch (err) {
      return setFlash(failureText(err));
    }
    if (!shown) return;
    setFlash(t("Snooze undone"));
    await loadTasks();
  }

  async function rescheduleTaskTomorrow(item: TodoItem) {
    const previous: BulkRescheduleEntry[] = [
      {
        id: item.id,
        due_date: item.due_date,
        due_time: item.due_time,
        clear_snooze: false,
      },
    ];
    try {
      await TasksBridge.bulkReschedule([
        {
          id: item.id,
          due_date: dateForShortcut("tomorrow"),
          clear_snooze: true,
        },
      ]);
    } catch (err) {
      return setFlash(failureText(err));
    }
    if (!shown) return;
    setFlash(
      t("Moved to tomorrow"),
      () => void undoRescheduleTasks(previous),
      t("Undo"),
    );
    await loadTasks();
  }

  async function undoRescheduleTasks(previous: BulkRescheduleEntry[]) {
    try {
      await TasksBridge.bulkReschedule(previous);
    } catch (err) {
      return setFlash(failureText(err));
    }
    if (!shown) return;
    setFlash(t("Reschedule undone"));
    await loadTasks();
  }

  /**
   * "Criar" (do campo do Meu dia, ou "Criar tarefa" numa conversa ou num e-mail): só propõe (o modelo lê o
   * texto); nada é gravado até o segundo clique no cartão. `origem` diz de qual tela veio, para o cartão.
   */
  async function proposeTask(text: string, origem: string) {
    const clean = text.trim();
    if (!clean || st.diaBusy) return;
    st.diaBusy = true;
    st.diaError = "";
    st.diaProposal = null;
    st.diaEditing = false;
    st.propostaDe = origem;
    draw();
    let proposal: TodoProposal | null = null;
    let error = "";
    try {
      proposal = await TasksBridge.proposeFromText(clean);
    } catch (err) {
      error = failureText(err);
    }
    st.diaBusy = false;
    if (!shown) return;
    st.diaProposal = proposal ?? null;
    st.diaError = error;
    draw();
  }

  /** "Criar" / "Confirmar" do cartão: a segunda confirmação. Proposta ambígua só grava após escolha explícita. */
  async function createTask(overrides?: ProposalOverrides) {
    const proposal = st.diaProposal;
    if (!proposal || st.diaBusy || !propostaPronta(proposal, overrides)) return;
    st.diaBusy = true;
    st.diaError = "";
    draw();
    let error = "";
    try {
      await TasksBridge.confirmProposal(
        entradaDaProposta(proposal, st.tasksShortcuts, overrides),
      );
    } catch (err) {
      error = failureText(err);
    }
    st.diaBusy = false;
    if (!shown) return;
    if (error) {
      st.diaError = error;
      return draw();
    }
    st.diaProposal = null;
    st.diaEditing = false;
    st.propostaDe = "";
    st.diaText = "";
    setFlash(t("Task created"));
    await loadTasks();
  }

  async function proposalConfirmed() {
    st.diaProposal = null;
    st.diaEditing = false;
    st.diaError = "";
    st.propostaDe = "";
    st.diaText = "";
    setFlash(t("Task created"));
    draw();
    await loadTasks();
  }

  function discardProposal() {
    st.diaProposal = null;
    st.diaEditing = false;
    st.diaError = "";
    st.propostaDe = "";
    draw();
  }

  /** Descartar (Esc no editor ou botão) devolve o foco ao campo Nova tarefa do Quadro, como o Esc fazia. */
  function discardProposalToQuadro() {
    discardProposal();
    body.querySelector<HTMLInputElement>(".pn-q-task-input")?.focus();
  }

  /**
   * O bloco "Criar tarefa" de uma conversa ou de um e-mail: o botão propõe (nada é gravado), e a proposta
   * aparece aqui mesmo, no cartão que é o da aba Meu dia. `origem` é "conversa:<id>" ou "email:<id>".
   */
  function criarTarefaView(origem: string, texto: string): HTMLElement[] {
    const mine = st.propostaDe === origem;
    const out: HTMLElement[] = [
      h(
        "div",
        { class: "pn-actions pn-task-create" },
        actionButton(
          t("Create task"),
          () => void proposeTask(texto, origem),
          "plain",
          ICONS.plus,
          st.diaBusy,
        ),
      ),
    ];
    if (mine) {
      out.push(
        ...propostaBloco({
          now: Date.now(),
          pensando: st.diaBusy,
          erro: st.diaError,
          proposta: st.diaProposal,
          shortcuts: st.tasksShortcuts,
          editing: st.diaEditing,
          onEdit: () => {
            st.diaEditing = true;
            draw();
          },
          create: (overrides) => void createTask(overrides),
          onConfirmed: () => void proposalConfirmed(),
          discard: discardProposalToQuadro,
        }),
      );
    }
    return out;
  }

  // ── Visível ou escondido ──

  /**
   * As outras telas da ilha só ficam transparentes quando não estão à mostra, e o Tab ainda passaria
   * por elas. Com o painel aberto, tudo o que não é dele fica fora do teclado (e volta ao fechar).
   */
  let isolated: HTMLElement[] = [];

  function isolate(on: boolean) {
    for (const node of isolated) node.inert = false;
    isolated = [];
    if (!on) return;
    let node: HTMLElement | null = el;
    while (node?.parentElement && node.id !== "root") {
      for (const sibling of Array.from(node.parentElement.children)) {
        if (
          sibling !== node &&
          sibling instanceof HTMLElement &&
          !sibling.inert
        ) {
          sibling.inert = true;
          isolated.push(sibling);
        }
      }
      node = node.parentElement;
    }
  }

  function setShown(next: boolean) {
    if (shown === next) return;
    shown = next;
    if (next) {
      const active = document.activeElement as HTMLElement | null;
      priorFocus =
        active && active !== document.body && !el.contains(active)
          ? active
          : null;
    }
    isolate(next);
    if (next) {
      area = nav.area;
      hydrateWaDrafts();
      if (hasClosedOnce) {
        const restored = restoredContextBanner();
        if (restored) {
          st.flashText = restored;
          st.flashUndo = null;
        }
      }
      withRows(() => {
        st.scrollEnd = true;
        draw();
      });
      focusTab();
      startTimer();
      startBoardListener();
      startQuestionsListener();
      startPreparedActionsListener();
      startTasksListener();
      startNanobotListener();
      void loadTasks();
      void refresh();
      if (area === "agentes") void loadNanobot();
      // A lista das silenciadas ao abrir na aba Conversas (as outras abas a leem quando se escolhe Conversas).
      if (area === "whatsapp") void loadIgnored();
      if (area === "github" && !st.githubAsked) {
        st.githubAsked = true;
        refreshGithub();
      }
      return;
    }
    State.painelNanobotVisible = false;
    // Escondido: nenhum timer e nenhuma conversa, e-mail ou mídia fica em memória ou no DOM; ficam só
    // a navegação da sessão (aba, buscas, filtros e IDs selecionados) e os rascunhos do dono.
    saveNavState();
    // A triagem, a lista de repositórios e qualquer ação assíncrona desta sessão não podem voltar depois de fechar o painel.
    sessionEpoch++;
    triagemSeq++;
    reposSeq++;
    hasClosedOnce = true;
    closeZoom(false);
    closeChat(false);
    stopTimer();
    stopBoardListener();
    stopQuestionsListener();
    stopPreparedActionsListener();
    stopTasksListener();
    stopNanobotListener();
    destroyNanobotController();
    syncLiveTimer();
    clearBoardHighlight();
    quadroTriage.reset();
    markOpen(null);
    mediaObserver?.disconnect();
    mediaObserver = null;
    avatarNodes.clear();
    threadPin?.destroy();
    threadPin = null;
    waDraftStore.flush();
    dropMedia(st.media);
    st = createPainelState(nav);
    clear(body);
    clear(pills);
    clear(tabs);
    clear(today);
    flash.clear();
    const restore = priorFocus;
    priorFocus = null;
    if (
      restore &&
      restore !== document.body &&
      restore.isConnected !== false &&
      typeof restore.focus === "function"
    ) {
      restore.focus();
    }
  }

  // Atalhos escopados do painel grande em captura:
  // - Ctrl+1..6 alternam entre as 6 abas de AREAS sem fechar o painel
  // - Ctrl+N foca o campo Nova tarefa (.pn-q-task-input) no Quadro
  // - Ctrl+F foca o campo de busca (.pn-search) fora de campos editáveis
  // - Esc não passa por aqui: fecha em fase de bolha, abaixo (depois dos controles internos)
  window.addEventListener(
    "keydown",
    (e) => {
      if (!shown) return;
      const hasOpenDialog =
        !!st.zoomKey ||
        zoomDialog.open ||
        !!document.querySelector?.("dialog[open]");
      if (
        e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        !e.metaKey &&
        !hasOpenDialog &&
        !chatOpen
      ) {
        const digitMatch =
          /^Digit([1-6])$/.exec(e.code ?? "") ?? /^([1-6])$/.exec(e.key ?? "");
        if (digitMatch) {
          const targetArea = AREAS[Number(digitMatch[1]) - 1];
          if (!targetArea) return;
          e.stopImmediatePropagation();
          e.preventDefault();
          select(targetArea);
          return;
        }

        const isN =
          (typeof e.key === "string" && e.key.toLowerCase() === "n") ||
          e.code === "KeyN";
        if (isN) {
          e.stopImmediatePropagation();
          e.preventDefault();
          if (area !== "quadro") select("quadro");
          const input = body.querySelector(
            ".pn-q-task-input",
          ) as HTMLInputElement | null;
          input?.focus();
          return;
        }

        const isF =
          (typeof e.key === "string" && e.key.toLowerCase() === "f") ||
          e.code === "KeyF";
        if (isF && !isEditableTarget(e.target)) {
          const searchInput = body.querySelector(
            ".pn-search",
          ) as HTMLInputElement | null;
          if (searchInput) {
            e.stopImmediatePropagation();
            e.preventDefault();
            searchInput.focus();
            searchInput.select?.();
            return;
          }
        }
      }

      handleQuadroKeydown(e);
    },
    true,
  );
  // Esc em fase de bolha: controles internos do chat (edição inline, histórico,
  // modelos, fazer por mim) e diálogos tratam Esc primeiro; o painel só fecha o
  // que restar quando o evento chega sem defaultPrevented.
  window.addEventListener("keydown", (e) => {
    if (!shown || e.defaultPrevented || e.key !== "Escape") return;
    const hasOpenDialog =
      !!st.zoomKey ||
      zoomDialog.open ||
      !!document.querySelector?.("dialog[open]");
    // Com foto ampliada ou outro <dialog open>, o próprio diálogo trata o Esc e o painel fica aberto.
    if (hasOpenDialog) return;
    if (chatOpen) {
      if (chat?.command?.("dismissOverlay")) {
        e.stopImmediatePropagation();
        e.preventDefault();
        return;
      }
      if (chatDrawer.querySelector(".chat-body.picking")) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      closeChat();
      return;
    }
    e.stopImmediatePropagation();
    e.preventDefault();
    if (st.editingTaskId !== null) {
      const editedId = st.editingTaskId;
      st.editingTaskId = null;
      st.editingTaskError = "";
      draw();
      const rowLink = body.querySelector(
        `.pn-q-task-card[data-task-id="${editedId}"] .pn-q-task-title`,
      ) as HTMLElement | null;
      rowLink?.focus();
      return;
    }
    if (st.diaProposal) {
      discardProposal();
      const input = body.querySelector(
        ".pn-q-task-input",
      ) as HTMLInputElement | null;
      input?.focus();
      return;
    }
    if (area === "agentes" && st.nanobot.pickerOpen) {
      if (nanobotController?.disarmPicker()) return;
      toggleNanobotPicker();
      return;
    }
    if (area === "agentes" && st.launchOpen) {
      if (bigLaunch?.closeMenu()) return;
      st.launchOpen = false;
      draw();
      return;
    }
    actions.closePainel();
  });
  pn.addEventListener("keydown", handleQuadroKeydown);

  // A ilha avisa o que mudou; o painel só se desenha de novo quando o que ele mostra mudou.
  State.subscribe(() => {
    setShown(State.mode === "expanded" && State.view === "painel");
  });
  setShown(State.mode === "expanded" && State.view === "painel");

  // A agenda e o clima que o IlhaInfo lê (pela ilha, com o relógio dela) atualizam a faixa Hoje.
  IlhaInfo.onChange(() => {
    if (!shown) return;
    drawToday();
    if (area === "dia" && !typing()) draw();
  });

  return {
    el,
    setShown,
    sync() {
      if (!shown && State.mode === "expanded" && State.view === "painel")
        setShown(true);
      if (!shown) return;
      drawPills();
      // As sessões (aba Agentes) acompanham o estado da ilha, sem timer: só redesenha se mudou.
      const rows = currentRows();
      const plans = JSON.stringify([
        State.planUsage?.updatedAt,
        State.codexPlanUsage?.updatedAt,
        State.agyPlanUsage?.updatedAt,
      ]);
      const key =
        rowsKey(rows) +
        "\u0003" +
        (State.pendingApproval?.requestId ?? "") +
        "\u0003" +
        (st.agentSelected ?? "") +
        "\u0003" +
        (st.agentToday ? "1" : "0") +
        "\u0003" +
        plans;
      if (key !== st.agentsKey) {
        st.agentsKey = key;
        roundRows = rows;
        try {
          keepSelection();
          if (area === "agentes" || (area === "dia" && !typing())) draw();
          else drawTabs();
        } finally {
          roundRows = null;
        }
      }
      // A aba GitHub acompanha a integração da ilha, sem timer: redesenha só quando o que ela mostra mudou.
      const gh = ghKey();
      if (gh !== st.ghKey) {
        st.ghKey = gh;
        if (area === "github") draw();
        else drawTabs();
      }
      // As conversas da ligação (aba Conversas) também: a mensagem nova, a resposta enviada e o envio em curso.
      const wa = WhatsApp.view;
      const waNow = JSON.stringify([
        wa.link.state,
        wa.sending,
        wa.sendError,
        wa.silencedUntil,
        wa.pending?.map((c) => [c.id, c.unread, c.lastActivity]),
        wa.conversations.map((c) => {
          const last = c.messages[c.messages.length - 1];
          return [
            c.id,
            c.unread,
            c.messages.length,
            last?.id ?? null,
            last?.date ?? null,
          ];
        }),
      ]);
      if (waNow !== st.waKey) {
        st.waKey = waNow;
        if (area === "whatsapp" || area === "dia") {
          // Quem está digitando a resposta não perde o cursor: redesenha quando o campo largar o foco.
          if (typing()) {
            st.waDirty = true;
            drawTabs();
          } else {
            keepSelection();
            draw();
          }
        } else drawTabs();
      }
    },
    area: () => area,
    select,
    timers: () => (timer === null ? 0 : 1) + (liveTimer === null ? 0 : 1),
    focus: focusTab,
  };
}
