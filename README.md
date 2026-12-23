# DFWJWBackup — JW Backup (Merger & Backup Manipulation)

Application 100 % navigateur pour fusionner des sauvegardes `.jwlibrary` sans doublons et préparer les réunions (surlignages, notes, champs texte) dans JW Library. Intégrée à l'écosystème **DFWS** (DFWApps Store).

| Aspect | Valeur |
| --- | --- |
| App ID DFWS | `dfwjwbackup` |
| Package Android | `be.dualsfwshield.dfwjwbackup` |
| Deep link | `dfws-dfwjwbackup://open` |
| Site web | https://dualsfwshield.github.io/JWBackup/ |
| Releases APK | https://github.com/DualsFWShield/JWBackup/releases |

## 1. Site statique (GitHub Pages)

Le dossier racine est directement déployable. Le workflow **GitHub Pages** construit `www/` (`scripts/prepare-web.js`) et le publie (quotidiennement + à chaque push).

- **Scraper WOL** : `wol-scraper.js` est le portage JavaScript de `server.py`.
  - Sur GitHub Pages, le navigateur ne peut pas appeler `wol.jw.org` directement (CORS) : le scraper lit d'abord les **données pré-générées** `data/wol/<lang>/<YYYY-MM>.json`.
  - Le workflow **WOL Data** génère ces fichiers (cron le 25 de chaque mois pour le mois suivant, ou lancement manuel avec un mois précis).
  - Un relais CORS peut être configuré via `localStorage.setItem("jwWolProxy", "https://mon-relais/?url={url}")` ou `?wolProxy=...`.
- **Mise en page** : dans les réglages du dépôt GitHub → Pages → Source : **GitHub Actions**.

## 2. Application Android (Capacitor)

L'app empaquette les mêmes fichiers web et active `CapacitorHttp` : les requêtes vers `wol.jw.org` passent par le réseau natif Android, **sans blocage CORS**. Le scraping en direct fonctionne donc sur téléphone pour n'importe quel mois ou URL d'article. Les fichiers exportés (sauvegarde fusionnée, JSON, CSV…) sont enregistrés via `DFWSLauncher.saveFile` (dossier Téléchargements/DFWJWBackup ou partage natif).

### Publication automatique dans GitHub Releases

Le workflow **Build DFWJWBackup Android APK (Capacitor)** (`.github/workflows/android.yml`) se déclenche à **chaque push** sur `main`/`master` (et manuellement) et :

1. construit l'APK release signé (`assembleRelease`, zipalign + apksigner) + `release-meta.json` ;
2. publie une release GitHub `v1.0.<numéro de run>` (marquée *latest*) contenant `DFWJWBackup-v1.0.<run>.apk` et `release-meta.json` — c'est ce que lit le DFWApps Store ;
3. publie aussi l'APK en artifact du workflow.

**Signature stable (recommandé)** : ajoutez les secrets du dépôt `ANDROID_KEYSTORE_BASE64` (keystore PKCS12 encodé en base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Sans eux, le workflow signe avec un keystore éphémère (`ephemeralSignature: true` dans `release-meta.json`) : l'APK s'installe, mais chaque release a une signature différente, donc les mises à jour par-dessus une version précédente échouent. Configurez les secrets une fois pour des mises à jour propres.

### En local

```bash
npm install
npm run cap:sync       # www/ + android/ + greffon DFWS (DFWSLauncherPlugin, deep link, version)
npm run cap:apk        # APK debug (nécessite JDK 21 + Android SDK)
```
Ou ouvrir le dossier `android/` dans Android Studio. Le dossier `android/` est généré (ignoré par git) ; le workflow le recrée via `npx cap add android` puis `node scripts/apply-dfws-android.js`.

## 3. Intégration DFWApps Store

- `icon.svg` / `icon-monochrome.svg` (recette DFWS 1024×1024 « Tactile 2.5D ») ; copies dans `DFWS-Core/icons/dfwjwbackup.svg` et `DFWS-Core/icons/monochrome/dfwjwbackup.svg`.
- Entrée `dfwjwbackup` dans `DFWS-Core/apps-registry.json`, `apps-registry-DFWFixe.json` et le fallback `FALLBACK_APPS_REGISTRY` de `dfws-shell.js` / `dfws-shell-DFWFixe.js`.
- Catégorie `utility`, accent `#2DD4BF`, `hasAndroidRelease: true`, repo `DualsFWShield/JWBackup`.

## 4. Local avec Python (optionnel)

`server.py` reste disponible pour un usage local :
```bash
python server.py   # http://127.0.0.1:8765/ (sert l'app + relais /api/wol/proxy)
```

## Données WOL pré-générées

```bash
python scripts/build_wol_data.py --month 2026-12 --lang fr
```
Écrit `data/wol/fr/2026-12.json` (articles, paragraphes, champs `tt*`, images avec texte `alt`).
