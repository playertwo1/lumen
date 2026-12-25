// Dados falsos da ilha para a prévia em dev/island-preview.html (?vista=X).
// Zero dados pessoais, zero tokens reais, zero efeitos fora da memória.

import type {
  ClipboardItem,
  ClipboardSearchResult,
} from "../src/core/area-transferencia";
import type { IslandAgenda, Weather } from "../src/core/ilha-info";
import type { MailCardData, MailMessage } from "../src/core/mail";
import type { MusicState } from "../src/core/music";
import type { CodexPlanUsage, PlanUsage } from "../src/core/plan";
import type { TodoItem, TodoProposal } from "../src/core/tasks";
import type { UpdateStatus } from "../src/core/update";
import type { WaIslandView } from "../src/core/whatsapp";

function isoDay(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function atToday(h: number, m: number, dayOffset = 0): number {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

export function buildFakeTasks(): TodoItem[] {
  return [
    {
      id: "t-1",
      text: "Revisar proposta técnica do projeto Aurora antes da reunião com a equipe",
      done: false,
      due_date: isoDay(0),
      due_time: "15:00",
      priority: "high",
      alert_minutes: 20,
      created_at: "2026-12-20T09:00:00Z",
      recurrence: null,
    },
    {
      id: "t-2",
      text: "Enviar notas da revisão semanal",
      done: false,
      due_date: isoDay(0),
      due_time: "17:30",
      priority: "normal",
      alert_minutes: 10,
      created_at: "2026-12-21T11:00:00Z",
      recurrence: null,
    },
    {
      id: "t-3",
      text: "Atualizar dependências do cliente desktop",
      done: false,
      due_date: isoDay(-1),
      due_time: null,
      priority: "normal",
      alert_minutes: 20,
      created_at: "2026-12-18T14:00:00Z",
      recurrence: null,
    },
  ];
}

export function buildFakeProposal(): TodoProposal {
  return {
    title: "Confirmar horário da oficina de arquitetura com Marina e Pedro",
    due_date: isoDay(1),
    due_time: "14:00",
    date_state: "ambiguous",
    time_state: "explicit",
    priority: "high",
    ambiguities: ["Data ambígua: 'amanhã' ou 'próxima terça'?"],
    original_sentence:
      "marcar oficina de arquitetura amanhã às 14h com Marina e Pedro",
  };
}

export function buildFakeAgenda(): IslandAgenda {
  const now = Date.now();
  return {
    fromMs: atToday(0, 0, -1),
    toMs: atToday(23, 59, 10),
    sources: [
      { id: "google", label: "Google Agenda", state: "ok" },
      { id: "calcom", label: "Cal.com", state: "ok" },
    ],
    events: [
      {
        id: "ev-1",
        source: "google",
        title: "Revisão de design — ilha e companheiro",
        startMs: now + 18 * 60_000,
        endMs: now + 48 * 60_000,
        allDay: false,
        tz: "America/Sao_Paulo",
        link: "https://meet.example.test/revisao-design",
      },
      {
        id: "ev-2",
        source: "calcom",
        title: "Conversa de alinhamento com Caio Nogueira",
        startMs: atToday(15, 30),
        endMs: atToday(16, 0),
        allDay: false,
        tz: "America/Sao_Paulo",
      },
      {
        id: "ev-3",
        source: "google",
        title: "Planejamento da sprint de janeiro",
        startMs: atToday(10, 0, 1),
        endMs: atToday(11, 30, 1),
        allDay: false,
        tz: "America/Sao_Paulo",
        link: "https://meet.example.test/sprint",
      },
      {
        id: "ev-4",
        source: "google",
        title: "Entrega do relatório mensal",
        startMs: atToday(0, 0, 2),
        endMs: atToday(23, 59, 2),
        allDay: true,
        tz: "America/Sao_Paulo",
      },
    ],
  };
}

export function buildFakeWeather(): Weather {
  return {
    city: "Curitiba",
    unit: "c",
    temperature: 22,
    code: 2,
    isDay: true,
    label: "Parcialmente nublado",
    icon: "partly",
    rainAtMs: Date.now() + 2 * 3600_000,
    fetchedMs: Date.now(),
    days: [
      {
        date: isoDay(0),
        max: 24,
        min: 15,
        label: "Sol e nuvens",
        icon: "partly",
        rainPct: 40,
      },
      {
        date: isoDay(1),
        max: 21,
        min: 14,
        label: "Chuva leve",
        icon: "rain",
        rainPct: 75,
      },
      {
        date: isoDay(2),
        max: 26,
        min: 16,
        label: "Ensolarado",
        icon: "sun",
        rainPct: 10,
      },
    ],
  };
}

export function buildFakeMail(): MailCardData {
  const now = Date.now();
  const messages: MailMessage[] = [
    {
      entryId: "m-1",
      storeId: "s-1",
      account: "trabalho@exemplo.test",
      senderName: "Lia Valverde",
      address: "lia@exemplo.test",
      subject: "Orçamento revisado para a entrega de sexta-feira",
      date: now - 14 * 60_000,
      unread: true,
      flagged: true,
      local: "Caixa de entrada",
    },
    {
      entryId: "m-2",
      storeId: "s-1",
      account: "trabalho@exemplo.test",
      senderName: "Equipe Infra",
      address: "infra@exemplo.test",
      subject:
        "Código de verificação para o novo ambiente de homologação: 482910",
      date: now - 47 * 60_000,
      unread: true,
      flagged: false,
      local: "Caixa de entrada",
    },
    {
      entryId: "m-3",
      storeId: "s-1",
      account: "pessoal@exemplo.test",
      senderName: "Editora Norte",
      address: "contato@editoranorte.test",
      subject: "Confirmação do pedido #10942 e previsão de envio",
      date: now - 3 * 3600_000,
      unread: false,
      flagged: false,
      local: "Caixa de entrada",
    },
  ];
  return {
    running: true,
    windows: true,
    backend: "nativo",
    mode: "control",
    unread: 2,
    messages,
    shown: 12,
    maxShown: 60,
    error: null,
  };
}

export function buildFakeWhatsApp(): WaIslandView {
  const now = Date.now();
  return {
    on: true,
    link: { state: "connected" },
    unread: 3,
    sending: false,
    sendError: null,
    down: false,
    silencedUntil: 0,
    conversations: [
      {
        id: "wa-1",
        name: "Marina Duarte",
        isGroup: false,
        unread: 2,
        lastActivity: now - 6 * 60_000,
        messages: [
          {
            id: "wm-1",
            chat: "wa-1",
            sender: "marina",
            senderName: "Marina Duarte",
            text: "Oi! Conseguiu revisar os slides antes das 15h?",
            media: { kind: "none" },
            date: now - 10 * 60_000,
            fromMe: false,
            mentionsMe: false,
          },
          {
            id: "wm-2",
            chat: "wa-1",
            sender: "marina",
            senderName: "Marina Duarte",
            text: "Se quiser, já deixei o link da sala separado.",
            media: { kind: "none" },
            date: now - 6 * 60_000,
            fromMe: false,
            mentionsMe: false,
          },
        ],
      },
      {
        id: "wa-2",
        name: "Time Produto",
        isGroup: true,
        unread: 1,
        lastActivity: now - 35 * 60_000,
        messages: [
          {
            id: "wm-3",
            chat: "wa-2",
            sender: "caio",
            senderName: "Caio Nogueira",
            text: "Build de teste subiu sem avisos!",
            media: { kind: "none" },
            date: now - 35 * 60_000,
            fromMe: false,
            mentionsMe: true,
          },
        ],
      },
    ],
  };
}

export function buildFakeClipboard(): ClipboardSearchResult {
  const now = Date.now();
  const items: ClipboardItem[] = [
    {
      id: 101,
      kind: "text",
      preview: 'npm run test -- --test-name-pattern="island"',
      chars: 47,
      lines: 1,
      thumb: "",
      width: 0,
      height: 0,
      pinned: true,
      atMs: now - 3 * 60_000,
      sourceApp: "VS Code",
      sourceAppId: "code",
      persisted: true,
    },
    {
      id: 102,
      kind: "text",
      preview:
        "Reunião de revisão confirmada para terça às 14h com foco na hierarquia editorial da ilha e contraste dos cartões secundários.",
      chars: 127,
      lines: 1,
      thumb: "",
      width: 0,
      height: 0,
      pinned: false,
      atMs: now - 19 * 60_000,
      sourceApp: "Outlook",
      sourceAppId: "outlook",
      persisted: true,
    },
    {
      id: 103,
      kind: "files",
      preview: "relatorio-trimestral.pdf, anexo-orcamento.xlsx",
      chars: 46,
      lines: 2,
      thumb: "",
      width: 0,
      height: 0,
      pinned: false,
      atMs: now - 54 * 60_000,
      sourceApp: "Explorer",
      sourceAppId: "explorer",
      files: [
        "C:/Documentos/relatorio-trimestral.pdf",
        "C:/Documentos/anexo-orcamento.xlsx",
      ],
      persisted: false,
    },
    {
      id: 104,
      kind: "text",
      preview: "https://exemplo.test/documentacao/guia-de-acessibilidade-wcag",
      chars: 61,
      lines: 1,
      thumb: "",
      width: 0,
      height: 0,
      pinned: false,
      atMs: now - 2 * 3600_000,
      sourceApp: "Edge",
      sourceAppId: "msedge",
      persisted: true,
    },
  ];
  return {
    enabled: true,
    items,
    totalMatches: items.length,
    totalItems: items.length,
    pinnedCount: 1,
    maxItems: 50,
  };
}

export function buildFakeMusic(): MusicState {
  return {
    running: true,
    app: "Spotify",
    title: "Águas de Março (Remaster)",
    artist: "Tom Jobim & Elis Regina",
    album: "Elis & Tom",
    duration: 214,
    playing: true,
    position: 86,
    positionAt: Date.now(),
    artKey: "demo-art-1",
  };
}

export function buildFakePlans(): {
  claude: PlanUsage;
  codex: CodexPlanUsage;
  agy: PlanUsage;
} {
  const now = Date.now();
  return {
    claude: {
      fiveHour: { usedPct: 62, resetsAt: now + 2 * 3600_000 },
      sevenDay: { usedPct: 38, resetsAt: now + 4 * 86_400_000 },
      updatedAt: now - 60_000,
    },
    codex: {
      fiveHour: { usedPct: 24, resetsAt: now + 3 * 3600_000 },
      sevenDay: { usedPct: 49, resetsAt: now + 3 * 86_400_000 },
      planType: "Pro",
      resetCredits: 2,
      updatedAt: now - 120_000,
    },
    agy: {
      fiveHour: { usedPct: 84, resetsAt: now + 45 * 60_000 },
      sevenDay: { usedPct: 55, resetsAt: now + 5 * 86_400_000 },
      updatedAt: now - 90_000,
    },
  };
}

export function buildFakeUpdate(): UpdateStatus {
  return {
    current: "0.9.4",
    latest: {
      version: "0.10.0",
      date: "2026-12-22",
      notes:
        "Melhorias na leitura de agenda, contraste editorial e menor uso de CPU em repouso.",
      url: "https://exemplo.test/releases/0.10.0",
      asset: null,
      size: 18_400_000,
    },
    phase: { kind: "available" },
    canInstall: true,
    autoCheck: true,
    lastChecked: Date.now() - 3600_000,
  };
}

export function buildIslandAnswers(): Record<string, unknown> {
  const tasks = buildFakeTasks();
  const agenda = buildFakeAgenda();
  const weather = buildFakeWeather();
  const clipboard = buildFakeClipboard();
  const wa = buildFakeWhatsApp();
  const music = buildFakeMusic();
  const update = buildFakeUpdate();

  return {
    boot: {
      settings: {
        language: "pt-BR",
        autoCloseInterval: 9999,
        showPlanInNotch: true,
        showPlanInCompactIsland: true,
        planRelayInstalled: true,
        showCodexPlanInNotch: true,
        showAntigravityPlanInNotch: true,
        activeIntegrations: [
          "integration_mail",
          "integration_whatsapp",
          "integration_player",
        ],
      },
      screen: { x: 0, y: 0, width: 1440, height: 900, scale: 1 },
      version: "0.9.4",
      hookPath: "",
      cursorPoll: true,
    },
    chat_threads_state: { activeThreadId: null, turns: [], notice: null },
    tasks_state: () => ({
      items: tasks,
      shortcuts: { default_alert_minutes: 20 },
    }),
    tasks_update: ({
      input,
    }: {
      input: Partial<TodoItem> & { id: string };
    }) => {
      const found = tasks.find((t) => t.id === input.id);
      return found ? { ...found, ...input } : null;
    },
    agenda_island: () => agenda,
    clima_ler: () => weather,
    clima_estado: () => ({
      city: {
        name: "Curitiba",
        region: "PR",
        latitude: -25.43,
        longitude: -49.27,
      },
      unit: "c",
    }),
    clipboard_search: ({
      query,
      kind,
    }: {
      query?: string;
      kind?: string;
    } = {}) => {
      const q = (query ?? "").trim().toLowerCase();
      let items = clipboard.items;
      if (kind === "text" || kind === "image" || kind === "files") {
        items = items.filter((i) => i.kind === kind);
      }
      if (q) items = items.filter((i) => i.preview.toLowerCase().includes(q));
      return { ...clipboard, items, totalMatches: items.length };
    },
    clipboard_get_item: ({ id }: { id: number }) => {
      const item = clipboard.items.find((i) => i.id === id);
      if (!item) return null;
      return { ...item, text: item.preview, lines: item.lines ?? 1 };
    },
    clipboard_get_prefs: () => ({
      enabled: true,
      maxItems: 50,
      excludedApps: ["keepass.exe"],
    }),
    whatsapp_island: () => wa,
    music_refresh: () => music,
    update_status: () => update,
  };
}
