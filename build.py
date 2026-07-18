#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Génère engine.js à partir des modules Python canoniques.

Le script accepte deux arborescences :
- dépôt PWA autonome : stats.py, energie.py, perfs.py, bridge.py à la racine ;
- dépôt historique : les mêmes fichiers dans engine/.

Usage : python build.py
"""

import hashlib
import json
import os
import sys
from datetime import datetime, timezone

ICI = os.path.dirname(os.path.abspath(__file__))
MODULES = ["stats", "energie", "perfs", "bridge"]
SORTIE = os.path.join(ICI, "engine.js")


def sha(txt):
    return hashlib.sha256(txt.encode("utf-8")).hexdigest()


def source_dir():
    candidats = [os.path.join(ICI, "engine"), ICI]
    for dossier in candidats:
        if all(os.path.isfile(os.path.join(dossier, m + ".py")) for m in MODULES):
            return dossier
    manquants = ", ".join(m + ".py" for m in MODULES)
    raise FileNotFoundError(f"Modules introuvables : {manquants}")


def main():
    try:
        dossier = source_dir()
    except FileNotFoundError as exc:
        print(f"ERREUR : {exc}")
        return 1

    sources, empreintes = {}, {}
    for module in MODULES:
        chemin = os.path.join(dossier, module + ".py")
        with open(chemin, encoding="utf-8") as fh:
            src = fh.read()
        sources[module] = src
        empreintes[module] = sha(src)

    meta = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source_dir": os.path.relpath(dossier, ICI),
        "python": sys.version.split()[0],
    }
    lignes = [
        "/* engine.js — GÉNÉRÉ PAR build.py, NE PAS ÉDITER À LA MAIN. */",
        "window.ENGINE = {",
        "  modules: " + json.dumps(MODULES, ensure_ascii=False) + ",",
        "  sha: " + json.dumps(empreintes, indent=4) + ",",
        "  meta: " + json.dumps(meta, ensure_ascii=False, indent=4) + ",",
        "  src: {",
    ]
    for module in MODULES:
        lignes.append(f"    {module}: {json.dumps(sources[module], ensure_ascii=False)},")
    lignes += ["  }", "};", ""]

    with open(SORTIE, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lignes))

    print(f"engine.js généré : {os.path.getsize(SORTIE)/1024:.1f} Ko")
    for module in MODULES:
        print(f"  {module:8s} sha {empreintes[module][:12]}…")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
