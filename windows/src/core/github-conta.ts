// A conta do GitHub pelo GitHub CLI já logado (github_conta.rs). Aqui ficam o formato que o Rust devolve
// e a regra do que a tela mostra em cada estado. O token nunca passa por aqui: quem o pede ao `gh` é o Rust,
// na hora de cada uso.

import { ask, type AskResult } from "./ask";

export type FonteGithub = "gh" | "colado" | "nenhuma";
export type EstadoGh = "ausente" | "deslogado" | "logado";

export interface ContaGithub {
  fonte: FonteGithub;
  gh: EstadoGh;
  login: string | null;
  erro: string | null;
}

export type AcaoConta = "usar" | "entrar" | "verificar" | "desconectar";

export interface TelaConta {
  /** "conectado": usando o gh. "encontrada": gh logado, ainda não escolhido. "pendente": gh escolhido mas sem login. "sem-gh": falta instalar ou logar. */
  estado: "conectado" | "encontrada" | "pendente" | "sem-gh";
  texto: string;
  acoes: AcaoConta[];
  /** Avisos extras (token colado em uso, erro ao olhar o gh). */
  notas: string[];
}

export const ROTULOS: Record<AcaoConta, string> = {
  usar: "Usar esta conta",
  entrar: "Entrar no GitHub",
  verificar: "Verificar de novo",
  desconectar: "Desconectar",
};

export const AVANCADO =
  "Avançado: se preferir, cole um token nos campos do cartão GitHub, mais abaixo. O token colado fica só no cofre do sistema.";

const INSTALAR =
  "O GitHub CLI não está instalado. Instale em https://cli.github.com e clique em Verificar de novo.";
const SEM_LOGIN =
  "O GitHub CLI está instalado, mas sem login. Clique em Entrar no GitHub, conclua no navegador e depois em Verificar de novo.";

/** O que a tela mostra para o que o Rust respondeu. */
export function telaDaConta(c: ContaGithub): TelaConta {
  const notas: string[] = [];
  if (c.erro) notas.push(c.erro);
  if (c.fonte === "colado")
    notas.push(
      "Há um token colado em uso. Conectar pelo GitHub CLI passa a valer no lugar dele.",
    );
  if (c.gh === "logado" && c.login) {
    if (c.fonte === "gh") {
      return {
        estado: "conectado",
        texto: `Conectado como ${c.login} (pelo GitHub CLI)`,
        acoes: ["verificar", "desconectar"],
        notas,
      };
    }
    return {
      estado: "encontrada",
      texto: `Conta encontrada: ${c.login}`,
      acoes: ["usar", "verificar"],
      notas,
    };
  }
  const texto = c.gh === "ausente" ? INSTALAR : SEM_LOGIN;
  if (c.fonte === "gh") {
    return {
      estado: "pendente",
      texto: `Você escolheu o GitHub CLI, mas ele não está pronto. ${texto}`,
      acoes: ["entrar", "verificar", "desconectar"],
      notas,
    };
  }
  return { estado: "sem-gh", texto, acoes: ["entrar", "verificar"], notas };
}

/** Um repositório da conta do `gh`: o ID do nó do GitHub, o `dono/nome`, o link e a última atualização (ISO). */
export interface RepoGithub {
  id: string;
  nameWithOwner: string;
  url: string;
  updatedAt: string;
}

/** O inventário da conta: vazio sem conta escolhida; `antigo` quando os repositórios vêm do cache. */
export interface InventarioGithub {
  login: string | null;
  repos: RepoGithub[];
  /** Unix ms da leitura que vale (a de agora, ou a do cache quando a de agora falhou). */
  lidoEm: number | null;
  antigo: boolean;
  erro: string | null;
}

export const GithubContaBridge = {
  estado: (): Promise<AskResult<ContaGithub>> =>
    ask<ContaGithub>("github_conta_estado"),
  /** Todos os repositórios da conta do `gh`, com o cache da mesma conta quando a leitura falha. */
  inventario: (): Promise<AskResult<InventarioGithub>> =>
    ask<InventarioGithub>("github_conta_inventario"),
  usarGh: (): Promise<AskResult<ContaGithub>> =>
    ask<ContaGithub>("github_conta_usar_gh"),
  desconectar: (): Promise<AskResult<ContaGithub>> =>
    ask<ContaGithub>("github_conta_desconectar"),
  /** Os repositórios da conta do `gh`, para escolher com um clique. */
  repos: (): Promise<AskResult<string[]>> =>
    ask<string[]>("github_conta_repos"),
  entrar: (): Promise<AskResult<"terminal" | "instalar">> =>
    ask<"terminal" | "instalar">("github_conta_entrar"),
};
