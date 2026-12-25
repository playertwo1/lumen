// Dados inventados para a prévia das telas do lote 3:
// dictation, voice (OK Lumen), dictionary, snippets, styles, insights e flowsettings.
// Não define comandos gerais (boot, flow_status, hub_shown).

const now = Date.now();
const dayMs = 86_400_000;

const daily: [string, number][] = Array.from({ length: 30 }, (_, i) => {
  const d = new Date(now - (29 - i) * dayMs);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const pattern = [
    420, 0, 890, 1340, 2150, 310, 0, 980, 1520, 2840, 640, 1190, 0, 460, 3120,
    1875, 2410, 910, 0, 1280, 2650, 1740, 830, 3890, 1450, 0, 2190, 1680, 2940,
    1560,
  ];
  return [iso, pattern[i % pattern.length]];
});

const historyEntries = [
  {
    id: "dict-1",
    date: now - 12 * 60_000,
    text: "Precisamos revisar o plano de lançamento da versão trimestral antes de quinta-feira às quatorze horas, garantindo que o checklist de acessibilidade e os testes de regressão em janelas estreitas estejam concluídos sem pendências.",
    app: "VS Code",
    words: 35,
    seconds: 14,
    hasAudio: true,
  },
  {
    id: "dict-2",
    date: now - 48 * 60_000,
    text: "Olá equipe, segue o resumo da conversa de alinhamento: priorizamos estabilidade do ditado local, redução de ruído visual na lista de histórico e suporte completo ao fluxo em C++ e Node.js.",
    app: "Outlook",
    words: 31,
    seconds: 12,
    hasAudio: true,
  },
  {
    id: "dict-3",
    date: now - 3 * 3_600_000,
    text: "Confirmar reserva do estúdio para gravação de demonstração e enviar pauta atualizada.",
    app: "Slack",
    words: 12,
    seconds: 5,
    hasAudio: false,
  },
  {
    id: "dict-4",
    date: now - dayMs - 2 * 3_600_000,
    text: "Anotação longa sobre arquitetura modular: manter separação rigorosa entre os tokens compartilhados e os estilos específicos da barra compacta, evitando qualquer vazamento de layout em telas largas ou estreitas.",
    app: "Obsidian",
    words: 30,
    seconds: 11,
    hasAudio: true,
  },
  {
    id: "dict-5",
    date: now - dayMs - 6 * 3_600_000,
    text: "Ok",
    app: "Notepad",
    words: 1,
    seconds: 1,
    hasAudio: false,
  },
  {
    id: "dict-6",
    date: now - 3 * dayMs,
    text: "Lorem ipsum editorial de teste com um identificador extremamente longo para verificar quebra de linha e ausência de estouro horizontal: supercalifragilisticexpialidocious-integracao-continua-ambiente-local-homologacao-2026.",
    app: "Aplicativo de Escritório com Nome Muito Comprido",
    words: 16,
    seconds: 8,
    hasAudio: false,
  },
];

const lotOfWords = [
  "Supabase",
  "TypeScript",
  "Node.js",
  "C++",
  "C#",
  "Playwright",
  "WebView2",
  "PostgreSQL",
  "Tauri",
  "Vite",
  "GraphQL",
  "Kubernetes",
  "OpenTelemetry",
  "Tailwind",
  "Whisper",
  "Arara",
  "Zustand",
  "ESLint",
  "Prettier",
  "Rustfmt",
  "x",
];

const lotOfReplacements = [
  { id: "rep-1", from: "cloud code", to: "Claude Code" },
  { id: "rep-2", from: "supa base", to: "Supabase" },
  { id: "rep-3", from: "web view dois", to: "WebView2" },
  { id: "rep-4", from: "type script", to: "TypeScript" },
  { id: "rep-5", from: "node j s", to: "Node.js" },
  {
    id: "rep-6",
    from: "reunião muito longa de planejamento estratégico do próximo trimestre",
    to: "Planning Trimestral",
  },
];

const lotOfSnippets = [
  {
    id: "snip-1",
    trigger: "minha assinatura",
    text: "Abraço,\nEquipe Produto — Enviado em {date} às {time}\n{cursor}",
    mode: "inside" as const,
  },
  {
    id: "snip-2",
    trigger: "link da agenda",
    text: "Pode escolher o melhor horário aqui: https://exemplo.invalid/agenda",
    mode: "exact" as const,
  },
  {
    id: "snip-3",
    trigger: "pauta da reunião",
    text: "Pauta ({datetime}):\n1. Contexto e objetivo principal da semana\n2. Bloqueios técnicos e dependências externas com prazos atualizados para revisão conjunta\n3. Decisões e próximos passos com responsável definido\n4. Texto de referência: {clipboard}",
    mode: "inside" as const,
  },
  {
    id: "snip-4",
    trigger: "resposta padrão",
    text: "Recebido, obrigado pelo aviso! Vou revisar os detalhes ainda hoje e retorno com uma posição objetiva assim que concluir a verificação.",
    mode: "inside" as const,
  },
];

const modesList = [
  {
    id: "mode-email",
    name: "E-mail formal",
    prompt:
      "Reescreva como um e-mail profissional claro e objetivo, com saudação breve e fechamento cordial.",
    translateTo: null,
    shortcut: "Ctrl+Shift+E",
  },
  {
    id: "mode-en",
    name: "Inglês direto",
    prompt:
      "Traduza preservando termos técnicos e mantenha o tom conciso e natural para engenharia.",
    translateTo: "Inglês",
    shortcut: "Ctrl+Shift+I",
  },
  {
    id: "mode-longo",
    name: "Resumo executivo com nome muito longo para testar corte de linha",
    prompt:
      "Condense o ditado em até quatro tópicos objetivos separando decisões tomadas, riscos identificados, dependências de terceiros e responsáveis com prazos claros para leitura rápida.",
    translateTo: null,
    shortcut: null,
  },
];

const appStyles = [
  { id: "Code.exe", name: "VS Code", style: "verbatim" },
  { id: "OUTLOOK.EXE", name: "Outlook", style: "mode:mode-email" },
  { id: "Slack.exe", name: "Slack", style: "natural" },
  { id: "Obsidian.exe", name: "Obsidian", style: "polished" },
];

const agentUsage = {
  sourceAvailable: true,
  partial: true,
  costUsd: null,
  daily: [
    { date: "2026-12-19", tokens: 48200 },
    { date: "2026-12-20", tokens: 129450 },
    { date: "2026-12-21", tokens: 0 },
    { date: "2026-12-22", tokens: 312800 },
    { date: "2026-12-23", tokens: 94120 },
    { date: "2026-12-24", tokens: 215600 },
    { date: "2026-12-25", tokens: 164300 },
  ],
  projects: [
    { project: "lumen-desktop", tokens: 542100 },
    { project: "segunda-mente-mobile", tokens: 284900 },
    { project: "documentacao-interna", tokens: 98470 },
    { project: "scripts-de-automacao-com-nome-muito-longo", tokens: 39000 },
  ],
  sessions: [
    {
      date: "2026-12-25",
      project: "lumen-desktop",
      model: "codex-demo",
      tokens: 164300,
      costUsd: null,
    },
    {
      date: "2026-12-24",
      project: "segunda-mente-mobile",
      model: "codex-demo",
      tokens: 215600,
      costUsd: null,
    },
    {
      date: "2026-12-23",
      project: null,
      model: "codex-demo",
      tokens: 94120,
      costUsd: null,
    },
  ],
  history: [
    {
      sessionId: "sess-1",
      date: "2026-12-25",
      project: "lumen-desktop",
      agent: "codex",
      state: "active",
      lastActiveAt: new Date(now - 35 * 60_000).toISOString(),
    },
    {
      sessionId: "sess-2",
      date: "2026-12-25",
      project: "lumen-desktop",
      agent: "codex",
      state: "done",
      lastActiveAt: new Date(now - 3 * 3_600_000).toISOString(),
    },
    {
      sessionId: "sess-3",
      date: "2026-12-24",
      project: "segunda-mente-mobile",
      agent: "codex",
      state: "error",
      lastActiveAt: new Date(now - 10 * 3_600_000).toISOString(),
    },
    {
      sessionId: "sess-4",
      date: "2026-12-22",
      project: "documentacao-interna",
      agent: "codex",
      state: "interrupted",
      lastActiveAt: new Date(now - 72 * 3_600_000).toISOString(),
    },
    {
      sessionId: "sess-5",
      date: "2026-12-20",
      project: null,
      agent: "codex",
      state: "unknown",
      lastActiveAt: null,
    },
  ],
};

export default {
  flow_history: historyEntries,
  flow_stats: {
    week: {
      words: 14560,
      seconds: 6240,
      dictations: 118,
      wordsPerMinute: 140,
      minutesSaved: 219.6,
    },
    month: {
      words: 41890,
      seconds: 17950,
      dictations: 382,
      wordsPerMinute: 140,
      minutesSaved: 631.7,
    },
    all: {
      words: 184230,
      seconds: 78950,
      dictations: 1648,
      wordsPerMinute: 140,
      minutesSaved: 2778.3,
    },
    daily,
    apps: {
      "VS Code": 18420,
      Outlook: 8940,
      Slack: 6150,
      Obsidian: 4820,
      "Navegador Web": 2190,
      Terminal: 980,
      "Editor de Texto Muito Longo": 390,
    },
    streak: 19,
  },
  flow_words: {
    words: lotOfWords,
    replacements: lotOfReplacements,
  },
  flow_snippets: lotOfSnippets,
  flow_styles: appStyles,
  flow_modes_list: modesList,
  flow_running_apps: [
    { id: "WINWORD.EXE", name: "Word" },
    { id: "Notion.exe", name: "Notion" },
    { id: "Discord.exe", name: "Discord" },
  ],
  flow_mode_test: (args?: { sample?: string }) =>
    `Resultado simulado:\n${(args?.sample ?? "").trim() || "(vazio)"}`,
  mochi_button_catalog: [
    {
      id: "prev",
      icon: "chevronLeft",
      label: "Previous track",
      ladoLigado: true,
    },
    { id: "play", icon: "play", label: "Play", ladoLigado: true },
    { id: "next", icon: "chevronRight", label: "Next track", ladoLigado: true },
    { id: "mute", icon: "volumeOff", label: "Mute", ladoLigado: true },
    { id: "undo", icon: "refresh", label: "Undo", ladoLigado: true },
    { id: "lock", icon: "lock", label: "Lock screen", ladoLigado: true },
  ],
  mochi_buttons: [
    {
      id: "prev",
      icon: "chevronLeft",
      label: "Previous track",
      available: true,
      reason: null,
    },
    { id: "play", icon: "play", label: "Play", available: true, reason: null },
    {
      id: "next",
      icon: "chevronRight",
      label: "Next track",
      available: false,
      reason: "Nenhuma mídia ativa",
    },
    {
      id: "mute",
      icon: "volumeOff",
      label: "Mute",
      available: true,
      reason: null,
    },
    {
      id: "undo",
      icon: "refresh",
      label: "Undo",
      available: true,
      reason: null,
    },
    {
      id: "lock",
      icon: "lock",
      label: "Lock screen",
      available: true,
      reason: null,
    },
  ],
  agent_usage_read: agentUsage,
  open_codex_session: true,
  secret_present: (args?: { key?: string }) =>
    args?.key === "elevenlabs-api-key",
  flow_models_diagnostic: "whisper: ready\nbackend: cpu\nversao: preview-local",
  flow_dictation_diagnostic: "ditados=1648\nwpm=140\nlatencia_media_ms=420",
  flow_check_cancel_key: null,
  flow_copy: true,
};
