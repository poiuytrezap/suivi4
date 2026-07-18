# -*- coding: utf-8 -*-
"""Adaptateur JSON <-> moteur d'analyse pour la PWA Suivi/PANEL."""

import json
import math
from datetime import date, timedelta

import energie as E
import perfs as P
import stats as S

JOURS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"]
MESURES = {
    "tour_taille": ("Tour de taille", "cm"),
    "tour_poitrine": ("Poitrine", "cm"),
    "tour_bras": ("Bras", "cm"),
    "tour_cuisse": ("Cuisse", "cm"),
    "bodyfat": ("Masse grasse estimée", "%"),
    "fc_repos": ("Fréquence cardiaque au repos", "bpm"),
}
RESUME = {
    "calories": "Calories",
    "proteines": "Protéines",
    "pas": "Pas",
    "sommeil_h": "Sommeil",
    "energie": "Énergie",
    "faim": "Faim",
}
COUVERTURE = {
    "poids": "Poids",
    "calories": "Calories",
    "proteines": "Protéines",
    "pas": "Pas",
    "sommeil_h": "Sommeil",
}


def _propre(o):
    """Remplace NaN et Infini par None avant sérialisation stricte."""
    if isinstance(o, float):
        return None if (math.isnan(o) or math.isinf(o)) else o
    if isinstance(o, dict):
        return {k: _propre(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_propre(v) for v in o]
    return o


def lundi(d):
    return d - timedelta(days=d.weekday())


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))


def _series(entries, cle):
    pts = sorted(
        (date.fromisoformat(k), float(v[cle]))
        for k, v in entries.items()
        if isinstance(v, dict) and _num(v.get(cle))
    )
    return [a for a, _ in pts], [b for _, b in pts]


def _jours(entries, nb=None):
    ds, vs = _series(entries, "poids")
    if not vs:
        return []
    lis = S.rolling_mean(vs, 7)
    par_date = {d: (v, l) for d, v, l in zip(ds, vs, lis)}
    toutes = sorted(date.fromisoformat(i) for i in entries)
    if nb and toutes:
        toutes = [d for d in toutes if d >= toutes[-1] - timedelta(days=nb - 1)]
    out, last = [], None
    for d in toutes:
        brut, lisse = par_date.get(d, (None, None))
        if lisse is not None:
            last = lisse
        if last is None:
            continue
        out.append({
            "date": d,
            "entry": entries[d.isoformat()],
            "poids_brut": brut,
            "poids_lisse": last,
        })
    return out


def _semaines_requises(sigma, ecart_kg_sem, n_actuel):
    if sigma <= 0 or ecart_kg_sem <= 0:
        return None
    for n in range(max(n_actuel, 8), 400):
        sxx = n * (n * n - 1) / 12.0
        ic = 1.96 * sigma / (sxx ** 0.5) * 7.0
        if ic < ecart_kg_sem:
            return max(0, (n - n_actuel + 6) // 7)
    return None


def _resume(entries, jours=7):
    if not entries:
        return {}
    fin = max(date.fromisoformat(k) for k in entries)
    debut = fin - timedelta(days=jours - 1)
    out = {}
    for cle, label in RESUME.items():
        vals = [
            float(v[cle])
            for k, v in entries.items()
            if debut <= date.fromisoformat(k) <= fin and _num(v.get(cle))
        ]
        out[cle] = {
            "label": label,
            "moyenne": S.mean(vals) if vals else None,
            "n": len(vals),
            "total": jours,
        }
    return out


def _couverture(entries, fenetre):
    if not entries:
        return {}
    fin = max(date.fromisoformat(k) for k in entries)
    debut = fin - timedelta(days=fenetre - 1)
    out = {}
    for cle, label in COUVERTURE.items():
        n = sum(
            1 for k, v in entries.items()
            if debut <= date.fromisoformat(k) <= fin and _num(v.get(cle))
        )
        out[cle] = {"label": label, "n": n, "total": fenetre, "pct": n / fenetre * 100.0}
    return out


def _tendance_mesure(entries, cle, label, unite, fenetre):
    ds, vs = _series(entries, cle)
    if not vs:
        return None
    coupe = ds[-1] - timedelta(days=fenetre - 1)
    pts = [(d, v) for d, v in zip(ds, vs) if d >= coupe]
    ds = [x[0] for x in pts]
    vs = [x[1] for x in pts]
    pente_sem = None
    if len(vs) >= 3 and ds[-1] != ds[0]:
        xs = [float((d - ds[0]).days) for d in ds]
        pente, _ = S.polyfit1(xs, vs)
        pente_sem = pente * 7.0
    return {
        "label": label,
        "unite": unite,
        "actuel": vs[-1],
        "depart": vs[0],
        "delta": vs[-1] - vs[0],
        "pente_sem": pente_sem,
        "n": len(vs),
        "dates": [d.isoformat() for d in ds],
        "valeurs": vs,
    }


def _verdict(pente_sem, bas, haut, cible):
    """Compare une bande mesurée à une consigne signée.

    Le calcul est fait dans le sens de l'objectif : +1 pour une prise,
    -1 pour une perte. Ainsi « plus rapide » garde le même sens logique dans
    les deux phases, ce que ne permet pas une simple comparaison numérique.
    """
    eps = 1e-12
    if abs(cible) <= eps:
        if bas <= 0.0 <= haut:
            return "nominal", "nominal", "La stabilité est compatible avec les données. Ne change rien."
        if bas > 0.0:
            return "alarme", "hausse", "Le poids monte alors que la consigne est le maintien."
        return "alarme", "baisse", "Le poids baisse alors que la consigne est le maintien."

    direction = 1.0 if cible > 0 else -1.0
    vitesse_cible = abs(cible)
    proj = sorted((bas * direction, haut * direction))
    vitesse_min, vitesse_max = proj[0], proj[1]
    if vitesse_cible < vitesse_min:
        return "alarme", "trop_rapide", "La variation mesurée est plus rapide que la consigne, même en tenant compte de l'incertitude."
    if vitesse_cible > vitesse_max:
        return "alarme", "trop_lent", "La variation mesurée est plus lente que la consigne, même en tenant compte de l'incertitude."
    return "nominal", "nominal", "La consigne se trouve dans la bande de tolérance. Les données ne justifient aucun changement."


def _projection(actuel, cible, pente, bas, haut, derniere_date):
    if not _num(cible) or cible <= 0 or abs(cible - actuel) < 1e-9:
        return None
    delta = cible - actuel
    direction = 1.0 if delta > 0 else -1.0
    distance = abs(delta)
    vitesse = pente * direction
    if vitesse <= 0:
        return {
            "cible": cible,
            "fiable": False,
            "message": "La tendance actuelle ne va pas vers la cible. Aucune date honnête ne peut être projetée.",
        }
    semaines = distance / vitesse
    if not (0 < semaines <= 260):
        return {
            "cible": cible,
            "fiable": False,
            "message": "La projection est trop éloignée ou instable pour être utile.",
        }
    vitesses = sorted((bas * direction, haut * direction))
    fiable = vitesses[0] > 0
    out = {
        "cible": cible,
        "fiable": fiable,
        "semaines": semaines,
        "date": (derniere_date + timedelta(days=round(semaines * 7))).isoformat(),
    }
    if fiable:
        out["semaines_min"] = distance / vitesses[1]
        out["semaines_max"] = distance / vitesses[0]
    else:
        out["message"] = "L'intervalle de confiance inclut une stagnation ou un mouvement inverse : la date projetée n'est pas fiable."
    return out


def _rates(cible_pct):
    if abs(cible_pct) < 1e-9:
        return [0.0]
    return [cible_pct * 0.67, cible_pct, cible_pct * 1.33]


def analyser(payload):
    d = json.loads(payload)
    entries = d.get("entries", {})
    seances = d.get("seances", [])
    st = dict(E.PROFIL_DEFAUT)
    st.update(d.get("settings", {}))
    fenetre = max(7, min(120, int(d.get("fenetre", st.get("fenetre", 28)))))
    cible_pct = float(d.get("cible_pct", st.get("cible_pct", 0.25)))
    phase = st.get("phase", "bulk")
    phase_label = {"bulk": "prise de masse", "cut": "perte de masse", "maintenance": "maintien"}.get(phase, "objectif")

    out = {
        "n_jours": len(entries),
        "n_seances": len(seances),
        "settings": st,
        "fenetre": fenetre,
        "phase": phase,
        "phase_label": phase_label,
        "resume": _resume(entries, 7),
    }

    couverture = _couverture(entries, fenetre)
    alertes = []
    if couverture:
        if couverture["poids"]["n"] < min(10, fenetre // 2):
            alertes.append("Peu de pesées sur la fenêtre : l'intervalle de tendance restera large.")
        if couverture["calories"]["pct"] < 50:
            alertes.append("Moins de la moitié des jours ont des calories renseignées : le TDEE ne sera pas estimé.")
    out["qualite"] = {"couverture": couverture, "alertes": alertes}

    mensurations = {}
    for cle, (label, unite) in MESURES.items():
        m = _tendance_mesure(entries, cle, label, unite, fenetre)
        if m:
            mensurations[cle] = m
    out["mensurations"] = mensurations

    ds, vs = _series(entries, "poids")
    if len(vs) < 4:
        out["erreur"] = "Moins de 4 pesées : la tendance de poids ne peut pas encore être estimée."
        return json.dumps(_propre(out), default=str, allow_nan=False)

    lis = S.rolling_mean(vs, 7)
    out["poids"] = {"dates": [x.isoformat() for x in ds], "brut": vs, "lisse": lis}

    coupe = ds[-1] - timedelta(days=fenetre - 1)
    idx = [i for i, x in enumerate(ds) if x >= coupe]
    if len(idx) < 4:
        idx = list(range(len(ds)))
    xs = [float((ds[i] - ds[0]).days) for i in idx]
    ys = [vs[i] for i in idx]
    pente, ordo = S.polyfit1(xs, ys)
    resid = [ys[i] - (pente * xs[i] + ordo) for i in range(len(xs))]
    n = len(xs)
    mx = S.mean(xs)
    sxx = sum((v - mx) ** 2 for v in xs)
    ss_res = sum(r * r for r in resid)
    my = S.mean(ys)
    sst = sum((v - my) ** 2 for v in ys)
    r2 = 1 - ss_res / sst if sst > 0 else float("nan")
    sigma = S.std(resid, ddof=1) if n > 2 else 0.0
    se = (ss_res / (n - 2) / sxx) ** 0.5 if sxx > 0 and n > 2 else 0.0

    actuel = lis[-1]
    pente_sem = pente * 7.0
    ic = 1.96 * se * 7.0
    bas, haut = pente_sem - ic, pente_sem + ic
    out["tendance"] = {
        "actuel": actuel,
        "pente_sem": pente_sem,
        "ic": ic,
        "bas": bas,
        "haut": haut,
        "pct_sem": pente_sem / actuel * 100.0,
        "r2": r2,
        "sigma": sigma,
        "n": n,
        "fit": {
            "x0": ds[idx[0]].isoformat(),
            "x1": ds[idx[-1]].isoformat(),
            "y0": pente * xs[0] + ordo,
            "y1": pente * xs[-1] + ordo,
        },
    }

    cible = actuel * cible_pct / 100.0
    etat, code, msg = _verdict(pente_sem, bas, haut, cible)
    ecart = abs(pente_sem - cible)
    sem_req = _semaines_requises(sigma, ecart, n) if etat == "nominal" and ecart > 1e-9 else None
    out["verdict"] = {
        "etat": etat,
        "code": code,
        "message": msg,
        "cible": cible,
        "cible_pct": cible_pct,
        "ecart": ecart,
        "semaines_requises": sem_req,
    }

    cible_poids = st.get("poids_cible")
    out["projection"] = _projection(actuel, cible_poids, pente_sem, bas, haut, ds[-1])

    seuil_outlier = max(2.5 * sigma, 0.5)
    out["outliers"] = [
        {"date": ds[idx[i]].isoformat(), "poids": ys[i], "residu": resid[i]}
        for i in range(n) if abs(resid[i]) > seuil_outlier
    ]

    if len(vs) >= 10:
        der = S.mean(vs[-4:]) - S.mean(vs[-11:-4])
        if abs(der) > 1.0:
            out["alerte_eau"] = {"delta": der, "kcal": abs(der) * E.KCAL_PAR_KG}

    bf = None
    if "bodyfat" in mensurations:
        bf = mensurations["bodyfat"]["actuel"]
        source_bf = "mesure"
    elif _num(st.get("bodyfat_pct")) and float(st.get("bodyfat_pct")) > 0:
        bf = float(st["bodyfat_pct"])
        source_bf = "profil"
    else:
        source_bf = None
    if bf is not None and 2.0 <= bf <= 60.0:
        masse_grasse = actuel * bf / 100.0
        masse_maigre = actuel - masse_grasse
        taille_m = float(st.get("taille_cm", 178.0)) / 100.0
        out["composition"] = {
            "bodyfat": bf,
            "source": source_bf,
            "masse_grasse": masse_grasse,
            "masse_maigre": masse_maigre,
            "ffmi": masse_maigre / (taille_m ** 2) if taille_m > 0 else None,
        }
        if "tour_taille" in mensurations and float(st.get("taille_cm", 0)) > 0:
            out["composition"]["ratio_taille_hauteur"] = mensurations["tour_taille"]["actuel"] / float(st["taille_cm"])

    jours = _jours(entries, fenetre)
    kcal = [j["entry"]["calories"] for j in jours if _num(j["entry"].get("calories"))]
    dp = [j["date"] for j in jours if j.get("poids_brut") is not None]
    pp = [j["poids_brut"] for j in jours if j.get("poids_brut") is not None]
    if len(pp) >= 8 and len(kcal) >= 8:
        ref = E.tdee_bilan(dp, pp, kcal)
        if ref:
            out["tdee"] = ref
            if ref["demi_ic"] > 350:
                out["qualite"]["alertes"].append("L'intervalle du TDEE dépasse ±350 kcal/j : utilise la valeur comme ordre de grandeur, pas comme consigne précise.")
            cal = E.calibrer(jours, st)
            if cal:
                ok, msg_k = E.plausibilite_k(cal["k"])
                out["calib"] = {
                    "k": cal["k"],
                    "modele": cal["modele_moyen"],
                    "plausible": ok,
                    "message": msg_k,
                    "diagnostic": E.diagnostic_k(cal["k"]),
                }
            out["cibles"] = [
                {
                    "pct": p,
                    "kg_sem": actuel * p / 100.0,
                    "kcal": E.kcal_cible(ref["tdee"], actuel, p),
                }
                for p in _rates(cible_pct)
            ]
        if jours:
            out["composantes"] = E.composantes(jours[-1]["entry"], jours[-1]["poids_lisse"], st)

    if seances:
        ex = P.par_exercice(seances)
        tendances = []
        records = []
        for cle, pts in ex.items():
            t, nr = P.tendance_propre(pts)
            if t:
                tendances.append({
                    "seance": cle[0], "exercice": cle[1],
                    "pct_sem": t["pct_sem"], "delta_pct": t["delta_pct"],
                    "actuel": t["actuel"], "depart": t["depart"],
                    "n": t["n"], "r2": t["r2"], "ruptures": nr,
                    "fiabilite": P.fiabilite_e1rm(pts[-1]["reps_max"]),
                })
            record = max(pts, key=lambda x: x["e1rm_max"])
            latest = pts[-1]
            records.append({
                "seance": cle[0], "exercice": cle[1],
                "record": record["e1rm_max"], "date": record["date"].isoformat(),
                "actuel": latest["e1rm_max"],
                "au_record": latest["e1rm_max"] >= record["e1rm_max"] - 1e-9,
                "fiabilite": P.fiabilite_e1rm(record["reps_max"]),
            })
        tendances.sort(key=lambda z: -z["pct_sem"])
        records.sort(key=lambda z: (not z["au_record"], z["exercice"]))
        out["tendances"] = tendances
        out["records"] = records
        out["ruptures"] = [
            {
                "seance": cle[0], "exercice": cle[1], "semaine": r["semaine"],
                "avant": r["avant"], "apres": r["apres"],
                "baisse": r["baisse_pct"], "notes": r["notes"],
            }
            for cle, pts in ex.items() for r in P.detecter_ruptures(pts)
        ]
        ind, _ = P.indice_force(seances)
        out["indice_force"] = {str(k): v for k, v in ind.items()}

        volume = P.volume_series_par_muscle(seances)
        vol_out = {}
        for muscle, sems in volume.items():
            ks = sorted(sems)
            if not ks:
                continue
            dernier = sems[ks[-1]]
            precedent = sems[ks[-2]] if len(ks) > 1 else None
            vol_out[muscle] = {
                "semaine": ks[-1], "dernier": dernier,
                "precedent": precedent,
                "delta": dernier - precedent if precedent is not None else None,
            }
        out["volume_muscle"] = vol_out

        poids_sem = {}
        for s in seances:
            dd = date.fromisoformat(s["date"])
            m = lundi(dd)
            wv = [
                float(entries[(m + timedelta(days=i)).isoformat()]["poids"])
                for i in range(7)
                if (m + timedelta(days=i)).isoformat() in entries
                and _num(entries[(m + timedelta(days=i)).isoformat()].get("poids"))
            ]
            if wv:
                poids_sem[s["semaine"]] = S.mean(wv)
        cor = P.correlation_force_masse(seances, poids_sem)
        cor["diagnostic"] = P.diagnostic_correlation(cor)
        cor.pop("ecartes", None)
        out["correlation"] = cor
        out["poids_semaine"] = {str(k): v for k, v in poids_sem.items()}

    return json.dumps(_propre(out), default=str, allow_nan=False)
