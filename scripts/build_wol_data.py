#!/usr/bin/env python3
"""
Pré-génère les données WOL d'un ou plusieurs mois pour le site statique (GitHub Pages)
et l'app Capacitor : data/wol/<lang>/<YYYY-MM>.json

Usage :
  python scripts/build_wol_data.py --month 2026-12 --lang fr
  python scripts/build_wol_data.py --month 2026-12,2027-01 --lang fr --out data/wol
"""

import argparse
import json
import os
import sys

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import server  # noqa: E402  (scraper Python d'origine, réutilisé côté CI)


def write_month(month: str, lang: str, out_root: str) -> bool:
    data = server.scrape_month(month, server.MEPS_TO_LANG.get(int(lang), lang) if lang.isdigit() else lang)
    out_dir = os.path.join(out_root, data["lang"])
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, f"{month}.json")
    with open(out_path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
    n_articles = len(data.get("articles", []))
    n_errors = len(data.get("errors", []))
    n_images = sum(len(a.get("images", [])) for a in data.get("articles", []))
    print(f"[wol-data] {month} ({data['lang']}): {n_articles} article(s), {n_images} image(s), {n_errors} erreur(s) -> {out_path}")
    for err in data.get("errors", []):
        print(f"  erreur: {err.get('week')} {err.get('url')} : {err.get('error')}")
    return n_articles > 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Pré-génère les données WOL pour le site statique.")
    parser.add_argument("--month", required=True, help="Mois(s) YYYY-MM, séparés par des virgules")
    parser.add_argument("--lang", default="fr", help="Code langue (fr, en, es, de, it, pt) ou code MEPS")
    parser.add_argument("--out", default=os.path.join(ROOT_DIR, "data", "wol"), help="Dossier de sortie")
    args = parser.parse_args()

    ok_all = True
    for month in [m.strip() for m in args.month.split(",") if m.strip()]:
        if not ok_all:
            break
        ok = write_month(month, args.lang, args.out)
        ok_all = ok_all and ok
    return 0 if ok_all else 1


if __name__ == "__main__":
    raise SystemExit(main())
