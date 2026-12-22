#!/usr/bin/env python3
"""Empacota a extensão do Firefox do Lumen (NW-A.9) em .xpi e gera o updates.json da Mozilla.

    python3 scripts/empacotar-firefox.py --saida PASTA [--assinado ARQUIVO.xpi]

Sem --assinado, zipa só os arquivos de windows/firefox-extension (manifest.json, *.js, *.html e
icone-128.png), em ordem de nome e com datas fixas: o mesmo código vira os mesmos bytes em qualquer
máquina. Com --assinado, usa o .xpi que a Mozilla assinou e confere o id e a versão do manifesto.
Nos dois casos grava PASTA/lumen-firefox-<versão>.xpi e PASTA/updates.json. O updates.json aponta para
a release da tag firefox-v<versão> e traz o SHA-256 do .xpi (update_hash).

Só biblioteca padrão. Erro sai com código 2 e uma linha em stderr.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXTENSAO = ROOT / "windows" / "firefox-extension"

# Base das releases públicas: a tag firefox-v<versão> guarda o .xpi com versão; a release fixa
# firefox-latest guarda o updates.json que o Firefox consulta (update_url do manifesto).
URL_DAS_RELEASES = "https://github.com/playertwo1/lumen/releases/download"

# Data fixa dos arquivos dentro do zip: o zip não guarda hora de máquina.
DATA_FIXA = (2026, 1, 1, 0, 0, 0)

# Só estes nomes entram no pacote; qualquer outro arquivo na pasta recusa o empacotamento.
ARQUIVO_PERMITIDO = re.compile(
    r"^(manifest\.json|[a-z0-9-]+\.js|[a-z0-9-]+\.html|icone-128\.png)$"
)
VERSAO = re.compile(r"^\d+(\.\d+){0,3}$")


class ErroEmpacote(Exception):
    """O empacotamento não pode seguir. A mensagem é curta e não traz caminho pessoal."""


def arquivos_da_extensao(pasta: Path) -> list[str]:
    """Os nomes do pacote, em ordem. Subpasta ou arquivo fora da lista recusam tudo."""
    nomes = []
    for item in sorted(pasta.iterdir(), key=lambda p: p.name):
        if item.is_dir():
            raise ErroEmpacote(f"a extensão não aceita subpastas ({item.name})")
        if not ARQUIVO_PERMITIDO.match(item.name):
            raise ErroEmpacote(f"arquivo fora da lista da extensão: {item.name}")
        nomes.append(item.name)
    if "manifest.json" not in nomes:
        raise ErroEmpacote("falta manifest.json na extensão")
    return nomes


def ler_manifesto(texto: bytes) -> dict:
    """O id do gecko e a versão do manifest.json."""
    try:
        manifesto = json.loads(texto.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as erro:
        raise ErroEmpacote("manifest.json não é JSON válido") from erro
    gecko = manifesto.get("browser_specific_settings", {}).get("gecko", {})
    id_ = gecko.get("id")
    versao = manifesto.get("version")
    if not isinstance(id_, str) or not id_:
        raise ErroEmpacote("manifest sem browser_specific_settings.gecko.id")
    if not isinstance(versao, str) or not VERSAO.match(versao):
        raise ErroEmpacote("manifest com versão que o Firefox não aceita")
    return {"id": id_, "versao": versao}


def zipar(pasta: Path, nomes: list[str], destino: Path) -> None:
    """O zip do pacote, com ordem, data e permissões fixas (o mesmo conteúdo dá os mesmos bytes)."""
    with zipfile.ZipFile(destino, "w", compression=zipfile.ZIP_DEFLATED) as xpi:
        for nome in nomes:
            info = zipfile.ZipInfo(nome, date_time=DATA_FIXA)
            info.compress_type = zipfile.ZIP_DEFLATED
            # Sistema "Unix" fixo: o zip sai igual no Windows e no Linux.
            info.create_system = 3
            info.external_attr = 0o644 << 16
            xpi.writestr(info, (pasta / nome).read_bytes())


def conferir_assinado(arquivo: Path, manifesto: dict) -> bytes:
    """O .xpi assinado tem de ser um zip com o mesmo id e a mesma versão do manifesto."""
    if not zipfile.is_zipfile(arquivo):
        raise ErroEmpacote("o arquivo assinado não é um .xpi (zip)")
    with zipfile.ZipFile(arquivo) as xpi:
        if xpi.testzip() is not None:
            raise ErroEmpacote("o .xpi assinado está corrompido")
        if "manifest.json" not in xpi.namelist():
            raise ErroEmpacote("o .xpi assinado não tem manifest.json")
        dados = ler_manifesto(xpi.read("manifest.json"))
    if dados != manifesto:
        raise ErroEmpacote("o .xpi assinado tem outro id ou outra versão")
    return arquivo.read_bytes()


def updates_json(id_: str, versao: str, sha256: str) -> str:
    """O updates.json no formato da Mozilla, com o link da tag e o hash do .xpi."""
    link = f"{URL_DAS_RELEASES}/firefox-v{versao}/lumen-firefox-{versao}.xpi"
    dados = {
        "addons": {
            id_: {
                "updates": [
                    {
                        "version": versao,
                        "update_link": link,
                        "update_hash": f"sha256:{sha256}",
                    }
                ]
            }
        }
    }
    return json.dumps(dados, indent=2, ensure_ascii=False) + "\n"


def empacotar(pasta: Path, saida: Path, assinado: Path | None = None) -> Path:
    """Grava o .xpi e o updates.json em `saida` e devolve o caminho do .xpi."""
    nomes = arquivos_da_extensao(pasta)
    manifesto = ler_manifesto((pasta / "manifest.json").read_bytes())
    versao = manifesto["versao"]
    saida.mkdir(parents=True, exist_ok=True)
    destino = saida / f"lumen-firefox-{versao}.xpi"
    if assinado is None:
        zipar(pasta, nomes, destino)
    else:
        destino.write_bytes(conferir_assinado(assinado, manifesto))
    sha256 = hashlib.sha256(destino.read_bytes()).hexdigest()
    (saida / "updates.json").write_text(
        updates_json(manifesto["id"], versao, sha256), encoding="utf-8", newline="\n"
    )
    return destino


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Empacota a extensão do Firefox do Lumen e gera o updates.json."
    )
    parser.add_argument("--saida", required=True, type=Path, help="pasta de destino")
    parser.add_argument(
        "--assinado",
        type=Path,
        default=None,
        help="o .xpi que a Mozilla assinou (em vez de empacotar sem assinatura)",
    )
    args = parser.parse_args(argv)
    try:
        destino = empacotar(EXTENSAO, args.saida, args.assinado)
    except (ErroEmpacote, OSError) as erro:
        print(f"empacotar-firefox: {erro}", file=sys.stderr)
        return 2
    situacao = "assinado" if args.assinado else "sem assinatura"
    print(f"empacotado: {destino.name} ({situacao})")
    print("updates.json gerado ao lado do .xpi")
    return 0


if __name__ == "__main__":
    sys.exit(main())
