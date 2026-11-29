#!/usr/bin/env python3
"""
ForjaTeX Suite — Captura de prints e geração de GIFs otimizados para o README.md.

Comandos:
  python scripts/capture_media.py list
  python scripts/capture_media.py shot <app> [--title "Texto da Janela"]
  python scripts/capture_media.py record <app> [--secs 8] [--fps 12] [--width 1080] [--title "Texto"]
  python scripts/capture_media.py convert <video.mp4> <app> [--fps 12] [--width 1080] [--speed 1.0]

Apps sugeridos:
  suite, ide, tikz, beam, slide, bib
"""

import argparse
import ctypes
import ctypes.wintypes
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from PIL import ImageGrab

ROOT = Path(__file__).resolve().parent.parent
MEDIA_DIR = ROOT / "docs" / "media"

APP_HINTS = {
    "suite": "ForjaTeX App Suite",
    "ide": "ForjaTeX",
    "tikz": "ForjaTikZ",
    "beam": "ForjaBeam",
    "slide": "ForjaSlide",
    "bib": "ForjaBib",
}


def find_ffmpeg() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    fallback = Path(r"C:\00ffmpeg\bin\ffmpeg.exe")
    if fallback.exists():
        return str(fallback)
    raise SystemExit("ffmpeg não encontrado no PATH nem em C:\\00ffmpeg\\bin\\ffmpeg.exe")


def list_windows() -> list[tuple[int, str, tuple[int, int, int, int]]]:
    user32 = ctypes.windll.user32
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        pass

    results: list[tuple[int, str, tuple[int, int, int, int]]] = []
    EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.wintypes.HWND, ctypes.wintypes.LPARAM)

    def cb(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length == 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if not title:
            return True
        rect = ctypes.wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        w = rect.right - rect.left
        h = rect.bottom - rect.top
        if w > 200 and h > 150:
            results.append((hwnd, title, (rect.left, rect.top, rect.right, rect.bottom)))
        return True

    user32.EnumWindows(EnumWindowsProc(cb), 0)
    return results


def resolve_window(app: str, custom_title: str | None):
    needle = (custom_title or APP_HINTS.get(app, app)).lower()
    wins = list_windows()
    # Prefer exact-ish match excluding terminals/editors if possible
    matches = [w for w in wins if needle in w[1].lower()]
    if not matches:
        print("Nenhuma janela encontrada contendo:", repr(needle))
        print("Janelas visíveis:")
        for _, t, r in wins:
            print(f"  - {t} ({r[2]-r[0]}x{r[3]-r[1]})")
        raise SystemExit(1)
    return matches[0]


def cmd_list(_args):
    wins = list_windows()
    print("Janelas visíveis (largura x altura):")
    for _, title, (l, t, r, b) in wins:
        print(f"  - {title}  [{r-l}x{b-t}]")


def cmd_shot(args):
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    hwnd, title, bbox = resolve_window(args.app, args.title)
    try:
        ctypes.windll.user32.SetForegroundWindow(hwnd)
        time.sleep(0.35)
    except Exception:
        pass
    img = ImageGrab.grab(bbox=bbox, all_screens=True)
    out = MEDIA_DIR / f"{args.app}-screen.png"
    img.save(out, format="PNG", optimize=True)
    size_kb = out.stat().st_size / 1024
    print(f"Print salvo: {out} ({img.width}x{img.height}, {size_kb:.0f} KB) [janela: {title}]")


def video_to_gif(ffmpeg: str, video_path: Path, out_gif: Path, fps: int, width: int, speed: float):
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    speed_filter = f"setpts={1.0 / speed:.4f}*PTS," if abs(speed - 1.0) > 0.01 else ""
    vf_palette = f"{speed_filter}fps={fps},scale={width}:-1:flags=lanczos,palettegen=stats_mode=diff"
    vf_gif = f"{speed_filter}fps={fps},scale={width}:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"

    with tempfile.TemporaryDirectory() as tmp:
        palette = Path(tmp) / "palette.png"
        subprocess.run(
            [ffmpeg, "-y", "-i", str(video_path), "-vf", vf_palette, str(palette)],
            check=True,
        )
        subprocess.run(
            [ffmpeg, "-y", "-i", str(video_path), "-i", str(palette), "-lavfi", vf_gif, str(out_gif)],
            check=True,
        )

    size_mb = out_gif.stat().st_size / (1024 * 1024)
    print(f"GIF gerado: {out_gif} ({size_mb:.2f} MB)")


def cmd_record(args):
    ffmpeg = find_ffmpeg()
    hwnd, title, (l, t, r, b) = resolve_window(args.app, args.title)
    w = (r - l) & ~1
    h = (b - t) & ~1

    try:
        ctypes.windll.user32.SetForegroundWindow(hwnd)
    except Exception:
        pass

    print(f"Janela alvo: {title} ({w}x{h} em {l},{t})")
    for i in (3, 2, 1):
        print(f"Gravando em {i}...")
        time.sleep(1)
    print(f"GRAVANDO por {args.secs}s! Interaja com o app agora...")

    with tempfile.TemporaryDirectory() as tmp:
        raw_mp4 = Path(tmp) / "capture.mp4"
        subprocess.run(
            [
                ffmpeg,
                "-y",
                "-f",
                "gdigrab",
                "-framerate",
                str(max(args.fps, 15)),
                "-offset_x",
                str(l),
                "-offset_y",
                str(t),
                "-video_size",
                f"{w}x{h}",
                "-t",
                str(args.secs),
                "-i",
                "desktop",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                str(raw_mp4),
            ],
            check=True,
        )
        out_gif = MEDIA_DIR / f"{args.app}-demo.gif"
        video_to_gif(ffmpeg, raw_mp4, out_gif, args.fps, args.width, args.speed)


def cmd_convert(args):
    ffmpeg = find_ffmpeg()
    src = Path(args.video)
    if not src.exists():
        raise SystemExit(f"Arquivo não encontrado: {src}")
    out_gif = MEDIA_DIR / f"{args.app}-demo.gif"
    video_to_gif(ffmpeg, src, out_gif, args.fps, args.width, args.speed)


def main():
    parser = argparse.ArgumentParser(description="Captura prints e GIFs para o README do ForjaTeX")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_list = sub.add_parser("list", help="Lista janelas abertas")
    p_list.set_defaults(func=cmd_list)

    p_shot = sub.add_parser("shot", help="Captura print PNG da janela do app")
    p_shot.add_argument("app", help="Nome curto: suite, ide, tikz, beam, slide, bib")
    p_shot.add_argument("--title", help="Trecho do título da janela (opcional)")
    p_shot.set_defaults(func=cmd_shot)

    p_rec = sub.add_parser("record", help="Grava a janela do app e gera GIF otimizado")
    p_rec.add_argument("app", help="Nome curto: suite, ide, tikz, beam, slide, bib")
    p_rec.add_argument("--secs", type=int, default=8, help="Duração em segundos (padrão: 8)")
    p_rec.add_argument("--fps", type=int, default=12, help="FPS do GIF (padrão: 12)")
    p_rec.add_argument("--width", type=int, default=1080, help="Largura em px (padrão: 1080)")
    p_rec.add_argument("--speed", type=float, default=1.0, help="Velocidade (ex: 1.25)")
    p_rec.add_argument("--title", help="Trecho do título da janela (opcional)")
    p_rec.set_defaults(func=cmd_record)

    p_conv = sub.add_parser("convert", help="Converte um vídeo MP4/MKV para GIF otimizado")
    p_conv.add_argument("video", help="Caminho do vídeo")
    p_conv.add_argument("app", help="Nome curto: suite, ide, tikz, beam, slide, bib")
    p_conv.add_argument("--fps", type=int, default=12)
    p_conv.add_argument("--width", type=int, default=1080)
    p_conv.add_argument("--speed", type=float, default=1.0)
    p_conv.set_defaults(func=cmd_convert)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
