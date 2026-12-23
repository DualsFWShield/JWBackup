#!/usr/bin/env node
/*
 * Copie les fichiers de l'application web (racine du dépôt, servie telle quelle par
 * GitHub Pages) vers www/ pour le contenu web de l'app Capacitor.
 */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const out = path.join(root, "www");

const FILES = [
  "index.html",
  "styles.css",
  "app.js",
  "merger.js",
  "backup-tools.js",
  "backup-ui.js",
  "wol-scraper.js",
  "manifest.json",
  "icon.svg",
  "icon-monochrome.svg",
];
const DIRS = ["vendor"];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

for (const f of FILES) {
  const src = path.join(root, f);
  if (!fs.existsSync(src)) throw new Error(`Fichier manquant : ${f}`);
  fs.copyFileSync(src, path.join(out, f));
}
for (const d of DIRS) {
  const src = path.join(root, d);
  if (fs.existsSync(src)) fs.cpSync(src, path.join(out, d), { recursive: true });
}
const dataDir = path.join(root, "data");
if (fs.existsSync(dataDir)) {
  fs.cpSync(dataDir, path.join(out, "data"), { recursive: true });
}

console.log(`[prepare-web] www/ prêt (${FILES.length} fichiers + ${DIRS.join(", ")}${fs.existsSync(dataDir) ? " + data" : ""})`);
