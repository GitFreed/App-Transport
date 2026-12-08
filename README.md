# 🚆 Rate pas ton train !

[![Repo](https://img.shields.io/badge/github-Repo-yellow?style=flat-square&logo=Github&logoColor=white)](https://github.com/GitFreed/app-transport)
![PWA](https://img.shields.io/badge/PWA-Installable-5A0FC8?style=flat-square&logo=pwa&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-Vanilla-F7DF1E?style=flat-square&logo=javascript&logoColor=black)
![Vercel](https://img.shields.io/badge/D%C3%A9ploy%C3%A9%20sur-Vercel-000000?style=flat-square&logo=vercel&logoColor=white)
![API](https://img.shields.io/badge/API-PRIM%20%C3%8Ele--de--France%20Mobilit%C3%A9s-005085?style=flat-square&logo=databricks&logoColor=white)
![Privacy](https://img.shields.io/badge/Trackers-0-2ea44f?style=flat-square&logo=shield&logoColor=white)
![CSP](https://img.shields.io/badge/CSP-Stricte-C51A4A?style=flat-square&logo=letsencrypt&logoColor=white)
![Theme](https://img.shields.io/badge/Th%C3%A8me-Catppuccin%20Macchiato-c6a0f6?style=flat-square&logo=catppuccin&logoColor=white)
[![License](https://img.shields.io/badge/Licence-MIT-a6da95?style=flat-square&logo=opensourceinitiative&logoColor=white)](LICENSE)

Page web légère (PWA) qui affiche **en temps réel** les prochains passages de ses trajets du quotidien et l'**info trafic** des lignes concernées. Elle couvre tout le réseau Île-de-France : RER, Transilien, métro, tram et bus.

---

## 🚀 Objectif

- Voir d'un coup d'œil les prochains départs : attente, heure, retard, suppression, voie
- Savoir immédiatement s'il y a une perturbation sur ses lignes
- Rester **léger et respectueux** : aucun tracker, aucun script tiers, aucune dépendance npm

---

## 📂 Structure du dépôt

```
api/departures.js      📡 Fonction serverless : appelle PRIM, filtre, renvoie un JSON compact (cache 30 s)
public/                💻 Page statique (HTML / CSS / JS vanilla) + manifest PWA
dev.mjs                🧪 Serveur local de test (npm run dev)
vercel.json            🛡️ En-têtes de sécurité (CSP stricte, nosniff, no-referrer)
```

```
Téléphone ──HTTPS──▶ Vercel (page + /api/departures) ──apikey──▶ API PRIM (IDFM)
                         └─ cache CDN 30 s
```

---

## 🛡️ Sécurité by design

| Mesure | Rôle |
|---|---|
| Clé PRIM en variable d'environnement | Jamais exposée au navigateur |
| Trajets en variable d'environnement | Aucune gare personnelle dans le dépôt |
| Requêtes PRIM fixes côté serveur | Pas d'open proxy, pas de SSRF |
| Cache CDN 30 s | Protège le quota PRIM contre les appels en boucle |
| CSP `default-src 'self'` | Aucun script, aucune police ni aucun appel externe possible |
| `textContent` uniquement | Pas d'injection HTML depuis les données API |

---

## ⚙️ Installation

### 1. Clé PRIM
Créer un compte sur [PRIM](https://prim.iledefrance-mobilites.fr), puis générer un jeton dans **Mon jeton d'authentification**.
S'abonner aux API **Prochains Passages (requête unitaire)** et **Calculateur Île-de-France Mobilités – Messages Info Trafic (v2)**.

### 2. Identifiants
- **Gares** : ouvrir le jeu de données **Zones d'arrêts** (PRIM ou data.iledefrance-mobilites.fr), puis noter le `zdaid` de la gare voulue. Pour les trains, prendre la zone de type ferré.
  Il s'utilise sous la forme `STIF:StopArea:SP:<zdaid>:`.
- **Lignes** : ouvrir le jeu de données **Référentiel des lignes**, puis noter l'identifiant `C0xxxx` de la ligne.

Vérification :
```bash
curl -s -H "apikey: $KEY" \
  "https://prim.iledefrance-mobilites.fr/marketplace/stop-monitoring?MonitoringRef=STIF:StopArea:SP:<zdaid>:" \
  | jq '.Siri.ServiceDelivery.StopMonitoringDelivery[0].MonitoredStopVisit[].MonitoredVehicleJourney | {l: .LineRef.value, d: .DestinationName[0].value}'
```

### 3. Configuration des trajets (`TRIPS_CONFIG`)
```json
{
  "lines": { "RER A": "C01742" },
  "trips": [
    { "label": "Domicile → Travail", "stop": "STIF:StopArea:SP:12345:", "to": ["STIF:StopArea:SP:67890:"], "lines": ["RER A"], "exclude": ["Ma gare"] },
    { "label": "Travail → Domicile", "stop": "STIF:StopArea:SP:67890:", "to": ["STIF:StopArea:SP:12345:"], "lines": ["RER A"], "include": ["Ma gare"] }
  ]
}
```
| Champ | Rôle |
|---|---|
| `lines` | Lignes suivies (nom affiché → identifiant IDFM). Leur info trafic est affichée |
| `stop` | Zone d'arrêt de départ |
| `to` | Zone(s) d'arrêt d'arrivée (optionnel). Affiche l'heure d'arrivée et masque les trains qui ne s'y arrêtent pas |
| `include` | Garde les trains dont la destination contient l'un de ces mots (optionnel) |
| `exclude` | Écarte les trains dont la destination contient l'un de ces mots (optionnel) |

`exclude` sert par exemple à écarter les trains qui arrivent au terminus. `include` sert à ne garder que la bonne branche.

### 4. Déploiement
Sur Vercel : **Import project** → Framework « Other » → **Environment Variables** :

| Variable | Valeur |
|---|---|
| `PRIM_API_KEY` | Jeton PRIM |
| `TRIPS_CONFIG` | JSON de l'étape 3, sur une ligne |

### 🧪 Test en local (Node 20+, aucune dépendance)
Créer un fichier `.env.local` à la racine (il est ignoré par Git) :
```
PRIM_API_KEY=<jeton>
TRIPS_CONFIG={"lines":{...},"trips":[...]}
```
Puis lancer `npm run dev` et ouvrir http://localhost:3000.

### 5. Sur le téléphone
Ouvrir l'URL dans Chrome, puis menu ⋮ → **Ajouter à l'écran d'accueil**. La page s'ouvre alors comme une appli, et se rafraîchit toutes les 30 s quand elle est affichée.

---

## 🛠️ Stack

- **Front** : HTML / CSS / JavaScript vanilla, PWA
- **Back** : fonction serverless Node.js (Vercel)
- **Données** : API PRIM Île-de-France Mobilités (SIRI Lite pour les passages, Navitia v2 pour l'info trafic)

---

## 📜 Licence

Code sous licence [MIT](LICENSE). Les données restent soumises aux conditions d'utilisation de PRIM et à la Licence Mobilités d'Île-de-France Mobilités.

---

*Données : Île-de-France Mobilités, via PRIM. Projet personnel, non affilié à IDFM.* 🚉
