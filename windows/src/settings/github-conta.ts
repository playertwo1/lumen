// "Conectar com o GitHub": o cartão da conta, usado em Ajustes → Integrações e na página de ajudantes de
// repositório. Só olha o `gh` quando abre e quando o dono clica; não há timer.

import { alertBanner, statusBanner } from "../core/live-region";
import { h, clear } from "../views/dom";
import { errorState } from "../hub/ui";
import {
  AVANCADO,
  GithubContaBridge,
  ROTULOS,
  telaDaConta,
  type AcaoConta,
  type ContaGithub,
} from "../core/github-conta";

export function githubContaSection(onChange?: () => void): HTMLElement {
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const card = h(
    "section",
    { class: "gh-conta" },
    h("h2", {}, h("span", { text: "Conectar com o GitHub" })),
    body,
  );

  let conta: ContaGithub | null = null;
  let lastAviso = "";
  let lastAvisoTipo: "info" | "err" = "err";
  let aviso = "";
  let avisoTipo: "info" | "err" = "err";
  let ocupado = false;

  async function rodar(acao: AcaoConta) {
    if (ocupado) return;
    ocupado = true;
    aviso = "";
    draw();
    const r =
      acao === "usar"
        ? await GithubContaBridge.usarGh()
        : acao === "desconectar"
          ? await GithubContaBridge.desconectar()
          : acao === "verificar"
            ? await GithubContaBridge.estado()
            : await GithubContaBridge.entrar();
    ocupado = false;
    if (!r.ok) {
      aviso = r.error;
      avisoTipo = "err";
    } else if (acao === "entrar") {
      avisoTipo = "info";
      aviso =
        r.value === "terminal"
          ? "Um terminal abriu para entrar no GitHub. Conclua no navegador e clique em Verificar de novo."
          : "Abri a página do GitHub CLI. Instale, entre no GitHub e clique em Verificar de novo.";
    } else {
      conta = r.value as ContaGithub;
      if (acao === "usar" || acao === "desconectar") onChange?.();
    }
    draw();
  }

  function draw() {
    clear(body);
    if (!conta) {
      if (aviso) {
        body.append(
          errorState(
            "Não foi possível verificar o GitHub CLI",
            aviso,
            () => void rodar("verificar"),
            "Tentar de novo",
          ),
        );
      } else {
        body.append(
          h("div", { class: "hint", text: "Procurando o GitHub CLI…" }),
        );
      }
      return;
    }
    const tela = telaDaConta(conta);
    body.append(
      h(
        "div",
        { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap" },
        h("strong", { text: tela.texto }),
      ),
    );
    for (const n of tela.notas)
      body.append(h("div", { class: "hint", text: n }));
    const linha = h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" });
    for (const acao of tela.acoes) {
      const b = h("button", {
        class: acao === "usar" || acao === "entrar" ? "primary" : "",
        text: ROTULOS[acao],
      });
      b.disabled = ocupado;
      b.addEventListener("click", () => void rodar(acao));
      linha.append(b);
    }
    body.append(linha);
    if (aviso) {
      const silent = aviso === lastAviso && avisoTipo === lastAvisoTipo;
      body.append(
        avisoTipo === "info"
          ? statusBanner({
              class: "notice ok",
              text: aviso,
              silent,
            })
          : alertBanner({
              class: "notice err",
              text: aviso,
              silent,
            }),
      );
    }
    lastAviso = aviso;
    lastAvisoTipo = avisoTipo;
    body.append(h("div", { class: "hint", text: AVANCADO }));
  }

  void rodar("verificar");
  return card;
}
