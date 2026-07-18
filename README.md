# Suivi/PANEL 2.0 — PWA de progression sportive

Application statique, locale et installable pour suivre :

- poids, calories, macros, pas, sommeil, énergie et faim ;
- mensurations, masse grasse estimée et fréquence cardiaque au repos ;
- séances détaillées, séries, e1RM, records, tendances et volume par muscle ;
- vitesse de prise/perte avec intervalle de confiance ;
- TDEE par bilan énergétique et modèle explicatif calibré.

Aucun compte et aucun serveur applicatif : les données restent dans le stockage du navigateur. Le moteur d’analyse Python est exécuté dans Safari/Chrome par Pyodide.

## Nouveautés de la version 2

- prise de masse, perte de masse et maintien avec consigne signée ;
- réglages du profil, des objectifs et de la fenêtre d’analyse ;
- résumé instantané des sept derniers jours et taux de complétion quotidien ;
- suivi des mensurations, composition estimée, projections et détection de pesées atypiques ;
- éditeur de séances compatible avec le format historique ;
- records e1RM, volume par muscle et journal des dernières séances ;
- export JSON, partage natif, CSV journées, CSV séances ;
- import en fusion ou remplacement, validation du fichier et cinq restaurations locales ;
- demande de stockage persistant et affichage de l’espace utilisé ;
- service worker versionné avec notification de mise à jour ;
- interface mobile et bureau, sans dépendance aux polices Google.

## Déploiement sur GitHub Pages

1. Copie **tout le contenu** de ce dossier à la racine du dépôt, y compris `.nojekyll`.
2. Dans GitHub : **Settings → Pages**.
3. Sélectionne **Deploy from a branch**, branche `main`, dossier `/ (root)`.
4. Ouvre l’URL publiée, par exemple `https://<compte>.github.io/<depot>/`.
5. Sur iPhone : Safari → Partager → **Sur l’écran d’accueil**.

Les données de l’ancienne version utilisent toujours la clé `suivi_coach_v1` et sont migrées automatiquement. Fais néanmoins un export JSON avant de remplacer les fichiers du dépôt.

## Premier lancement hors ligne

L’interface et le moteur Python embarqué sont mis en cache par le service worker. Pyodide lui-même est chargé depuis jsDelivr au premier passage dans **Analyse** ou **Perfs**, puis conservé dans le cache. Une connexion est donc nécessaire une fois après une installation neuve ou un vidage complet du cache.

## Saisie d’une séance

Dans **Saisie → Séance +** ou **Perfs → Ajouter une séance** :

- une ligne d’exercice contient le nom, le muscle et les séries ;
- format des séries : `80x8, 80x8, 75x10` ;
- une note technique permet au moteur d’interpréter une rupture de charge ;
- le bouton « Charger la dernière similaire » recopie la structure de la séance précédente.

Le schéma produit reste compatible avec le moteur existant :

```json
{
  "date": "2026-07-18",
  "semaine": 12,
  "seance": "Push A",
  "exercices": [
    {
      "nom": "Développé incliné",
      "muscle": "Pectoraux",
      "sets": [{"charge": 60, "reps": 10}],
      "notes": []
    }
  ]
}
```

## Sauvegardes

Le stockage navigateur n’est pas une sauvegarde définitive. Utilise régulièrement :

- **Exporter** pour un JSON complet réimportable ;
- **Partager JSON** sur iOS/Android lorsque l’API de partage de fichiers est disponible ;
- les exports CSV pour l’analyse externe.

L’application garde au maximum cinq restaurations locales. Elles protègent contre une mauvaise importation ou un effacement accidentel, mais pas contre la suppression du stockage du navigateur.

## Architecture

```text
index.html                interface et styles
app.js                    saisie, séances, stockage, rendu et PWA
bridge.py                 adaptation JSON et analyses agrégées
energie.py                modèle énergétique
perfs.py                  performances et ruptures de référence
stats.py                  statistiques en bibliothèque standard
build.py                  génération de engine.js
engine.js                 modules Python embarqués
sw.js                     cache hors ligne et mises à jour
manifest.webmanifest      métadonnées d’installation
```

Après une modification de `bridge.py`, `energie.py`, `perfs.py` ou `stats.py` :

```bash
python build.py
```

`build.py` recherche les modules à la racine, ou dans `engine/` pour rester compatible avec l’ancienne arborescence.

## Vérifications incluses

```bash
python -m py_compile *.py
python test_engine.py
node --check app.js
```

`test_engine.py` vérifie notamment la logique directionnelle : en perte de masse, une pente plus négative que la cible est bien classée « trop rapide », et non « trop lente ».

## Limites d’interprétation

- Le TDEE est une estimation issue de la pente de poids et des apports déclarés ; son intervalle de confiance est affiché.
- Le pourcentage de masse grasse saisi reste une estimation. Les masses maigre/grasse et le FFMI qui en découlent héritent de cette incertitude.
- L’e1RM devient surtout indicatif aux répétitions élevées.
- Une projection de poids n’est affichée comme fiable que si toute la bande de tendance va vers la cible.
- Une corrélation force/poids ne prouve pas un gain de muscle.
