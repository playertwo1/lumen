// Quadro de conversas (J2.3): a projeção pura e a página do Hub, com dados sintéticos. A regra de
// "precisa de resposta", o resumo e o estado do cartão (colunas, token de uso único) estão testados
// no Rust (src-tauri/src/whatsapp/resposta.rs e kanban.rs); aqui se confere só o que a tela mostra
// e o que ela manda de volta.

import { test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals } from "./tauri.mjs";

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const agenda = await import("../src/core/agenda.ts");
const { agendaPage, proposalCard } = await import("../src/hub/pages/agenda.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);

const proposal = (over = {}) => ({
  id: "ev-1",
  token: "tok-1",
  origin: "whatsapp",
  from: "Ana Sintetica",
  excerpt: "Reunião terça 15h?",
  title: "Reunião",
  date: "2026-12-08",
  time: "15:00",
  dateNote: null,
  timeNote: null,
  durationMin: 30,
  zone: null,
  startMs: 1_796_752_800_000,
  complete: true,
  ts: 1_700_000_000_000,
  ...over,
});

test("os dias, os fusos e as notas de ambiguidade em português", () => {
  setLanguage("pt-BR");
  try {
    // 08/12/2026 18:00 UTC = 15:00 em São Paulo.
    const ms = Date.UTC(2026, 11, 8, 18, 0);
    assert.equal(agenda.clockIn(ms, "America/Sao_Paulo"), "15:00");
    assert.equal(agenda.dateIn(ms, "America/Sao_Paulo"), "2026-12-08");
    assert.equal(agenda.clockIn(ms, "+02:00"), "20:00");
    assert.equal(agenda.dayTitle("2026-12-08"), "terça, 08/12");
    assert.equal(agenda.addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(agenda.mondayOf("2026-12-06"), "2026-11-30");
    assert.equal(agenda.visibleDays("week", "2026-12-08").length, 7);
    assert.deepEqual(agenda.visibleDays("day", "2026-12-08"), ["2026-12-08"]);
    const ev = {
      id: "g1",
      source: "google",
      title: "Call",
      startMs: ms,
      endMs: ms + 3_600_000,
      allDay: false,
      tz: "America/New_York",
    };
    assert.equal(agenda.whenLabel(ev), "15:00–16:00 (13:00 em New York)");
    assert.equal(
      agenda.whenLabel({ ...ev, tz: "America/Sao_Paulo" }),
      "15:00–16:00",
    );
    assert.equal(agenda.whenLabel({ ...ev, allDay: true }), "Dia inteiro");
    assert.equal(agenda.eventsOfDay([ev], "2026-12-08").length, 1);
    assert.equal(agenda.eventsOfDay([ev], "2026-12-09").length, 0);
    assert.equal(
      agenda.sourceNote({
        id: "calcom",
        label: "Cal.com",
        state: "not_connected",
      }),
      "não conectada",
    );
    assert.equal(
      agenda.sourceNote({ id: "google", label: "Google", state: "ok" }),
      null,
    );
    assert.match(agenda.ambiguityNote("semana", "date"), /Qual semana/);
    assert.match(
      agenda.ambiguityNote("manha_ou_tarde", "time"),
      /Manhã ou tarde/,
    );
    assert.deepEqual(agenda.parseGuests("a@x.com, b@y.com;  c@z.com"), [
      "a@x.com",
      "b@y.com",
      "c@z.com",
    ]);
    assert.equal(agenda.cardReady("Reunião", "2026-12-08", "15:00"), true);
    assert.equal(agenda.cardReady("Reunião", "", "15:00"), false);
    assert.equal(agenda.createLabel([]), "Criar no Google Agenda");
    assert.equal(agenda.createLabel(["a@x.com"]), "Criar e convidar 1");
  } finally {
    setLanguage("en");
  }
});

test("os blocos do plano andam de 15 em 15 min e saem do dia útil ou se sobrepõem só no aviso", () => {
  const plan = {
    windowStartMs: 1000 * 60 * 60,
    windowEndMs: 1000 * 60 * 60 * 5,
  };
  const a = {
    taskId: "a",
    title: "A",
    startMs: 1000 * 60 * 60,
    endMs: 1000 * 60 * 90,
  };
  const b = {
    taskId: "b",
    title: "B",
    startMs: 1000 * 60 * 90,
    endMs: 1000 * 60 * 120,
  };
  assert.equal(agenda.blocksFit(plan, [a, b], []), true);
  assert.equal(
    agenda.blocksFit(plan, [a, agenda.shiftBlock(b, -1)], []),
    false,
    "sobrepõe o bloco vizinho",
  );
  assert.equal(
    agenda.blocksFit(plan, [agenda.shiftBlock(a, -1)], []),
    false,
    "sai antes do dia útil",
  );
  const ev = {
    id: "e",
    source: "google",
    title: "E",
    startMs: 1000 * 60 * 100,
    endMs: 1000 * 60 * 110,
    allDay: false,
    tz: null,
  };
  assert.equal(
    agenda.blocksFit(plan, [a, b], [ev]),
    false,
    "sobrepõe um evento",
  );
});

test("a página mostra a fonte desconectada, os dias, e nada é criado só de abrir", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const seen = [];
  const now = Date.now();
  internals.invoke = async (cmd) => {
    seen.push(cmd);
    if (cmd === "agenda_view") {
      return {
        fromMs: now - 86_400_000,
        toMs: now + 86_400_000,
        sources: [
          { id: "google", label: "Google Agenda", state: "ok" },
          { id: "calcom", label: "Cal.com", state: "not_connected" },
        ],
        events: [
          {
            id: "google:1",
            source: "google",
            title: "Dentista Sintetico",
            startMs: now,
            endMs: now + 3_600_000,
            allDay: false,
            tz: null,
          },
        ],
      };
    }
    if (cmd === "agenda_proposals") return [proposal()];
    return undefined;
  };
  const page = root();
  await agendaPage(page, makeCtx());
  await flush();
  const text = page.textContent;
  assert.match(text, /Cal\.com: não conectada/);
  assert.match(text, /Dentista Sintetico/);
  assert.match(text, /Reunião terça 15h\?/);
  assert.ok(
    !seen.some((c) => c === "agenda_create" || c === "agenda_plan_accept"),
    "abrir a página não cria nada",
  );
  assert.ok(
    page.find("button").some((b) => b.textContent === "Planejar o dia"),
  );
});

test("o cartão cria só no clique; data ambígua fica vazia e com convidados pede o clique de novo", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const created = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "agenda_create") {
      created.push(args.input);
      return { created: { id: "g9", link: null }, error: null, token: null };
    }
    return undefined;
  };
  // Ambígua: sem data, o botão fica desligado e o motivo aparece.
  const vague = proposalCard(
    proposal({
      date: null,
      dateNote: "semana",
      complete: false,
      startMs: null,
    }),
    () => {},
  );
  assert.match(vague.textContent, /Qual semana/);
  const vagueCreate = vague
    .find("button")
    .find((b) => b.textContent === "Criar no Google Agenda");
  assert.equal(vagueCreate.disabled, true);
  vagueCreate.fire("click");
  await flush();
  assert.equal(created.length, 0, "sem data não sai pedido");

  // Clara: nada é criado até o clique.
  const card = proposalCard(proposal(), () => {});
  await flush();
  assert.equal(created.length, 0, "o cartão sozinho não cria");
  const create = card
    .find("button")
    .find((b) => b.textContent === "Criar no Google Agenda");
  assert.notEqual(create.disabled, true);

  // Com convidados: o botão muda e só liga depois da confirmação dos convidados.
  const guests = card
    .find("input")
    .find(
      (i) => i.getAttribute("aria-label") === "Convidados (e-mails, opcional)",
    );
  guests.value = "ana@exemplo.test";
  guests.fire("input");
  const invite = card
    .find("button")
    .find((b) => b.textContent === "Criar e convidar 1");
  assert.equal(invite.disabled, true, "convidados pedem a confirmação");
  invite.fire("click");
  await flush();
  assert.equal(created.length, 0);
  const box = card
    .find("input")
    .find((i) => i.getAttribute("type") === "checkbox");
  box.checked = true;
  box.fire("change");
  assert.notEqual(invite.disabled, true);
  invite.fire("click");
  await flush();
  assert.equal(created.length, 1);
  assert.deepEqual(
    {
      id: created[0].id,
      token: created[0].token,
      confirmed: created[0].confirmed,
      guestsConfirmed: created[0].guestsConfirmed,
      guests: created[0].guests,
    },
    {
      id: "ev-1",
      token: "tok-1",
      confirmed: true,
      guestsConfirmed: true,
      guests: ["ana@exemplo.test"],
    },
  );
});

test("ao criar evento o cartão fica visível com aviso e botão Abrir o evento via Bridge.openUrl", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const openedUrls = [];
  let viewCalls = 0;
  const now = Date.now();
  internals.invoke = async (cmd, args) => {
    if (cmd === "agenda_view") {
      viewCalls += 1;
      return {
        fromMs: now - 86_400_000,
        toMs: now + 86_400_000,
        sources: [{ id: "google", label: "Google Agenda", state: "ok" }],
        events: [],
      };
    }
    if (cmd === "agenda_proposals") return [proposal()];
    if (cmd === "agenda_create") {
      return {
        created: { id: "g9", link: "https://calendar.google.com/event?eid=9" },
        error: null,
        token: null,
      };
    }
    if (cmd === "open_url") {
      openedUrls.push(args.url);
      return null;
    }
    return undefined;
  };

  const page = root();
  await agendaPage(page, makeCtx());
  await flush();

  const createBtn = page
    .find("button")
    .find((b) => b.textContent === "Criar no Google Agenda");
  assert.ok(createBtn);
  createBtn.fire("click");
  await flush();

  assert.match(page.textContent, /Evento criado no Google Agenda\./);
  assert.ok(viewCalls >= 2, "agenda recarrega após criar o evento");

  const openBtn = page
    .find("button")
    .find((b) => b.textContent === "Abrir o evento");
  assert.ok(openBtn, "botão Abrir o evento permanece visível");
  openBtn.fire("click");
  await flush();
  assert.deepEqual(openedUrls, ["https://calendar.google.com/event?eid=9"]);

  const closeBtn = page.find("button").find((b) => b.textContent === "Fechar");
  assert.ok(closeBtn, "botão Fechar permite dispensar o aviso");
  closeBtn.fire("click");
  assert.doesNotMatch(page.textContent, /Evento criado no Google Agenda\./);
});

test("Orbit configurado e ainda subindo: a página não diz 'Conectar o Orbit' e relê quando ele volta", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const now = Date.now();
  let orbitState = "offline";
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "agenda_view") {
      return {
        fromMs: now - 86_400_000,
        toMs: now + 86_400_000,
        sources: [{ id: "orbit", label: "Orbit", state: orbitState }],
        events: [],
      };
    }
    if (cmd === "agenda_proposals") return [];
    return undefined;
  };
  const page = root();
  const ctx = makeCtx();
  await agendaPage(page, ctx);
  await flush();
  assert.match(page.textContent, /Orbit: indisponível/);
  assert.ok(
    !page.find("button").some((b) => b.textContent === "Conectar o Orbit"),
    "Orbit configurado não oferece Conectar",
  );

  // O Orbit ficou pronto: o Rust avisa e a página relê sozinha.
  orbitState = "ok";
  emit("agenda-changed", null);
  await flush();
  assert.doesNotMatch(page.textContent, /indisponível/);
  ctx.onLeave();
});

// Releitura de uma fonte "indisponível": o timer é simulado (node:test), e a página é lida por
// setImmediate, que não depende do timer.
const esperar = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

function agendaComFontes(fontes) {
  const now = Date.now();
  return {
    fromMs: now - 86_400_000,
    toMs: now + 86_400_000,
    sources: fontes,
    events: [],
  };
}

test("Orbit indisponível: uma releitura em 60 s, e para quando a fonte volta", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let orbit = "offline";
  const leituras = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "agenda_view") {
      leituras.push(cmd);
      return agendaComFontes([{ id: "orbit", label: "Orbit", state: orbit }]);
    }
    if (cmd === "agenda_proposals") return [];
    return undefined;
  };
  const ctx = makeCtx();
  await agendaPage(root(), ctx);
  await esperar();
  assert.equal(leituras.length, 1, "a primeira leitura é a da abertura");

  t.mock.timers.tick(59_999);
  await esperar();
  assert.equal(leituras.length, 1, "antes de 60 s não relê");

  orbit = "ok";
  t.mock.timers.tick(1);
  await esperar();
  assert.equal(leituras.length, 2, "em 60 s relê uma vez");

  t.mock.timers.tick(600_000);
  await esperar();
  assert.equal(
    leituras.length,
    2,
    "com a fonte de volta, não agenda outra releitura",
  );
  ctx.onLeave();
});

test("Orbit indisponível sem volta: a releitura acontece uma vez, sem cadeia de timers", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const leituras = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "agenda_view") {
      leituras.push(cmd);
      return agendaComFontes([
        { id: "orbit", label: "Orbit", state: "offline" },
      ]);
    }
    if (cmd === "agenda_proposals") return [];
    return undefined;
  };
  const ctx = makeCtx();
  await agendaPage(root(), ctx);
  await esperar();
  t.mock.timers.tick(60_000);
  await esperar();
  assert.equal(leituras.length, 2, "uma releitura em 60 s");
  t.mock.timers.tick(600_000);
  await esperar();
  assert.equal(leituras.length, 2, "ainda indisponível, não encadeia outra");
  ctx.onLeave();
});

test("sair da página cancela a releitura pendente", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const leituras = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "agenda_view") {
      leituras.push(cmd);
      return agendaComFontes([
        { id: "orbit", label: "Orbit", state: "offline" },
      ]);
    }
    if (cmd === "agenda_proposals") return [];
    return undefined;
  };
  const ctx = makeCtx();
  await agendaPage(root(), ctx);
  await esperar();
  ctx.onLeave();
  t.mock.timers.tick(120_000);
  await esperar();
  assert.equal(leituras.length, 1, "depois de sair, nada é relido");
});

test("sem fonte indisponível não há releitura agendada", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const leituras = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "agenda_view") {
      leituras.push(cmd);
      return agendaComFontes([
        { id: "google", label: "Google Agenda", state: "ok" },
        { id: "orbit", label: "Orbit", state: "not_connected" },
      ]);
    }
    if (cmd === "agenda_proposals") return [];
    return undefined;
  };
  const ctx = makeCtx();
  await agendaPage(root(), ctx);
  await esperar();
  t.mock.timers.tick(600_000);
  await esperar();
  assert.equal(leituras.length, 1, "nada indisponível, nada relido");
  ctx.onLeave();
});

test("um só timer por vez: uma releitura extra não agenda outro", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const leituras = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "agenda_view") {
      leituras.push(cmd);
      return agendaComFontes([
        { id: "orbit", label: "Orbit", state: "offline" },
      ]);
    }
    if (cmd === "agenda_proposals") return [];
    return undefined;
  };
  const ctx = makeCtx();
  await agendaPage(root(), ctx);
  await esperar();
  emit("agenda-changed", null);
  await esperar();
  assert.equal(leituras.length, 2, "a abertura e o aviso leem a agenda");
  t.mock.timers.tick(60_000);
  await esperar();
  assert.equal(leituras.length, 3, "só um timer: uma releitura, não duas");
  ctx.onLeave();
});

test("a releitura de 60 s não tira o foco de um botão de fonte", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "agenda_view") {
      return agendaComFontes([
        { id: "google", label: "Google Agenda", state: "not_connected" },
        { id: "orbit", label: "Orbit", state: "offline" },
      ]);
    }
    if (cmd === "agenda_proposals") return [];
    return undefined;
  };
  const ctx = makeCtx();
  const page = root();
  await agendaPage(page, ctx);
  await esperar();
  const botao = page
    .find("button")
    .find((b) => b.textContent === "Conectar Google Agenda");
  assert.ok(botao, "botão de conectar o Google aparece");
  botao.focus();
  t.mock.timers.tick(60_000);
  await esperar();
  const ativo = document.activeElement;
  // O botão antigo some na releitura: o foco tem de estar no botão novo, dentro da página.
  assert.notEqual(ativo, botao, "o botão antigo foi refeito");
  assert.ok(
    page.find("button").includes(ativo),
    "o foco está num botão ainda na página, não no que saiu",
  );
  assert.equal(
    ativo.getAttribute("data-source"),
    "google",
    "o foco volta ao botão do Google",
  );
  ctx.onLeave();
});

const todayMiddayMs = () => {
  const [y, m, d] = agenda
    .dateIn(Date.now(), agenda.OWNER_ZONE)
    .split("-")
    .map(Number);
  // 15:00 UTC = 12:00 em America/Sao_Paulo (UTC-3), evitando cruzar a meia-noite com +1h.
  return Date.UTC(y, m - 1, d, 15, 0);
};

test("linhas da Agenda exibem Entrar só com link e Gravar reunião em todas as linhas", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  // Fixa o relógio ao meio-dia em America/Sao_Paulo (15:00 UTC) para que `now` e `now + 1h`
  // caiam sempre no mesmo dia no fuso do dono, mesmo quando o CI roda entre 23:00 e 23:59 BRT.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 25, 15, 0) });
  const calls = [];
  const now = todayMiddayMs();
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push({ cmd, args });
    if (cmd === "agenda_view") {
      return {
        fromMs: now - 86_400_000,
        toMs: now + 86_400_000,
        sources: [
          { id: "google", label: "Google Agenda", state: "ok" },
          { id: "orbit", label: "Orbit", state: "ok" },
        ],
        events: [
          {
            id: "google:call-1",
            source: "google",
            title: "Sync semanal",
            startMs: now,
            endMs: now + 1_800_000,
            allDay: false,
            tz: null,
            link: "https://meet.google.com/abc-defg-hij",
          },
          {
            id: "orbit:focus-1",
            source: "orbit",
            title: "Revisão de roadmap",
            startMs: now + 3_600_000,
            endMs: now + 5_400_000,
            allDay: false,
            tz: null,
          },
        ],
      };
    }
    if (cmd === "agenda_proposals") return [];
    if (cmd === "agenda_join") return undefined;
    return undefined;
  };
  const page = root();
  const ctx = makeCtx();
  await agendaPage(page, ctx);
  await flush();

  const rows = page.find("div").filter((el) => el.className === "ag-event");
  assert.equal(rows.length, 2);

  const googleButtons = rows[0].find("button");
  assert.deepEqual(
    googleButtons.map((b) => b.textContent),
    ["Entrar", "Gravar reunião"],
  );
  assert.equal(
    googleButtons[0].getAttribute("aria-label"),
    "Entrar: Sync semanal",
  );
  assert.equal(
    googleButtons[1].getAttribute("aria-label"),
    "Gravar reunião: Sync semanal",
  );

  const orbitButtons = rows[1].find("button");
  assert.deepEqual(
    orbitButtons.map((b) => b.textContent),
    ["Gravar reunião"],
    "evento sem link omite Entrar mas mantém Gravar reunião",
  );

  googleButtons[0].fire("click");
  await flush();
  assert.deepEqual(
    calls.filter((c) => c.cmd === "agenda_join"),
    [
      {
        cmd: "agenda_join",
        args: { url: "https://meet.google.com/abc-defg-hij" },
      },
    ],
  );
  ctx.onLeave();
});

test("Gravar reunião inicia nota em modo meeting, renomeia com o título, navega para notes e evita duplo clique", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const calls = [];
  const navigated = [];
  const now = Date.now();
  let resolveStart;
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push({ cmd, args });
    if (cmd === "agenda_view") {
      return {
        fromMs: now - 86_400_000,
        toMs: now + 86_400_000,
        sources: [{ id: "calcom", label: "Cal.com", state: "ok" }],
        events: [
          {
            id: "calcom:1",
            source: "calcom",
            title: "Discovery com cliente",
            startMs: now,
            endMs: now + 3_600_000,
            allDay: false,
            tz: null,
            link: "https://zoom.us/j/123456789",
          },
        ],
      };
    }
    if (cmd === "agenda_proposals") return [];
    if (cmd === "notes_start") {
      return new Promise((resolve) => {
        resolveStart = () => resolve("note-42");
      });
    }
    if (cmd === "notes_rename") return undefined;
    return undefined;
  };
  const page = root();
  const ctx = {
    ...makeCtx(),
    navigate: (dest) => navigated.push(dest),
  };
  await agendaPage(page, ctx);
  await flush();

  const recordBtn = page
    .find("button")
    .find((b) => b.textContent === "Gravar reunião");
  assert.ok(recordBtn);

  // Primeiro clique trava o botão; segundo clique enquanto pendente é ignorado.
  recordBtn.fire("click");
  assert.equal(recordBtn.disabled, true);
  assert.equal(recordBtn.getAttribute("aria-disabled"), "true");
  recordBtn.fire("click");
  await flush();
  assert.equal(
    calls.filter((c) => c.cmd === "notes_start").length,
    1,
    "duplo clique não dispara segunda gravação",
  );

  resolveStart();
  await flush();
  assert.deepEqual(
    calls.filter((c) => c.cmd === "notes_start" || c.cmd === "notes_rename"),
    [
      { cmd: "notes_start", args: { mode: "meeting" } },
      {
        cmd: "notes_rename",
        args: { id: "note-42", title: "Discovery com cliente" },
      },
    ],
  );
  assert.deepEqual(navigated, ["notes"]);
  assert.equal(recordBtn.disabled, false);
  ctx.onLeave();
});

test("falhas em Entrar e Gravar reunião aparecem no banner ao vivo e reabilitam o botão", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const navigated = [];
  const now = Date.now();
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "agenda_view") {
      return {
        fromMs: now - 86_400_000,
        toMs: now + 86_400_000,
        sources: [{ id: "google", label: "Google Agenda", state: "ok" }],
        events: [
          {
            id: "google:err-1",
            source: "google",
            title: "Design Critique",
            startMs: now,
            endMs: now + 2_700_000,
            allDay: false,
            tz: null,
            link: "https://meet.google.com/xyz-uvwx-yz",
          },
        ],
      };
    }
    if (cmd === "agenda_proposals") return [];
    if (cmd === "agenda_join") {
      throw "Esse link não é de uma videochamada conhecida.";
    }
    if (cmd === "notes_start") {
      throw "Baixe o modelo de voz primeiro, em Ajustes → Reconhecimento.";
    }
    return undefined;
  };
  const page = root();
  const ctx = {
    ...makeCtx(),
    navigate: (dest) => navigated.push(dest),
  };
  await agendaPage(page, ctx);
  await flush();

  const joinBtn = page.find("button").find((b) => b.textContent === "Entrar");
  const recordBtn = page
    .find("button")
    .find((b) => b.textContent === "Gravar reunião");
  assert.ok(joinBtn);
  assert.ok(recordBtn);

  joinBtn.fire("click");
  await flush();
  assert.equal(joinBtn.disabled, false);
  assert.match(page.textContent, /videochamada conhecida/);

  recordBtn.fire("click");
  await flush();
  assert.equal(recordBtn.disabled, false);
  assert.equal(navigated.length, 0, "falha ao gravar não navega para notes");
  assert.match(page.textContent, /modelo de voz primeiro/);
  ctx.onLeave();
});
