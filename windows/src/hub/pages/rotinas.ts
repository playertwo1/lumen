// Página "Rotinas" do Hub (J9.5, J9.6): listas ordenadas de chamadas de ferramentas que o dono vê por
// inteiro antes de aprovar. O Lumen só propõe (cartão); salvar, aprovar, editar (que pede nova
// aprovação), apagar e rodar são cliques daqui. Vazio por padrão. Sem timer: a página lê quando
// abre e quando o Rust avisa que mudou. Texto de ferramenta e argumento entra como texto.

import { clear, h } from "../../views/dom";
import { onEvent } from "../../core/bridge";
import {
  RotinasBridge,
  argumentosTexto,
  estadoLabel,
  horarioLabel,
  lerPassos,
  passosTexto,
  riscoLabel,
  type PassoView,
  type PropostaView,
  type RotinaView,
  type RotinasResult,
  type RotinasView,
} from "../../core/rotinas";
import { kindLabel } from "../../core/vigia";
import { t } from "../../i18n/i18n";
import type { HubContext } from "../shell";
import { button } from "../ui";

export async function rotinasPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "rotinas",
      t("Routines"),
      t("Ordered lists of tools you approve whole. Lumen only proposes; a routine runs only after your approval, and a high-risk step still asks for a click every time."),
      [],
      true,
    ),
  );
  const message = h("div", { class: "hub-note ac-error", role: "alert" });
  const report = h("div", { class: "hub-note", role: "status" });
  const proposalsBox = h("div", { class: "av-list" });
  const listBox = h("div", { class: "av-list" });
  const formBox = h("div", { class: "av-settings" });
  page.append(message, report, proposalsBox, listBox, formBox);

  let view: RotinasView | null = null;
  let left = false;

  function show(result: RotinasResult<RotinasView>) {
    message.textContent = "";
    if (!result.ok) {
      message.textContent = result.error;
      return;
    }
    view = result.value;
    draw();
  }

  function stepsList(passos: PassoView[]): HTMLElement {
    const list = h("ol", { class: "av-context" });
    for (const p of passos) {
      list.append(
        h("li", {},
          h("div", { class: "av-title", text: p.ferramenta }),
          h("div", { class: "hub-note", text: `${riscoLabel(p.risco)} · ${p.descricao}` }),
          h("div", { class: "av-quote", text: argumentosTexto(p.argumentos) }),
        ),
      );
    }
    return list;
  }

  function proposalCard(p: PropostaView): HTMLElement {
    const actions = h("div", { class: "av-actions" });
    if (!p.erro) actions.append(button(t("Approve and save"), () => void RotinasBridge.approveProposal(p.id).then(show), "primary", true));
    actions.append(button(t("Discard"), () => void RotinasBridge.dismissProposal(p.id).then(show), "", true));
    const card = h("div", { class: "av-card", "data-kind": "suggestion" },
      h("div", { class: "av-title", text: t("Lumen proposes the routine {name}", { name: p.nome }) }),
      h("div", { class: "hub-note", text: t("Nothing was saved or run. Check every step before approving.") }),
    );
    if (p.horario) card.append(h("div", { class: "hub-note", text: horarioLabel(p.horario) }));
    if (p.erro) card.append(h("div", { class: "hub-note ac-error", text: p.erro }));
    card.append(stepsList(p.passos), actions);
    return card;
  }

  function routineCard(r: RotinaView): HTMLElement {
    const actions = h("div", { class: "av-actions" });
    if (!r.aprovada && !r.erro) actions.append(button(t("Approve"), () => void RotinasBridge.approve(r.id, r.impressao).then(show), "primary", true));
    if (r.aprovada && !r.erro) {
      actions.append(
        button(t("Run"), () => {
          report.textContent = t("Running the routine…");
          void RotinasBridge.run(r.id).then((res) => {
            report.textContent = res.ok ? res.value : res.error;
          });
        }, "primary", true),
      );
    }
    actions.append(
      button(t("Edit"), () => drawForm(r), "", true),
      button(t("Delete"), () => void RotinasBridge.remove(r.id).then(show), "danger", true),
    );
    const card = h("div", { class: "av-card", "data-state": r.aprovada ? "approved" : "pending" },
      h("div", { class: "av-title", text: r.nome }),
      h("div", { class: "hub-note", text: estadoLabel(r) }),
    );
    if (r.horario) card.append(h("div", { class: "hub-note", text: horarioLabel(r.horario) }));
    if (r.vigia) card.append(h("div", { class: "hub-note", text: t("Runs when a watcher fires") }));
    if (r.erro) card.append(h("div", { class: "hub-note ac-error", text: r.erro }));
    if (r.ultima) card.append(h("div", { class: "hub-note", text: ultimaLabel(r.ultima.fim, r.ultima.passo) }));
    card.append(stepsList(r.passos), actions);
    return card;
  }

  function drawForm(r: RotinaView | null) {
    clear(formBox);
    if (!view) return;
    const name = h("input", { type: "text", class: "hub-input", maxlength: String(view.maxNome), value: r?.nome ?? "", "aria-label": t("Routine name") }) as HTMLInputElement;
    const steps = h("textarea", { class: "hub-input", rows: "6", "aria-label": t("Steps") }) as HTMLTextAreaElement;
    steps.value = r ? passosTexto(r.passos) : "";
    const time = h("input", { type: "time", class: "hub-input", value: r?.horario ? `${String(r.horario.hora).padStart(2, "0")}:${String(r.horario.minuto).padStart(2, "0")}` : "", "aria-label": t("Time") }) as HTMLInputElement;
    const until = h("input", { type: "date", class: "hub-input", value: r?.horario?.ate ?? "", "aria-label": t("Until") }) as HTMLInputElement;
    // O vigia que dispara a rotina: um dos existentes, ou nenhum. Mudar isto muda a impressão e pede nova aprovação.
    const vigia = h("select", { class: "hub-input", "aria-label": t("Watcher id") }) as HTMLSelectElement;
    vigia.append(h("option", { value: "", text: t("No watcher") }));
    for (const v of view.vigias) vigia.append(h("option", { value: v.id, text: v.target ? `${kindLabel(v.kind)}: ${v.target}` : kindLabel(v.kind) }));
    if (r?.vigia && !view.vigias.some((v) => v.id === r.vigia)) vigia.append(h("option", { value: r.vigia, text: t("A watcher that no longer exists") }));
    vigia.value = r?.vigia ?? "";
    const error = h("div", { class: "hub-note ac-error", role: "alert" });
    const save = () => {
      const lido = lerPassos(steps.value);
      if (!lido.ok) {
        error.textContent = lido.error;
        return;
      }
      let horario = null;
      if (time.value) {
        const [hora, minuto] = time.value.split(":").map(Number);
        horario = { hora, minuto, ate: until.value || null };
      }
      void RotinasBridge.save({ id: r?.id ?? null, nome: name.value, passos: lido.passos, horario, vigia: vigia.value || null }).then((res) => {
        if (!res.ok) {
          error.textContent = res.error;
          return;
        }
        clear(formBox);
        show(res);
      });
    };
    formBox.append(
      h("div", { class: "av-title", text: r ? t("Edit the routine") : t("New routine") }),
      h("div", { class: "hub-note", text: t("One step per line: the tool id, then its arguments as JSON. Saving never runs it, and a change asks for your approval again.") }),
      name,
      steps,
      h("div", { class: "av-actions" }, time, until),
      vigia,
      error,
      h("div", { class: "av-actions" }, button(t("Save"), save, "primary", true), button(t("Cancel"), () => clear(formBox), "", true)),
    );
    if (view.ferramentas.length > 0) {
      formBox.append(h("div", { class: "hub-note", text: t("Available tools: {list}", { list: view.ferramentas.map((f) => f.id).join(", ") }) }));
    }
  }

  function ultimaLabel(fim: string, passo: number | null): string {
    switch (fim) {
      case "concluida":
        return t("Last run: finished");
      case "falhou":
        return t("Last run: stopped at step {n}", { n: String(passo ?? 0) });
      default:
        return t("Last run: stopped early");
    }
  }

  function draw() {
    if (!view) return;
    clear(proposalsBox);
    for (const p of view.propostas) proposalsBox.append(proposalCard(p));
    clear(listBox);
    listBox.append(h("div", { class: "av-title", text: t("Your routines") }));
    if (view.rotinas.length === 0) listBox.append(h("div", { class: "hub-note", text: t("No routines yet. Nothing runs by itself.") }));
    for (const r of view.rotinas) listBox.append(routineCard(r));
    listBox.append(h("div", { class: "av-actions" }, button(t("New routine"), () => drawForm(null), "", true)));
  }

  const reload = () => {
    if (!left) void RotinasBridge.view().then(show);
  };
  const unlisten = await onEvent("rotinas-changed", reload);
  reload();
  ctx.onLeave = () => {
    left = true;
    unlisten();
  };
}
