"""Gera as imagens e os vídeos da referência. Uso: python gerar.py [telas|animacoes] [nome ...]"""
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

AQUI = Path(__file__).resolve().parent
URL = (AQUI / "index.html").as_uri()
ANIM = {"anim-ilha": (4600, 720, 300), "anim-ditado": (4600, 760, 420), "anim-lembretes": (3000, 1440, 900),
        "anim-personas": (4200, 1440, 900), "anim-agentes": (3400, 1440, 900)}
FPS = 25


def pagina(nav, nome, w, h):
    p = nav.new_page(viewport={"width": w, "height": h})
    erros = []
    p.on("pageerror", lambda e: erros.append(str(e)))
    p.on("requestfailed", lambda r: erros.append("faltou " + r.url.rsplit("/", 1)[-1]))
    p.goto(f"{URL}#{nome}")
    p.wait_for_load_state("networkidle")
    return p, erros


def telas(nav, nomes):
    (AQUI / "imagens").mkdir(exist_ok=True)
    p, _ = pagina(nav, "hoje", 1440, 900)
    todas = [t for t in p.evaluate("TELAS") if not t.startswith("anim-")]
    p.close()
    for n, nome in enumerate(todas, 1):
        if nomes and nome not in nomes:
            continue
        p, erros = pagina(nav, nome, 1440, 900)
        # Sobra de conteúdo: texto cortado sem reticências ou caixa que passa do limite da tela.
        sobra = p.evaluate("""() => [...document.querySelectorAll('.pad,.insp,.list,.col,.box,.ln,.btn,.isle .in,.ev,section')]
          .filter(e => e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2)
          .map(e => (e.className || e.tagName) + ' ' + e.scrollWidth + 'x' + e.scrollHeight + ' em ' + e.clientWidth + 'x' + e.clientHeight + ': ' + e.textContent.trim().slice(0, 40))""")
        p.screenshot(path=AQUI / "imagens" / f"{n:02d}-{nome}.png")
        print(nome, "ok" if not erros and not sobra else (erros, sobra[:4]))
        p.close()


def animacoes(nav, nomes):
    (AQUI / "animacoes").mkdir(exist_ok=True)
    for nome, (dur, w, h) in ANIM.items():
        if nomes and nome not in nomes:
            continue
        p, erros = pagina(nav, nome, w, h)
        with tempfile.TemporaryDirectory() as d:
            for q in range(dur * FPS // 1000):
                p.evaluate("t => document.getAnimations().forEach(a => { a.pause(); a.currentTime = t })", q * 1000 / FPS)
                p.screenshot(path=f"{d}/{q:04d}.jpg", type="jpeg", quality=92)
            saida = AQUI / "animacoes" / f"{nome[5:]}.mp4"
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", f"{d}/%04d.jpg",
                            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", str(saida)], check=True)
        print(nome, erros or "ok", saida.stat().st_size // 1024, "KB")
        p.close()


if __name__ == "__main__":
    oque, nomes = (sys.argv[1] if len(sys.argv) > 1 else ""), sys.argv[2:]
    with sync_playwright() as pw:
        nav = pw.chromium.launch(channel="msedge")
        if oque in ("", "telas"):
            telas(nav, nomes)
        if oque in ("", "animacoes"):
            animacoes(nav, nomes)
        nav.close()
