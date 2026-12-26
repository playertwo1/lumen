// Dados inventados para a prévia das telas do lote 5:
// agents (inclui contas dos agentes e memória), chat, integrations, phone,
// general, personagens, pills, shortcuts e onboarding.
// Não define comandos gerais (boot, flow_status, hub_shown).

const now = Date.now();
const min = 60_000;
const hour = 3_600_000;
const day = 86_400_000;

function isoAgo(ms: number): string {
  return new Date(now - ms).toISOString();
}

const fakeQrSvg = `<svg viewBox="0 0 21 21" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="QR Code de exemplo">
  <rect width="21" height="21" fill="#ffffff"/>
  <path fill="#111111" d="M1 1h7v7H1V1zm2 2v3h3V3H3zm10-2h7v7h-7V1zm2 2v3h3V3h-3zM1 13h7v7H1v-7zm2 2v3h3v-3H3zm6-12h2v2H9V3zm0 4h2v2H9V7zm2 2h2v2h-2V9zm-4 2h2v2H7v-2zm6 0h2v2h-2v-2zm2 2h2v2h-2v-2zm-4 2h2v2h-2v-2zm6-2h2v4h-2v-4zm-2 4h2v2h-2v-2zm-6 0h2v2H9v-2zm8-6h2v2h-2v-2z"/>
</svg>`;

const hooksStatus = {
  installed: true,
  planRelayInstalled: true,
  settingsPath: "C:\\Users\\usuario\\.claude\\settings.json",
  hookPath: "C:\\Program Files\\Lumen\\hooks\\relay.exe",
  hookReady: true,
  relayError: null,
};

const agentHooks = [
  {
    id: "codex",
    name: "Codex",
    installed: true,
    detected: true,
    approvals: true,
    configPath: "C:\\Users\\usuario\\.codex\\config.toml",
    hookPath: "C:\\Program Files\\Lumen\\hooks\\codex-relay.exe",
    hookReady: true,
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    installed: false,
    detected: true,
    approvals: true,
    configPath: "C:\\Users\\usuario\\.gemini\\settings.json",
    hookPath: "C:\\Program Files\\Lumen\\hooks\\gemini-relay.exe",
    hookReady: true,
  },
  {
    id: "antigravity",
    name: "Antigravity",
    installed: true,
    detected: true,
    approvals: true,
    configPath: "C:\\Users\\usuario\\.antigravity\\hooks.json",
    hookPath: "C:\\Program Files\\Lumen\\hooks\\agy-relay.exe",
    hookReady: true,
  },
  {
    id: "cursor",
    name: "Cursor",
    installed: false,
    detected: false,
    approvals: false,
    configPath: "C:\\Users\\usuario\\.cursor\\hooks.json",
    hookPath: "C:\\Program Files\\Lumen\\hooks\\cursor-relay.exe",
    hookReady: true,
  },
];

const mcpAgents = [
  {
    id: "claude",
    name: "Claude Code",
    detected: true,
    registered: true,
    outdated: false,
    configPath: "C:\\Users\\usuario\\.claude\\mcp.json",
  },
  {
    id: "codex",
    name: "Codex",
    detected: true,
    registered: false,
    outdated: false,
    configPath: "C:\\Users\\usuario\\.codex\\mcp.json",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    detected: false,
    registered: false,
    outdated: false,
    configPath: "C:\\Users\\usuario\\.gemini\\mcp.json",
  },
  {
    id: "antigravity",
    name: "Antigravity",
    detected: true,
    registered: true,
    outdated: true,
    configPath: "C:\\Users\\usuario\\.antigravity\\mcp.json",
  },
];

const contasVisao = {
  estado: "ok" as const,
  capacidades: ["resumo", "triagem", "codigo"],
  agentes: [
    {
      agente: "claude",
      fixada: null,
      contas: [
        {
          id: "claude-principal",
          livre: 68,
          janelas: [
            { janela: "cinco_horas" as const, livre: 74 },
            { janela: "semanal" as const, livre: 68 },
          ],
          reservas: [
            { janela: "cinco_horas" as const, efetiva: 25, fatores: [] },
            { janela: "semanal" as const, efetiva: 25, fatores: [] },
          ],
          fixada: false,
          custo: 1,
          autorizada: true,
          capacidades: ["resumo", "triagem"],
          contextoPessoal: true,
          sumida: false,
        },
        {
          id: "claude-trabalho",
          livre: 21,
          janelas: [
            { janela: "cinco_horas" as const, livre: 21 },
            { janela: "semanal" as const, livre: 55 },
          ],
          reservas: [
            {
              janela: "cinco_horas" as const,
              efetiva: 37,
              fatores: [{ motivo: "uso intenso: sobe a reserva", delta: 12 }],
            },
            { janela: "semanal" as const, efetiva: 25, fatores: [] },
          ],
          fixada: false,
          custo: 1.5,
          autorizada: true,
          capacidades: [],
          contextoPessoal: false,
          sumida: false,
        },
      ],
      escolha: {
        conta: "claude-principal",
        motivo: "Maior margem livre na janela de 5 h e semanal.",
      },
      escolhaAutomatica: {
        conta: "claude-principal",
        motivo: "Maior margem livre acima da reserva efetiva.",
      },
    },
    {
      agente: "codex",
      fixada: "codex-demo",
      contas: [
        {
          id: "codex-demo",
          livre: null,
          janelas: [{ janela: "semanal" as const, livre: null }],
          reservas: [],
          fixada: true,
          custo: null,
          autorizada: false,
          capacidades: ["codigo"],
          contextoPessoal: false,
          sumida: false,
        },
        {
          id: "codex-antiga",
          livre: null,
          janelas: [],
          reservas: [],
          fixada: false,
          custo: null,
          autorizada: true,
          capacidades: ["resumo"],
          contextoPessoal: false,
          sumida: true,
        },
      ],
      escolha: {
        conta: "codex-demo",
        motivo: "Conta fixada manualmente pelo usuário.",
      },
      escolhaAutomatica: {
        conta: null,
        motivo: "conta fixa codex-demo sem margem confirmada.",
      },
    },
  ],
};

const reservaState: {
  base: number;
  padrao: number;
  maxima: number;
  ajusteManual: number | null;
} = {
  base: 25,
  padrao: 25,
  maxima: 60,
  ajusteManual: null,
};

let memoriaState = {
  bloqueada: false,
  itens: [
    {
      id: "mem-1",
      rotulo: "Tom de resposta: direto e conciso em pt-BR",
      fonte: "ajuste",
      quandoMs: now - 3 * day,
      origem: "declarado" as const,
      tipo: "permanente" as const,
      motivo: "Você declarou esta preferência nos ajustes de memória.",
      sujeito: "Tom de resposta",
      valor: "Direto e conciso em pt-BR",
      categoria: "preferencia",
      confirmada: true,
    },
    {
      id: "mem-2",
      rotulo: "Horário de foco: 08:30 às 11:30 sem avisos de baixa prioridade",
      fonte: "padrao",
      quandoMs: now - 8 * hour,
      origem: "inferido" as const,
      tipo: "diaria" as const,
      motivo: "Observado em 5 dias úteis consecutivos de trabalho focado.",
      sujeito: "Horário de foco",
      valor: "08:30 às 11:30",
      categoria: "rotina",
      confirmada: false,
    },
    {
      id: "mem-3",
      rotulo:
        "Foco da semana: concluir revisão de acessibilidade e consistência visual de todas as telas longas do Hub desktop",
      fonte: "conversa",
      quandoMs: now - 1 * day,
      origem: "declarado" as const,
      tipo: "temporaria" as const,
      motivo: "Usado para priorizar sugestões no resumo diário.",
      sujeito: "Foco da semana",
      valor: "Revisão visual do Hub desktop",
      categoria: "contexto",
      confirmada: true,
    },
  ],
};

const subscriptions = [
  {
    provider: "anthropic",
    tool: "claude",
    installed: true,
    signedIn: true,
    authMode: "Pro · OAuth",
    on: true,
    subscriptionOnly: false,
    signIn: "claude auth login",
    installUrl: "https://example.invalid/claude",
  },
  {
    provider: "google",
    tool: "gemini",
    installed: true,
    signedIn: false,
    authMode: null,
    on: false,
    subscriptionOnly: false,
    signIn: "gemini auth login",
    installUrl: "https://example.invalid/gemini",
  },
  {
    provider: "openai",
    tool: "codex",
    installed: true,
    signedIn: true,
    authMode: "Plus",
    on: true,
    subscriptionOnly: false,
    signIn: "codex login",
    installUrl: "https://example.invalid/codex",
  },
  {
    provider: "cursor",
    tool: "cursor-agent",
    installed: false,
    signedIn: false,
    authMode: null,
    on: false,
    subscriptionOnly: true,
    signIn: "cursor-agent login",
    installUrl: "https://example.invalid/cursor",
  },
];

const presentSecrets = new Set([
  "elevenlabs-api-key",
  "anthropic-api-key",
  "github-token",
  "stripe-api-key",
  "vercel-token",
  "notion-api-key",
  "orbit-ponte-relay-url",
  "orbit-ponte-orbit-url",
]);

let phoneState = {
  running: true,
  host: "192.168.1.42",
  port: 47821,
  clients: 1,
  error: null as string | null,
};

let phoneRelayState = {
  enabled: true,
  url: "wss://relay.exemplo.invalid/v1/lumen",
  hasAccess: true,
  state: "waiting" as const,
  shown: true,
};

let phoneAnswers = true;
let phoneDetails = true;
let phoneDiffs = false;
let phoneUsage = true;
let phoneRecap = false;
let phoneServices = ["integration_github", "integration_stripe"];
let phoneChat = {
  enabled: true,
  models: ["anthropic:claude-sonnet-4-5"],
};

export default {
  // Agents & Claude Code
  hooks_status: hooksStatus,
  agent_hooks_list: agentHooks,
  agent_hooks_status: {
    claude: true,
    codex: true,
    gemini: false,
    antigravity: true,
  },
  mochi_mcp_status: mcpAgents,
  orca_state: {
    installed: true,
    running: true,
    terminals: [
      { id: "orca-1", title: "lumen-desktop — dev", cwd: "lumen/windows" },
      { id: "orca-2", title: "segunda-mente — testes", cwd: "segunda-mente" },
    ],
  },
  agy_approvals_status: { enabled: true },
  agy_t3_accounts: [
    {
      id: "agy-main",
      name: "Conta principal",
      path: "C:\\Users\\usuario\\.t3\\agy-main\\hooks.json",
      installed: true,
    },
    {
      id: "agy-alt",
      name: "Conta alternativa",
      path: "C:\\Users\\usuario\\.t3\\agy-alt\\hooks.json",
      installed: false,
    },
  ],
  proativo_escolha: () => contasVisao,
  proativo_escolha_fixar: (args?: {
    pedido?: { agente: string; conta: string | null };
  }) => {
    const p = args?.pedido;
    if (p) {
      contasVisao.agentes = contasVisao.agentes.map((a) =>
        a.agente === p.agente
          ? {
              ...a,
              fixada: p.conta,
              contas: a.contas.map((c) => ({ ...c, fixada: c.id === p.conta })),
            }
          : a,
      );
    }
    return contasVisao;
  },
  proativo_escolha_configurar: (args?: {
    pedido?: {
      agente: string;
      conta: string;
      autorizada: boolean;
      capacidades: string[];
      contextoPessoal: boolean;
    };
  }) => {
    const p = args?.pedido;
    if (p) {
      contasVisao.agentes = contasVisao.agentes.map((a) =>
        a.agente === p.agente
          ? {
              ...a,
              contas: a.contas.map((c) =>
                c.id === p.conta
                  ? {
                      ...c,
                      autorizada: p.autorizada,
                      capacidades: p.capacidades,
                      contextoPessoal: p.contextoPessoal,
                    }
                  : c,
              ),
            }
          : a,
      );
    }
    return contasVisao;
  },
  proativo_reserva: () => reservaState,
  proativo_reserva_definir: (args?: {
    pedido?: { base: number; ajusteManual?: number | null };
  }) => {
    if (typeof args?.pedido?.base === "number") {
      reservaState.base = args.pedido.base;
    }
    if (args?.pedido && "ajusteManual" in args.pedido) {
      reservaState.ajusteManual = args.pedido.ajusteManual ?? null;
    }
    return reservaState;
  },
  proativo_conta_sugerida: (args?: {
    pedido?: { provedor: string; perfil: string };
  }) => ({
    conta:
      args?.pedido?.provedor === "claude" ? "claude-principal" : "codex-demo",
    motivo:
      args?.pedido?.perfil === "curto"
        ? "Melhor margem livre na janela de 5 h."
        : "Melhor equilíbrio na janela semanal.",
  }),

  // Chat & Assinaturas
  subscription_status: subscriptions,
  claude_ready: true,
  claude_api_models: [
    { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  ],
  chat_models: (args?: { provider?: string }) => {
    if (args?.provider === "anthropic") {
      return [
        { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
        { id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
      ];
    }
    return [{ id: "modelo-exemplo", name: "Modelo Exemplo" }];
  },
  chatgpt_status: {
    signedIn: true,
    active: false,
    accountLabel: "demo@exemplo.org",
    plan: "Plus",
  },
  chat_proprio_settings: {
    enabled: true,
    hasPin: true,
    unlocked: false,
  },
  secret_present: (args?: { key?: string }) =>
    Boolean(args?.key && presentSecrets.has(args.key)),
  secret_set: (args?: { key?: string; value?: string }) => {
    if (args?.key) {
      if (args.value) presentSecrets.add(args.key);
      else presentSecrets.delete(args.key);
    }
    return true;
  },
  secret_clear: (args?: { key?: string }) => {
    if (args?.key) presentSecrets.delete(args.key);
    return true;
  },

  // Integrations (Google compatível com lote2, GitHub, WhatsApp, Avisos do Windows)
  google_status: {
    configured: true,
    clientIdPreview: "123456…exemplo",
    hasClientSecret: true,
    connected: true,
    email: "conta@exemplo.org",
    displayName: "Conta Exemplo",
    scopes: ["drive.appdata", "calendar.events"],
    driveFolder: "Segunda Mente/Lumen-PC",
    weeklyBackupEnabled: true,
    lastBackupAt: isoAgo(28 * hour),
    lastBackupAtMs: now - 28 * hour,
    lastRestoreAt: isoAgo(9 * day),
    lastBackupError: null,
  },
  github_conta_estado: {
    estado: "conectado",
    login: "demo-user",
    escopos: ["repo", "read:org"],
    totalRepos: 18,
    ghDisponivel: true,
  },
  spotify_installed: true,
  whatsapp_settings: {
    enabled: true,
    installed: true,
    connected: true,
    silenceUntil: null,
    gatewayUrl: "http://127.0.0.1:8787",
    readGroupMessages: false,
    showInIsland: true,
  },
  whatsapp_ignored: [],
  pessoal_settings: {
    enabled: true,
    connected: false,
    phoneNumber: null,
    qrReady: true,
    noReadList: ["Grupo Família"],
    groups: [
      { id: "grp-1", name: "Equipe Produto", allowed: true },
      { id: "grp-2", name: "Condomínio", allowed: false },
    ],
  },
  pessoal_qr: fakeQrSvg,
  avisos_windows_settings: {
    enabled: true,
    hasAccess: true,
    showInIsland: true,
    apps: [
      { id: "Teams", name: "Microsoft Teams", allowed: true },
      { id: "Outlook", name: "Outlook", allowed: true },
      { id: "Slack", name: "Slack", allowed: false },
    ],
  },

  // Phone Android
  phone_link_status: () => phoneState,
  phone_link_set_enabled: (args?: { enabled?: boolean }) => {
    phoneState = { ...phoneState, running: Boolean(args?.enabled) };
    return phoneState;
  },
  phone_link_pairing: () => ({
    qrSvg: fakeQrSvg,
    link: "lumen://pair?host=192.168.1.42&port=47821&token=EXEMPLO-TOKEN-FALSO",
    relay: "relay.exemplo.invalid",
  }),
  phone_link_new_pairing: () => ({
    qrSvg: fakeQrSvg,
    link: "lumen://pair?host=192.168.1.42&port=47821&token=EXEMPLO-TOKEN-NOVO",
    relay: "relay.exemplo.invalid",
  }),
  phone_relay_status: () => phoneRelayState,
  phone_relay_set: (args?: { enabled?: boolean; url?: string }) => {
    phoneRelayState = {
      ...phoneRelayState,
      enabled: Boolean(args?.enabled),
      url: args?.url ?? phoneRelayState.url,
    };
    return phoneRelayState;
  },
  phone_answers_status: () => ({ enabled: phoneAnswers }),
  phone_answers_set_enabled: (args?: { enabled?: boolean }) => {
    phoneAnswers = Boolean(args?.enabled);
    return { enabled: phoneAnswers };
  },
  phone_details_status: () => ({ enabled: phoneDetails }),
  phone_details_set_enabled: (args?: { enabled?: boolean }) => {
    phoneDetails = Boolean(args?.enabled);
    return { enabled: phoneDetails };
  },
  phone_diffs_status: () => ({ enabled: phoneDiffs }),
  phone_diffs_set_enabled: (args?: { enabled?: boolean }) => {
    phoneDiffs = Boolean(args?.enabled);
    return { enabled: phoneDiffs };
  },
  phone_usage_status: () => ({ enabled: phoneUsage }),
  phone_usage_set_enabled: (args?: { enabled?: boolean }) => {
    phoneUsage = Boolean(args?.enabled);
    return { enabled: phoneUsage };
  },
  phone_recap_status: () => ({ enabled: phoneRecap }),
  phone_recap_set_enabled: (args?: { enabled?: boolean }) => {
    phoneRecap = Boolean(args?.enabled);
    return { enabled: phoneRecap };
  },
  phone_services_status: () => ({ services: phoneServices }),
  phone_services_set: (args?: { services?: string[] }) => {
    phoneServices = args?.services ?? [];
    return { services: phoneServices };
  },
  phone_chat_status: () => phoneChat,
  phone_chat_set_enabled: (args?: { enabled?: boolean }) => {
    phoneChat = { ...phoneChat, enabled: Boolean(args?.enabled) };
    return phoneChat;
  },
  phone_chat_set_models: (args?: { models?: string[] }) => {
    phoneChat = { ...phoneChat, models: args?.models ?? [] };
    return phoneChat;
  },

  // General, memória, permissões, auditoria, updates
  list_monitors: [
    { key: "at:0,0|Monitor 1", label: "Monitor 1 (2560×1440)" },
    { key: "at:2560,0|Monitor 2", label: "Monitor 2 (1920×1080)" },
  ],
  custom_sounds: ["finish.wav", "approval.mp3"],
  update_status: {
    consent: true,
    current: "1.9.0",
    latest: {
      version: "1.10.0",
      headline: "Melhorias de desempenho e acessibilidade no Hub.",
      pageUrl: "https://example.invalid/releases/1.10.0",
    },
    canInstall: true,
    phase: { kind: "idle" },
    check: "none",
    platform: "windows",
  },
  mochi_permissions_status: {
    healthy: true,
    alwaysAllow: ["notes.read", "tasks.list", "calendar.today"],
    failClosedReason: null,
  },
  mochi_audit_list: [
    {
      id: "aud-1",
      ts: isoAgo(15 * min),
      tool: "tasks.list",
      outcome: "ok",
      detail: "Listou 8 tarefas pendentes.",
    },
    {
      id: "aud-2",
      ts: isoAgo(42 * min),
      tool: "notes.read",
      outcome: "ok",
      detail: "Leu resumo da reunião semanal.",
    },
  ],
  proativo_memoria: () => memoriaState,
  proativo_memoria_criar: (args?: {
    sujeito?: string;
    valor?: string;
    categoria?: string;
  }) => {
    if (args?.sujeito && args?.valor) {
      memoriaState = {
        ...memoriaState,
        itens: [
          {
            id: `mem-${Date.now()}`,
            rotulo: `${args.sujeito}: ${args.valor}`,
            fonte: "ajuste",
            quandoMs: Date.now(),
            origem: "declarado" as const,
            tipo: "permanente" as const,
            motivo: "Você adicionou esta memória manualmente.",
            sujeito: args.sujeito,
            valor: args.valor,
            categoria: args.categoria,
            confirmada: true,
          },
          ...memoriaState.itens,
        ],
      };
    }
    return memoriaState;
  },
  proativo_memoria_confirmar: (args?: { id?: string }) => {
    memoriaState = {
      ...memoriaState,
      itens: memoriaState.itens.map((i) =>
        i.id === args?.id ? { ...i, confirmada: true, origem: "declarado" } : i,
      ),
    };
    return memoriaState;
  },
  proativo_memoria_esquecer: (args?: { id?: string }) => {
    memoriaState = {
      ...memoriaState,
      itens: memoriaState.itens.filter((i) => i.id !== args?.id),
    };
    return memoriaState;
  },
  proativo_memoria_esquecer_tudo: () => {
    memoriaState = { ...memoriaState, itens: [] };
    return memoriaState;
  },

  // Shortcuts
  shortcuts_status: {
    blocked: false,
    actions: [
      { id: "open", status: "ok" },
      { id: "dictate", status: "inUse" },
      { id: "taskCapture", status: "ok" },
      { id: "chat", status: "typesCharacter", typed: "ç" },
    ],
  },
};
