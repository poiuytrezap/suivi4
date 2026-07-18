import json
from datetime import date, timedelta
import bridge


def make_payload(slope_per_day=0.02, target_pct=0.25, phase="bulk"):
    start=date(2026,1,1)
    entries={}
    for i in range(35):
        d=(start+timedelta(days=i)).isoformat()
        entries[d]={
            "poids":75+slope_per_day*i+(0.08 if i%2 else -0.05),
            "calories":2800,"proteines":170,"glucides":350,"lipides":70,
            "pas":12000,"sommeil_h":8,"energie":4,"faim":3,
            "seance":"Push A" if i%2 else "Repos","seance_min":75,
        }
    entries[(start+timedelta(days=34)).isoformat()].update({"tour_taille":79,"bodyfat":11})
    seances=[]
    for w in range(1,5):
        seances.append({"date":(start+timedelta(days=7*w)).isoformat(),"semaine":w,"seance":"Push A","exercices":[{"nom":"Développé incliné","muscle":"Pectoraux","sets":[{"charge":60+w,"reps":10},{"charge":60+w,"reps":9}],"notes":[]}],"exclu":False})
    return {"entries":entries,"seances":seances,"settings":{"phase":phase,"cible_pct":target_pct,"taille_cm":178,"age":27,"sexe":"H","poids_cible":78},"fenetre":28,"cible_pct":target_pct}


for slope,target,phase in [(0.02,.25,"bulk"),(-0.06,-.5,"cut"),(0.0,0,"maintenance")]:
    out=json.loads(bridge.analyser(json.dumps(make_payload(slope,target,phase))))
    assert out["tendance"]["n"] >= 20
    assert "verdict" in out and "tdee" in out
    assert out["phase"] == phase
    assert out["records"]
    print(phase, out["verdict"]["code"], round(out["tendance"]["pente_sem"],3), round(out["tdee"]["tdee"]))

# Vérification directionnelle : en cut, -0.8 kg/sem face à -0.5 = trop rapide.
etat, code, _ = bridge._verdict(-0.8,-0.9,-0.7,-0.5)
assert etat == "alarme" and code == "trop_rapide"
# En cut, -0.2 kg/sem face à -0.5 = trop lent.
etat, code, _ = bridge._verdict(-0.2,-0.3,-0.1,-0.5)
assert etat == "alarme" and code == "trop_lent"
print("OK")
