// Dados sintéticos para a prévia de Rotinas, Resumo e vigias, Ajudantes/PRs, Controle do PC e Navegação web.
// Apenas dados inventados; nenhum caminho pessoal, token ou comando global (boot, flow_status, hub_shown).

const agora = Date.now();
const min = 60_000;
const hora = 3_600_000;
const dia = 86_400_000;

const vigiaView = {
  summaryOn: true,
  summaryHour: 8,
  summaryMin: 30,
  summaryDay: new Date(agora).toISOString().slice(0, 10),
  beforeOn: true,
  afterOn: true,
  mcResumoPausado: false,
  mcResumo: {
    pausado: false,
    lidoEmMs: agora - 18 * min,
    reposLidos: 7,
    prsAbertas: 14,
    abertasParcial: true,
    prsFechadas: 5,
    prsIntegradas: 19,
    ciFalho: 3,
    conflitos: 2,
    revisaoPendente: 6,
    mudancasPedidas: 1,
    tarefasTotal: 28,
    tarefasConcluidas: 19,
    tarefasBloqueadas: 3,
    sugestoes: [
      "Resolver os 2 conflitos em PRs abertas há mais de 3 dias antes de integrar novos commits.",
      "Revisar as 3 falhas de CI recorrentes no repositório exemplo/app-desktop-principal-com-nome-longo.",
      "Desbloquear 3 tarefas paradas no quadro técnico que aguardam validação de acessibilidade.",
    ],
  },
  ownChat: true,
  vigias: [
    {
      id: "vg-1",
      kind: "ci",
      target: "exemplo/app-desktop-principal-com-nome-longo",
      targetId: "exemplo/app-desktop-principal-com-nome-longo",
      intervalMin: 15,
      enabled: true,
      offByFailures: false,
      failures: 0,
      nextMs: agora + 9 * min,
      ci: {
        state: "failed",
        sha: "a1b2c3d",
        workflow: "CI / Build e testes",
      },
      history: [
        { atMs: agora - 6 * min, result: "alert" },
        { atMs: agora - 21 * min, result: "ok" },
      ],
    },
    {
      id: "vg-2",
      kind: "prStatus",
      target: "exemplo/cli-utilitario",
      targetId: "exemplo/cli-utilitario",
      intervalMin: 30,
      enabled: true,
      offByFailures: false,
      failures: 3,
      nextMs: agora + 12 * min,
      ci: null,
      history: [
        { atMs: agora - 18 * min, result: "failed" },
        { atMs: agora - 48 * min, result: "failed" },
      ],
    },
    {
      id: "vg-3",
      kind: "groupKeyword",
      target: "Equipe Produto & Design (grupo com nome comprido)",
      targetId: "chat-grupo-1",
      intervalMin: 10,
      enabled: true,
      offByFailures: false,
      failures: 0,
      nextMs: agora + 4 * min,
      ci: null,
      keywords: ["lançamento", "prazo", "bloqueio", "acessibilidade"],
      urgent: true,
      cooldownMin: 15,
      history: [{ atMs: agora - 10 * min, result: "ok" }],
    },
    {
      id: "vg-4",
      kind: "radar",
      target: "int-design|https://noticias.exemplo/acessibilidade",
      targetId: "int-design|https://noticias.exemplo/acessibilidade",
      intervalMin: 60,
      enabled: false,
      offByFailures: true,
      failures: 10,
      nextMs: 0,
      ci: null,
      radarStatus: "Redirecionamento bloqueado fora da lista permitida",
      history: [{ atMs: agora - 4 * hora, result: "disabled" }],
    },
  ],
  chats: [
    { chatId: "chat-1", name: "Marina Costa", isGroup: false },
    { chatId: "chat-2", name: "Diego Almeida", isGroup: false },
    {
      chatId: "chat-grupo-1",
      name: "Equipe Produto & Design (grupo com nome comprido)",
      isGroup: true,
    },
    { chatId: "chat-grupo-2", name: "Operações Semanais", isGroup: true },
  ],
  recent: [
    { atMs: agora - 4 * hora, result: "sent" },
    { atMs: agora - 28 * hora, result: "sent" },
    { atMs: agora - 52 * hora, result: "skipped" },
  ],
  latestSummary: {
    atMs: agora - 2 * hora,
    counts: {
      waiting: 5,
      tasksToday: 6,
      eventsToday: 3,
      mailUnread: 12,
      orbitOpen: 4,
      claudePct: 68,
      codexPct: 84,
      ciTotal: 7,
      ciFailed: 2,
      ciUnknown: 1,
      buildsOk: 9,
      buildsFailed: 1,
    },
  },
  recentAlerts: [
    {
      atMs: agora - 12 * min,
      kind: "prEvent",
      repo: "exemplo/app-desktop-principal-com-nome-longo",
      sha: "",
      workflow: "",
      prNumber: 418,
      estado: "ci_falhou",
      origem: "GitHub",
      idadeMs: 2 * hora,
      sourceUrl:
        "https://github.com/exemplo/app-desktop-principal-com-nome-longo/pull/418",
      acaoSugerida: "Abrir a PR e revisar o passo de testes.",
    },
    {
      atMs: agora - 45 * min,
      kind: "ci",
      repo: "exemplo/cli-utilitario",
      sha: "f9e8d7c",
      workflow: "Release check",
    },
    {
      atMs: agora - 3 * hora,
      kind: "radar",
      repo: "",
      sha: "",
      workflow: "",
      tema: "Padrões de acessibilidade web",
      sourceUrl: "https://noticias.exemplo/acessibilidade",
      excerpt: "Nova recomendação publicada sobre alvos de clique e contraste.",
    },
  ],
  recentBefores: [
    {
      atMs: agora - 25 * min,
      title: "Revisão de acessibilidade do Hub com Marina e equipe de produto",
      minutes: 30,
      chats: [
        {
          name: "Marina Costa",
          waiting: true,
          messages: [
            {
              fromMe: false,
              text: "Traz as capturas em 1000×700 para conferirmos o empilhamento das colunas.",
            },
            {
              fromMe: true,
              text: "Separei antes e depois de todas as páginas.",
            },
          ],
        },
      ],
      tasks: [
        "Revisar contraste dos textos secundários",
        "Conferir foco por teclado nos botões de ação",
      ],
      mails: [
        {
          sender: "Marina Costa",
          subject: "Pauta da revisão de acessibilidade",
        },
      ],
      promises: 2,
      memoriaNotas: [
        "Evitar faixa colorida lateral em caixas arredondadas; preferir borda inteira.",
      ],
    },
  ],
  recentAfters: [
    {
      atMs: agora - 2 * hora,
      title: "Planejamento semanal de entregas",
      todosCount: 4,
      chats: ["Equipe Produto & Design"],
      mailsCount: 2,
      preparedCount: 2,
      summary:
        "Definidas prioridades da semana: corrigir falhas de CI, revisar PRs abertas com conflito e validar estados vazios.",
    },
  ],
  maxVigias: 20,
  minInterval: 1,
  maxInterval: 1440,
  defaults: {
    message: 5,
    groupKeyword: 10,
    mail: 15,
    ci: 15,
    prStatus: 30,
    taskToday: 60,
    quota: 30,
    radar: 60,
  },
  running: false,
};

const interessesLista = {
  ativos: [
    {
      id: "int-design",
      tema: "Padrões de acessibilidade web",
      fonte: "dono",
      estado: "ativo",
      desdeMs: agora - 5 * dia,
    },
    {
      id: "int-tauri",
      tema: "Notas de versão do ambiente desktop com texto mais comprido para testar quebra de linha",
      fonte: "lumen",
      estado: "pausado",
      desdeMs: agora - 12 * dia,
    },
  ],
  sugeridos: [
    {
      id: "int-ts",
      tema: "Boas práticas de desempenho em listas longas",
      fonte: "lumen",
      estado: "sugerido",
      desdeMs: agora - 6 * hora,
    },
  ],
};

const rotinasView = {
  rotinas: [
    {
      id: "rot-1",
      nome: "Modo foco matinal — ajustar volume e preparar resumo de tarefas",
      passos: [
        {
          ferramenta: "volume",
          descricao: "Ajusta o volume do sistema",
          risco: "low",
          argumentos: { nivel: 30 },
          previa: "Definir volume para 30%",
        },
        {
          ferramenta: "notificar",
          descricao: "Exibe aviso local no Hub",
          risco: "low",
          argumentos: {
            titulo: "Hora de foco",
            texto: "Blocos de 50 min iniciados.",
          },
          previa: "Mostrar aviso: Hora de foco",
        },
      ],
      horario: { hora: 9, minuto: 0, dias: [0, 1, 2, 3, 4], ate: null },
      vigia: null,
      aprovada: true,
      impressao: "imp-rot-1",
      erro: null,
      ultima: {
        emMs: agora - 2 * hora,
        fim: "concluida",
        passo: null,
        erroCategoria: null,
      },
    },
    {
      id: "rot-2",
      nome: "Aviso quando o CI falhar no repositório principal",
      passos: [
        {
          ferramenta: "abrir_app",
          descricao: "Abre aplicativo autorizado",
          risco: "medium",
          argumentos: { nome: "Terminal" },
          previa: "Abrir aplicativo Terminal",
        },
        {
          ferramenta: "executar_comando",
          descricao: "Executa diagnóstico local",
          risco: "high",
          argumentos: { comando: "npm test -- --quick" },
          previa: "Executar diagnóstico rápido (pede clique a cada vez)",
        },
      ],
      horario: null,
      vigia: "vg-1",
      aprovada: false,
      impressao: "imp-rot-2",
      erro: null,
      ultima: {
        emMs: agora - 1 * dia,
        fim: "falhou",
        passo: 2,
        erroCategoria: "tempo_esgotado",
      },
    },
    {
      id: "rot-3",
      nome: "Rotina com erro de validação",
      passos: [
        {
          ferramenta: "ferramenta_removida",
          descricao: "Ferramenta não disponível",
          risco: null,
          argumentos: {},
          previa: "Ferramenta indisponível",
        },
      ],
      horario: { hora: 18, minuto: 30, dias: [], ate: "2026-12-31" },
      vigia: null,
      aprovada: false,
      impressao: "imp-rot-3",
      erro: "Passo 1: a ferramenta “ferramenta_removida” não está registrada.",
      ultima: null,
    },
  ],
  propostas: [
    {
      id: "prop-rot-1",
      nome: "Pausa rápida no fim da tarde",
      passos: [
        {
          ferramenta: "notificar",
          descricao: "Mostra lembrete local",
          risco: "low",
          argumentos: {
            titulo: "Alongamento",
            texto: "5 minutos fora da tela.",
          },
          previa: "Mostrar aviso: Alongamento",
        },
      ],
      horario: { hora: 17, minuto: 0, dias: [0, 1, 2, 3, 4], ate: null },
      erro: null,
    },
  ],
  ferramentas: [
    {
      id: "volume",
      descricao: "Ajusta o volume do sistema",
      risco: "low",
      esquema: {
        type: "object",
        properties: { nivel: { type: "number", minimum: 0, maximum: 100 } },
        required: ["nivel"],
      },
    },
    {
      id: "notificar",
      descricao: "Exibe um aviso local no desktop",
      risco: "low",
      esquema: {
        type: "object",
        properties: {
          titulo: { type: "string", maxLength: 80 },
          texto: { type: "string", maxLength: 240 },
        },
        required: ["titulo"],
      },
    },
    {
      id: "abrir_app",
      descricao: "Abre um aplicativo da lista autorizada",
      risco: "medium",
      esquema: {
        type: "object",
        properties: { nome: { type: "string", maxLength: 64 } },
        required: ["nome"],
      },
    },
  ],
  maxPassos: 12,
  maxNome: 80,
  vigias: [
    {
      id: "vg-1",
      kind: "ci",
      target: "exemplo/app-desktop-principal-com-nome-longo",
    },
    { id: "vg-2", kind: "prStatus", target: "exemplo/cli-utilitario" },
  ],
  cerebroDisponivel: true,
};

const ajudantesRepos = [
  {
    repo: "exemplo/app-desktop-principal-com-nome-longo",
    revisor: true,
    triagem: true,
    consertaCi: true,
    autonomo: false,
  },
  {
    repo: "exemplo/cli-utilitario",
    revisor: true,
    triagem: false,
    consertaCi: false,
    autonomo: true,
  },
  {
    repo: "exemplo/documentacao-publica",
    revisor: false,
    triagem: false,
    consertaCi: false,
    autonomo: false,
  },
];

const prsAbertas = {
  prs: [
    {
      id: "pr-1",
      repo: "exemplo/app-desktop-principal-com-nome-longo",
      number: 418,
      title:
        "Corrigir contraste dos textos secundários e alinhamento em janelas estreitas de 1000px",
      url: "https://github.com/exemplo/app-desktop-principal-com-nome-longo/pull/418",
      ci: "failure",
      conflito: false,
      isDraft: false,
      review: "changesRequested",
      autor: "marina-exemplo",
      atualizadaEm: new Date(agora - 35 * min).toISOString(),
    },
    {
      id: "pr-2",
      repo: "exemplo/app-desktop-principal-com-nome-longo",
      number: 415,
      title: "Simplificar filtro de tarefas por data",
      url: "https://github.com/exemplo/app-desktop-principal-com-nome-longo/pull/415",
      ci: "success",
      conflito: false,
      isDraft: false,
      review: "approved",
      autor: "diego-exemplo",
      atualizadaEm: new Date(agora - 3 * hora).toISOString(),
    },
    {
      id: "pr-3",
      repo: "exemplo/cli-utilitario",
      number: 89,
      title: "Atualizar leitura de argumentos de saída em formato JSON",
      url: "https://github.com/exemplo/cli-utilitario/pull/89",
      ci: "success",
      conflito: true,
      isDraft: false,
      review: "pending",
      autor: "ana-exemplo",
      atualizadaEm: new Date(agora - 7 * hora).toISOString(),
    },
    {
      id: "pr-4",
      repo: "exemplo/documentacao-publica",
      number: 12,
      title: "Adicionar guia rápido de atalhos de teclado",
      url: "https://github.com/exemplo/documentacao-publica/pull/12",
      ci: "pending",
      conflito: false,
      isDraft: true,
      review: "pending",
      autor: "rafa-exemplo",
      atualizadaEm: new Date(agora - 1 * dia).toISOString(),
    },
    {
      id: "pr-5",
      repo: "exemplo/cli-utilitario",
      number: 84,
      title: "Ajustar exemplos do arquivo README",
      url: "https://github.com/exemplo/cli-utilitario/pull/84",
      ci: "none",
      conflito: false,
      isDraft: false,
      review: "pending",
      autor: "lucas-exemplo",
      atualizadaEm: new Date(agora - 2 * dia).toISOString(),
    },
  ],
  total: 12,
  aviso: null,
};

export default {
  vigia_view: vigiaView,
  vigia_interesses: interessesLista,
  vigia_set_mc_resumo_pausado: (args: { pausado?: boolean } = {}) => {
    const pausado = Boolean(args.pausado);
    vigiaView.mcResumoPausado = pausado;
    vigiaView.mcResumo = { ...vigiaView.mcResumo, pausado };
    return {
      ...vigiaView,
      mcResumoPausado: pausado,
      mcResumo: { ...vigiaView.mcResumo },
    };
  },
  rotinas_view: rotinasView,
  ajudantes_listar: ajudantesRepos,
  ajudantes_pastas: {
    sessoes: ["C:\\repos\\app-desktop", "C:\\repos\\cli-utilitario"],
    associacoes: [
      {
        repo: "exemplo/app-desktop-principal-com-nome-longo",
        pasta: "C:\\repos\\app-desktop",
      },
      { repo: "exemplo/cli-utilitario", pasta: "C:\\repos\\cli-utilitario" },
    ],
    semPasta: [],
  },
  ajudantes_atividade: (args: { repo?: string } = {}) => ({
    rodando: args.repo === "exemplo/app-desktop-principal-com-nome-longo",
    pendentes:
      args.repo === "exemplo/app-desktop-principal-com-nome-longo" ? 2 : 0,
    recentes: [
      {
        ajudante: "Revisor PR",
        resumo:
          "Rascunho de revisão criado para a PR #418 com 3 observações de contraste.",
        estado: "rascunho",
        emMs: agora - 24 * min,
      },
      {
        ajudante: "Conserta CI",
        resumo: "Analisando falha na suíte de layout estreito.",
        estado: "rodando",
        emMs: agora - 8 * min,
      },
    ],
  }),
  github_conta_estado: {
    fonte: "gh",
    gh: "logado",
    login: "dev-exemplo",
    erro: null,
  },
  github_conta_repos: [
    "exemplo/app-desktop-principal-com-nome-longo",
    "exemplo/cli-utilitario",
    "exemplo/documentacao-publica",
    "exemplo/biblioteca-componentes-ui",
    "exemplo/agenda-local",
  ],
  github_prs_abertas: prsAbertas,
  github_pr_pasta: (args: { repo?: string } = {}) =>
    args.repo === "exemplo/app-desktop-principal-com-nome-longo"
      ? "C:\\repos\\app-desktop"
      : null,
  computador_config: {
    ligado: true,
    apps: ["Notepad", "Visual Studio Code", "Planilha"],
    todosApps: false,
    aprovacao: "cadaPasso",
    shiftDireito: true,
    atalhoAgente: ["ControlLeft", "AltLeft", "KeyA"],
    modoAgente: "segurar",
  },
  computador_diagnostico: {
    estado: "pronto",
    versao: "1.4.2",
  },
  proativo_observacao: {
    situacao: "observando",
    desdeMs: agora - 42 * min,
  },
  web_config: {
    ligado: true,
    dominios: [
      "docs.exemplo.org",
      "noticias.exemplo",
      "github.com",
      "subdominio-muito-comprido.aplicacao.exemplo.org",
    ],
    todosSites: false,
    navegador: "firefox",
    atalhoWeb: ["ControlLeft", "AltLeft", "KeyW"],
    modoWeb: "alternar",
  },
  web_navegador: {
    escolhido: "firefox",
    instalados: ["edge", "chrome", "firefox"],
    depuracao: false,
  },
  web_diagnostico: {
    estado: "pronto",
    versao: "2.1.0",
    aberto: true,
  },
  web_firefox_estado: "sem_permissao",
};
