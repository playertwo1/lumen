#!/usr/bin/env python3
"""Prova o empacotamento da extensão do Firefox (NW-A.9), sem abrir o Firefox nem falar com a Mozilla.

    python3 scripts/test-empacotar-firefox.py

Confere: o .xpi tem só os arquivos da extensão, em ordem; dois empacotamentos do mesmo conteúdo dão os mesmos
bytes, mesmo com a data dos arquivos mudada; o updates.json tem o id e a versão do manifesto, o link da tag e o
SHA-256 do .xpi; o update_url do manifesto aponta para a release fixa; pasta com arquivo estranho, subpasta ou
.xpi assinado de outra versão é recusada.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import shutil
import tempfile
import unittest
import zipfile
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
EXTENSAO = RAIZ / "windows" / "firefox-extension"

_spec = importlib.util.spec_from_file_location(
    "empacotar_firefox", RAIZ / "scripts" / "empacotar-firefox.py"
)
empacote = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(empacote)


def manifesto_da(pasta: Path) -> dict:
    return json.loads((pasta / "manifest.json").read_text(encoding="utf-8"))


class Empacotamento(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="lumen-xpi-"))

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def copia_da_extensao(self) -> Path:
        destino = self.tmp / "extensao"
        shutil.copytree(EXTENSAO, destino)
        return destino

    def test_so_os_arquivos_da_extensao_em_ordem(self) -> None:
        xpi = empacote.empacotar(EXTENSAO, self.tmp / "saida")
        with zipfile.ZipFile(xpi) as z:
            self.assertIsNone(z.testzip())
            nomes = z.namelist()
        # A pasta real só tem arquivos: o pacote tem exatamente esses, em ordem de nome.
        esperados = sorted(p.name for p in EXTENSAO.iterdir())
        self.assertTrue(all(p.is_file() for p in EXTENSAO.iterdir()))
        self.assertEqual(nomes, esperados)
        self.assertIn("manifest.json", nomes)
        self.assertIn("icone-128.png", nomes)
        self.assertTrue(any(n.endswith(".js") for n in nomes))
        self.assertTrue(any(n.endswith(".html") for n in nomes))

    def test_reprodutivel_mesmo_conteudo_mesmos_bytes(self) -> None:
        primeiro = empacote.empacotar(EXTENSAO, self.tmp / "a")
        copia = self.copia_da_extensao()
        for p in copia.iterdir():
            os.utime(p, (1_000_000_000, 1_000_000_000))  # data de arquivo diferente
        segundo = empacote.empacotar(copia, self.tmp / "b")
        self.assertEqual(primeiro.name, segundo.name)
        self.assertEqual(primeiro.read_bytes(), segundo.read_bytes())

    def test_updates_json_com_id_versao_link_e_hash(self) -> None:
        saida = self.tmp / "saida"
        xpi = empacote.empacotar(EXTENSAO, saida)
        manifesto = manifesto_da(EXTENSAO)
        id_ = manifesto["browser_specific_settings"]["gecko"]["id"]
        versao = manifesto["version"]
        self.assertEqual(xpi.name, f"lumen-firefox-{versao}.xpi")
        updates = json.loads((saida / "updates.json").read_text(encoding="utf-8"))
        self.assertEqual(list(updates), ["addons"])
        self.assertEqual(list(updates["addons"]), [id_])
        [entrada] = updates["addons"][id_]["updates"]
        self.assertEqual(entrada["version"], versao)
        self.assertEqual(
            entrada["update_link"],
            "https://github.com/playertwo1/lumen/releases/download/"
            f"firefox-v{versao}/lumen-firefox-{versao}.xpi",
        )
        self.assertEqual(
            entrada["update_hash"],
            "sha256:" + hashlib.sha256(xpi.read_bytes()).hexdigest(),
        )

    def test_update_url_do_manifesto_aponta_para_a_release_fixa(self) -> None:
        gecko = manifesto_da(EXTENSAO)["browser_specific_settings"]["gecko"]
        self.assertEqual(
            gecko["update_url"],
            "https://github.com/playertwo1/lumen/releases/download/"
            "firefox-latest/updates.json",
        )

    def test_recusa_arquivo_fora_da_lista(self) -> None:
        copia = self.copia_da_extensao()
        (copia / "notas.txt").write_text("x", encoding="utf-8")
        with self.assertRaises(empacote.ErroEmpacote):
            empacote.empacotar(copia, self.tmp / "saida")

    def test_recusa_subpasta(self) -> None:
        copia = self.copia_da_extensao()
        (copia / "extra").mkdir()
        with self.assertRaises(empacote.ErroEmpacote):
            empacote.empacotar(copia, self.tmp / "saida")

    def test_aceita_xpi_assinado_e_usa_o_hash_dele(self) -> None:
        # Um .xpi "assinado" de teste: o mesmo manifesto mais um arquivo de assinatura, como a Mozilla gera.
        assinado = self.tmp / "assinado.xpi"
        with zipfile.ZipFile(assinado, "w") as z:
            for p in sorted(EXTENSAO.iterdir()):
                z.write(p, p.name)
            z.writestr("META-INF/mozilla.rsa", b"assinatura sintetica")
        saida = self.tmp / "saida"
        xpi = empacote.empacotar(EXTENSAO, saida, assinado=assinado)
        self.assertEqual(xpi.read_bytes(), assinado.read_bytes())
        updates = json.loads((saida / "updates.json").read_text(encoding="utf-8"))
        [entrada] = next(iter(updates["addons"].values()))["updates"]
        self.assertEqual(
            entrada["update_hash"],
            "sha256:" + hashlib.sha256(assinado.read_bytes()).hexdigest(),
        )

    def test_recusa_xpi_assinado_de_outra_versao(self) -> None:
        assinado = self.tmp / "outra.xpi"
        manifesto = manifesto_da(EXTENSAO)
        manifesto["version"] = "9.9.9"
        with zipfile.ZipFile(assinado, "w") as z:
            z.writestr("manifest.json", json.dumps(manifesto))
        with self.assertRaises(empacote.ErroEmpacote):
            empacote.empacotar(EXTENSAO, self.tmp / "saida", assinado=assinado)


if __name__ == "__main__":
    unittest.main()
