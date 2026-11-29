#!/usr/bin/env python3
"""
Gera automaticamente prints (.png) e GIFs (.gif) reais de cada aplicativo do ForjaTeX Suite
usando Vite dev server + Playwright Chromium + ffmpeg (2 passadas palettegen/paletteuse).
"""

import argparse
import base64
import functools
import http.server
import json
import mimetypes
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

mimetypes.add_type("application/javascript", ".mjs")

ROOT = Path(__file__).resolve().parent.parent
MEDIA_DIR = ROOT / "docs" / "media"

SAMPLE_TEX = r"""\documentclass[12pt,a4paper]{article}
\usepackage[utf8]{inputenc}
\usepackage[brazil]{babel}
\usepackage{amsmath,amssymb}
\usepackage{graphicx}

\title{Análise Numérica em Equações Diferenciais}
\author{Jean Pimenta}
\date{\today}

\begin{document}
\maketitle

\section{Introdução}
Considere a equação de onda amortecida:
\begin{equation}
  u_{tt} + \gamma u_t - c^2 \Delta u = f(x,t), \quad x \in \Omega.
\end{equation}

\section{Resultados}
Veja a Figura~\ref{fig:convergencia} e a referência~\cite{evans2010}.

\bibliographystyle{abntex2-alf}
\bibliography{referencias}
\end{document}
"""

SAMPLE_BIB = r"""@book{evans2010,
  author    = {Lawrence C. Evans},
  title     = {Partial Differential Equations},
  edition   = {2},
  publisher = {American Mathematical Society},
  year      = {2010},
  isbn      = {978-0-8218-4974-3}
}

@article{tao2006,
  author  = {Terence Tao},
  title   = {Nonlinear Dispersive Equations: Local and Global Analysis},
  journal = {CBMS Regional Conference Series in Mathematics},
  year    = {2006},
  volume  = {106}
}
"""


def find_ffmpeg() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    fallback = Path(r"C:\00ffmpeg\bin\ffmpeg.exe")
    if fallback.exists():
        return str(fallback)
    raise SystemExit("ffmpeg não encontrado.")


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_dist_server(app_dir: Path, port: int):
    dist_dir = app_dir / "dist"
    handler = functools.partial(QuietHandler, directory=str(dist_dir))
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", port), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


def stop_dist_server(httpd):
    if httpd:
        httpd.shutdown()
        httpd.server_close()


def webm_to_gif(ffmpeg: str, video_path: Path, out_gif: Path, fps: int = 10, width: int = 960):
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    vf_pal = f"fps={fps},scale={width}:-1:flags=lanczos,palettegen=stats_mode=diff"
    vf_gif = f"fps={fps},scale={width}:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
    with tempfile.TemporaryDirectory() as tmp:
        pal = Path(tmp) / "pal.png"
        subprocess.run(
            [ffmpeg, "-y", "-i", str(video_path), "-vf", vf_pal, str(pal)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=True,
        )
        subprocess.run(
            [ffmpeg, "-y", "-i", str(video_path), "-i", str(pal), "-lavfi", vf_gif, str(out_gif)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=True,
        )
    mb = out_gif.stat().st_size / (1024 * 1024)
    print(f"  -> GIF salvo: {out_gif.name} ({mb:.2f} MB)")


def build_tauri_mock_js(pdf_b64: str, pdf_bytes_list: list[int]) -> str:
    manifest_path = ROOT / "suite-manifest.json"
    manifest_text = manifest_path.read_text(encoding="utf-8") if manifest_path.exists() else "{}"
    return f"""
(() => {{
  const PDF_B64 = {json.dumps(pdf_b64)};
  const PDF_BYTES = {json.dumps(pdf_bytes_list)};
  const SAMPLE_TEX = {json.dumps(SAMPLE_TEX)};
  const SAMPLE_BIB = {json.dumps(SAMPLE_BIB)};
  const MANIFEST_JSON = {json.dumps(manifest_text)};

  const MOCK_TREE = [
    {{
      name: "capitulos",
      path: "C:/ProjetoArtigo/capitulos",
      relative_path: "capitulos",
      is_dir: true,
      extension: "",
      is_aux: false,
      children: [
        {{ name: "intro.tex", path: "C:/ProjetoArtigo/capitulos/intro.tex", relative_path: "capitulos/intro.tex", is_dir: false, extension: "tex", is_aux: false }}
      ]
    }},
    {{ name: "main.tex", path: "C:/ProjetoArtigo/main.tex", relative_path: "main.tex", is_dir: false, extension: "tex", is_aux: false }},
    {{ name: "referencias.bib", path: "C:/ProjetoArtigo/referencias.bib", relative_path: "referencias.bib", is_dir: false, extension: "bib", is_aux: false }}
  ];

  const listeners = new Map();
  let nextCbId = 1;

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {{
    unregisterListener() {{}}
  }};

  window.__TAURI_INTERNALS__ = {{
    metadata: {{
      currentWindow: {{ label: "main" }},
      currentWebview: {{ label: "main", windowLabel: "main" }}
    }},
    transformCallback(cb, once) {{
      const id = nextCbId++;
      window["_" + id] = (res) => {{
        if (once) delete window["_" + id];
        cb && cb(res);
      }};
      return id;
    }},
    invoke(cmd, args) {{
      switch (cmd) {{
        case "detect_compilers":
          return Promise.resolve([{{ id: "pdflatex", name: "MiKTeX pdfLaTeX", distribution: "miktex", path: "pdflatex", available: true }}]);
        case "plugin:app|version":
          return Promise.resolve("1.2.9");
        case "check_installed_apps":
          return Promise.resolve([
            {{ id: "forjatex", installed: true, version: "1.4.2", exe_path: "C:/ForjaTeX/forjatex.exe" }},
            {{ id: "forjatikz", installed: true, version: "1.5.1", exe_path: "C:/ForjaTeX/forjatikz.exe" }},
            {{ id: "forjabeam", installed: true, version: "1.0.1", exe_path: "C:/ForjaTeX/forjabeam.exe" }},
            {{ id: "forjaslide", installed: true, version: "1.0.3", exe_path: "C:/ForjaTeX/forjaslide.exe" }},
            {{ id: "forjabib", installed: true, version: "1.0.5", exe_path: "C:/ForjaTeX/forjabib.exe" }}
          ]);
        case "get_installer_cache_info":
          return Promise.resolve({{ path: "C:/Users/Jean/Downloads/ForjaTeX", count: 2, total_bytes: 48200000 }});
        case "fetch_manifest_json":
          return Promise.resolve(MANIFEST_JSON);
        case "scan_project":
          return Promise.resolve(MOCK_TREE);
        case "scan_project_symbols":
          return Promise.resolve({{
            bib_keys: ["evans2010", "tao2006"],
            labels: ["fig:convergencia"],
            outline: [
              {{ kind: "section", title: "Introdução", file: "main.tex", line: 13 }},
              {{ kind: "section", title: "Resultados", file: "main.tex", line: 19 }}
            ]
          }});
        case "read_project_file": {{
          const p = (args && args.path) || "";
          if (p.endsWith(".bib")) return Promise.resolve({{ content: SAMPLE_BIB, is_binary: false, mime_type: "text/plain" }});
          return Promise.resolve({{ content: SAMPLE_TEX, is_binary: false, mime_type: "text/plain" }});
        }}
        case "write_project_file":
        case "create_project_entry":
        case "sync_slide_state":
        case "save_sidecar_notes":
        case "save_session_analytics":
          return Promise.resolve(null);
        case "compile_latex":
          return Promise.resolve({{
            success: true,
            pdf_base64: PDF_B64,
            synctex_available: true,
            diagnostics: [],
            log: "Output written on main.pdf (2 pages).",
            duration_ms: 420
          }});
        case "read_pdf_bytes":
          return Promise.resolve(PDF_BYTES);
        case "list_monitors":
          return Promise.resolve([
            {{ index: 0, name: "Monitor Principal (1920×1080)", width: 1920, height: 1080, x: 0, y: 0 }},
            {{ index: 1, name: "Projetor HDMI (1920×1080)", width: 1920, height: 1080, x: 1920, y: 0 }}
          ]);
        case "get_initial_pdf_arg":
          return Promise.resolve("C:/Apresentacoes/aula_beamer.pdf");
        case "load_sidecar_notes":
          return Promise.resolve("# Speaker notes\\n\\n## Slide 1\\n- Abrir apresentando o **problema central**\\n- Destacar motivação experimental\\n\\n## Slide 2\\n- Explicar o teorema principal com calma\\n- Mostrar gráfico de convergência");
        case "load_pdfpc_notes":
        case "load_session_analytics":
          return Promise.resolve(null);
        case "git_status":
          return Promise.resolve({{ is_repo: true, branch: "main", ahead: 0, behind: 0, changes: [], commits: [] }});
        case "plugin:event|listen":
          return Promise.resolve(1);
        default:
          return Promise.resolve(null);
      }}
    }}
  }};
}})();
"""


def run_app_capture(name: str, app_dir: Path, port: int, actions_fn, mock_js: str, ffmpeg: str):
    print(f"\n=== Capturando {name} ({app_dir.name}) na porta {port} ===")
    httpd = start_dist_server(app_dir, port)
    try:
        with tempfile.TemporaryDirectory() as vdir:
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True)
                context = browser.new_context(
                    viewport={"width": 1280, "height": 800},
                    record_video_dir=vdir,
                    record_video_size={"width": 1280, "height": 800},
                )
                context.add_init_script(mock_js)
                page = context.new_page()
                page.on("pageerror", lambda err: print("  [PAGEERROR]", err))
                page.goto(f"http://127.0.0.1:{port}", wait_until="domcontentloaded")
                page.wait_for_timeout(2800)

                actions_fn(page)

                page.wait_for_timeout(600)
                video_path = Path(page.video.path())
                context.close()
                browser.close()

            webm_to_gif(ffmpeg, video_path, MEDIA_DIR / f"{name}-demo.gif")
    finally:
        stop_dist_server(httpd)


def safe_click(page, selector: str, wait_ms: int = 900):
    try:
        loc = page.locator(selector).first
        if loc.count() > 0 and loc.is_visible() and loc.is_enabled():
            loc.click(timeout=3000)
            page.wait_for_timeout(wait_ms)
            return True
    except Exception:
        pass
    return False


def act_suite(page):
    page.screenshot(path=str(MEDIA_DIR / "suite-screen.png"))
    print("  -> Print salvo: suite-screen.png")
    page.wait_for_timeout(900)
    safe_click(page, "button:has-text('Sincronizar'), button:has-text('Sync')", 1000)
    page.mouse.wheel(0, 320)
    page.wait_for_timeout(900)
    page.mouse.wheel(0, -320)
    page.wait_for_timeout(700)


def act_ide(page):
    page.evaluate("""() => {
      const payload = {
        activeWorkspaceId: "ws-demo",
        workspaces: [{
          id: "ws-demo",
          name: "Artigo_EDP",
          projectDir: "C:/ProjetoArtigo",
          mainFile: "main.tex"
        }]
      };
      localStorage.setItem("forjatex_workspaces_v2", JSON.stringify(payload));
    }""")
    page.reload(wait_until="domcontentloaded")
    page.wait_for_timeout(2200)
    safe_click(page, ".tf-tree-name:has-text('main.tex')", 1200)
    safe_click(page, "button:has-text('Compilar')", 1500)
    page.screenshot(path=str(MEDIA_DIR / "ide-screen.png"))
    print("  -> Print salvo: ide-screen.png")
    if safe_click(page, ".tf-editor-add-btn", 900):
        page.keyboard.type("capitulo2")
        page.wait_for_timeout(450)
        safe_click(page, ".tf-ext-pill:has-text('.bib')", 450)
        safe_click(page, ".tf-ext-pill:has-text('.tex')", 450)
        safe_click(page, "button:has-text('Cancelar')", 500)


def act_tikz(page):
    page.wait_for_timeout(1200)
    page.screenshot(path=str(MEDIA_DIR / "tikz-screen.png"))
    print("  -> Print salvo: tikz-screen.png")
    for label in ["PGFPlots", "Modelos", "TikZ"]:
        safe_click(page, f"button:has-text('{label}')", 1000)


def act_beam(page):
    page.wait_for_timeout(1200)
    page.screenshot(path=str(MEDIA_DIR / "beam-screen.png"))
    print("  -> Print salvo: beam-screen.png")
    for label in ["Metropolis", "Madrid", "Blocos", "Temas", "2 Colunas"]:
        safe_click(page, f"button:has-text('{label}')", 900)


def act_slide(page):
    page.wait_for_timeout(1800)
    page.screenshot(path=str(MEDIA_DIR / "slide-screen.png"))
    print("  -> Print salvo: slide-screen.png")
    page.keyboard.press("f")
    page.wait_for_timeout(900)
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(900)
    page.keyboard.press("f")
    page.wait_for_timeout(800)
    page.keyboard.press("k")
    page.wait_for_timeout(1400)
    page.keyboard.press("Escape")
    page.wait_for_timeout(600)


def act_bib(page):
    page.wait_for_timeout(1200)
    page.screenshot(path=str(MEDIA_DIR / "bib-screen.png"))
    print("  -> Print salvo: bib-screen.png")
    for label in ["Style Studio", "Estilos", "CSL", "Prévia", "Auditoria"]:
        safe_click(page, f"button:has-text('{label}')", 1000)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--app", choices=["suite", "ide", "tikz", "beam", "slide", "bib", "all", "rest"], default="all")
    args = parser.parse_args()

    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    ffmpeg = find_ffmpeg()

    sample_pdf = ROOT / "docs" / "manuals" / "manual-forjaslide-pt-BR.pdf"
    if not sample_pdf.exists():
        sample_pdf = ROOT / "docs" / "manuals" / "manual-forjatex-ide-pt-BR.pdf"
    raw_pdf = sample_pdf.read_bytes() if sample_pdf.exists() else b"%PDF-1.4\n%%EOF"
    pdf_b64 = base64.b64encode(raw_pdf).decode("ascii")
    pdf_bytes_list = list(raw_pdf)
    mock_js = build_tauri_mock_js(pdf_b64, pdf_bytes_list)

    targets = [
        ("suite", ROOT / "forjatex-suite", 1430, act_suite),
        ("ide", ROOT, 1431, act_ide),
        ("tikz", ROOT / "forjatikz", 1432, act_tikz),
        ("beam", ROOT / "forjabeam", 1433, act_beam),
        ("slide", ROOT / "forjaslide", 1434, act_slide),
        ("bib", ROOT / "forjabib", 1435, act_bib),
    ]

    for name, app_dir, port, fn in targets:
        if args.app in ("all", name) or (args.app == "rest" and name != "suite"):
            run_app_capture(name, app_dir, port, fn, mock_js, ffmpeg)


if __name__ == "__main__":
    main()
