/*
 * wol-scraper.js
 * Transcription navigateur (JavaScript) du scraper Python server.py.
 * Fonctionne :
 *  - dans une app Capacitor (requêtes HTTP natives via CapacitorHttp -> aucune limite CORS) ;
 *  - sur un site statique (GitHub Pages) en lisant les données pré-générées data/wol/<lang>/<YYYY-MM>.json
 *    (workflow .github/workflows/wol-data.yml) ou via un relais CORS configurable ;
 *  - en local avec server.py (relais /api/wol/proxy?url=...).
 * Aucune dépendance externe : expose window.WolScraper.
 */
(function (global) {
  "use strict";

  const LANG_CONFIG = {
    fr: { path: "fr", r: "r30", lp: "lp-f", meps: 3 },
    en: { path: "en", r: "r1", lp: "lp-e", meps: 0 },
    es: { path: "es", r: "r4", lp: "lp-s", meps: 1 },
    de: { path: "de", r: "r10", lp: "lp-x", meps: 2 },
    it: { path: "it", r: "r6", lp: "lp-i", meps: 4 },
    pt: { path: "pt", r: "r5", lp: "lp-t", meps: 5 },
  };
  const MEPS_TO_LANG = { 3: "fr", 0: "en", 1: "es", 2: "de", 4: "it", 5: "pt" };

  const STUDY_HEADING_RE =
    /(étude biblique|bible study|estudio b[íi]blico|bibelstudium|studio biblico|estudo b[íi]blico)/i;

  const CATEGORY_MAP = {
    mwb: "Réunion Vie et ministère",
    w: "Tour de Garde",
    lff: "Étude biblique",
    wcg: "Étude biblique",
  };

  const HTML_CACHE = new Map();

  // ============================================================
  // Helpers texte / HTML (mêmes règles que strip_tags() côté Python)
  // ============================================================
  function normalizeText(text) {
    return String(text || "")
      .replace(/[\u00a0\u202f]/g, " ")
      .replace(/\u200b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function decodeEntities(text) {
    const ta = global.document.createElement("textarea");
    ta.innerHTML = String(text || "");
    return ta.value;
  }

  function stripTags(fragment) {
    let txt = String(fragment || "");
    txt = txt.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ");
    // Les numéros de paragraphes (sup 3, sup 4...) ne font PAS partie des tokens JW Library
    txt = txt.replace(
      /<span[^>]*class="[^"]*\bparNum\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi,
      " "
    );
    // Les balises de mise en forme inline ne créent pas d'espace (évite « qu’ eux », « d’ exprimer »)
    txt = txt.replace(/<\/?(?:em|i|strong|b|u|wbr)\b[^>]*>/gi, "");
    txt = txt.replace(/<[^>]+>/g, " ");
    txt = decodeEntities(txt);
    return normalizeText(txt);
  }

  function countWords(text) {
    if (!text) return 0;
    const m = String(text).match(/\S+/g);
    return m ? m.length : 0;
  }

  function parseHtml(html) {
    return new global.DOMParser().parseFromString(String(html || ""), "text/html");
  }

  function articleRoot(doc) {
    return doc.querySelector("article#article") || doc.documentElement || doc;
  }

  function attr(el, name) {
    return el && el.getAttribute ? el.getAttribute(name) : null;
  }

  function epubSymbolFromHref(href) {
    const m = /\/wol\/publication\/[^/]+\/[^/]+\/([a-zA-Z0-9-]+)/i.exec(String(href || ""));
    return m ? m[1] : null;
  }

  // ============================================================
  // Parsing d'un article (port de parse_article / extract_study_refs)
  // ============================================================
  function detectPubSymbol(doc) {
    const anchors = doc.querySelectorAll('a[href*="/wol/publication/"]');
    for (const a of anchors) {
      const sym = epubSymbolFromHref(attr(a, "href"));
      if (sym) return sym;
    }
    return null;
  }

  function inferKeySymbol(url, title, docId, html) {
    const sym = html ? detectPubSymbol(parseHtml(html)) : null;
    if (sym) return sym.toLowerCase();
    const sDoc = String(docId || "");
    const tLow = String(title || "").toLowerCase();
    if (sDoc.startsWith("2020") && sDoc.length === 9) return "mwb";
    if (
      sDoc.length === 9 &&
      (tLow.includes("vie et ministère") || /\d+\s*[-–]\s*\d+\s+[a-zéûîôà]/.test(tLow))
    ) {
      return "mwb";
    }
    if (sDoc.length === 7) return "w";
    if (sDoc.startsWith("1102021")) return "lff";
    return "w";
  }

  function extractStudyRefsFromDoc(doc) {
    const root = articleRoot(doc);
    const blocks = Array.from(
      root.querySelectorAll("h1[data-pid], h2[data-pid], h3[data-pid], h4[data-pid], h5[data-pid], h6[data-pid], p[data-pid]")
    );
    const result = { pub: null, links: [] };
    for (let idx = 0; idx < blocks.length; idx++) {
      const el = blocks[idx];
      const tag = el.tagName.toLowerCase();
      if (!tag.startsWith("h")) continue;
      const txt = stripTags(el.innerHTML);
      if (!STUDY_HEADING_RE.test(txt)) continue;
      const collectedEls = [];
      for (let j = idx + 1; j < blocks.length; j++) {
        if (blocks[j].tagName.toLowerCase().startsWith("h")) break;
        collectedEls.push(blocks[j]);
      }
      for (const cel of collectedEls) {
        const anchors = cel.querySelectorAll("a[href]");
        for (const a of anchors) {
          const href = attr(a, "href") || "";
          if (!href.includes("/pc/")) continue;
          if (!result.links.includes(href)) result.links.push(href);
        }
      }
      const chunkHtml = collectedEls.map((c) => c.innerHTML).join(" ");
      const plain = stripTags(chunkHtml);
      const plainNoMin = plain.replace(/\(\s*\d+\s*min\s*\)/gi, " ");
      const pm = /\b([a-z][a-z0-9]{1,5})\b/i.exec(plainNoMin);
      if (pm) result.pub = pm[1].toLowerCase();
      break;
    }
    return result;
  }

  function extractStudyRefs(html) {
    return extractStudyRefsFromDoc(parseHtml(html));
  }

  function parseArticle(url, html, options) {
    const opts = options || {};
    const langCode = normalizeLang(opts.langCode || opts.lang || "fr");
    const cfg = LANG_CONFIG[langCode] || LANG_CONFIG.fr;
    const weekLabel = opts.weekLabel || opts.week || "";
    const keySymbolHint = opts.keySymbolHint || opts.pub || null;
    const categoryOverride = opts.categoryOverride || null;

    const doc = parseHtml(html);

    // docId / issue / title
    let docId = null;
    const docInput = doc.querySelector('input[id="docId"]');
    const docVal = attr(docInput, "value");
    if (docVal && /^\d+$/.test(docVal)) docId = parseInt(docVal, 10);
    if (docId == null) {
      const mUrlDoc = /\/d\/[^/]+\/[^/]+\/(\d+)/.exec(url || "");
      if (mUrlDoc) docId = parseInt(mUrlDoc[1], 10);
    }

    const issueInput = doc.querySelector('input[id="issue"]');
    const issueRaw = attr(issueInput, "value") || "";
    let issueTagNumber = 0;
    if (/^\d+$/.test(issueRaw)) {
      issueTagNumber = issueRaw.length === 6 ? parseInt(issueRaw, 10) * 100 : parseInt(issueRaw, 10);
    }

    let title = "";
    const h1 = doc.querySelector("h1");
    if (h1) title = stripTags(h1.innerHTML);
    if (!title) {
      const mTitle = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ""));
      if (mTitle) title = stripTags(mTitle[1]).split("—")[0].trim();
    }

    const keySymbol = (
      keySymbolHint || inferKeySymbol(url, title, docId || 0, html)
    ).toLowerCase();
    const category = categoryOverride || CATEGORY_MAP[keySymbol] || "Publication";

    const root = articleRoot(doc);

    const paragraphs = [];
    const textFields = [];
    const paraEls = []; // { pid, el } pour ancrer les images sans légende
    const seenPids = new Set();
    const seenTts = new Set();
    let lastQuestionOrPara = "";
    let lastPid = null;

    const tokenNodes = Array.from(
      root.querySelectorAll(
        'p[data-pid], h1[data-pid], h2[data-pid], h3[data-pid], div.boxTtl[data-pid], div.gen-field[data-pid]'
      )
    );

    for (const el of tokenNodes) {
      const tag = el.tagName.toLowerCase();
      const cls = attr(el, "class") || "";
      const pidRaw = attr(el, "data-pid");
      if (pidRaw == null || !/^\d+$/.test(pidRaw)) continue;
      const pid = parseInt(pidRaw, 10);

      if (tag === "div" && /\bgen-field\b/i.test(cls)) {
        const ta = el.querySelector("textarea");
        if (!ta) continue;
        const ttId = attr(ta, "id") || "";
        if (!/^tt\d+$/.test(ttId)) continue;
        if (seenTts.has(ttId)) continue;
        seenTts.add(ttId);
        const labelEl = el.querySelector("label");
        const label = labelEl ? stripTags(labelEl.innerHTML) : "Ta réponse";
        textFields.push({
          textTag: ttId,
          pid,
          label: label || "Ta réponse",
          questionText: lastQuestionOrPara,
          questionPid: lastPid,
        });
        continue;
      }

      const inner = el.innerHTML;
      const txt = stripTags(inner);
      if (!txt) continue;

      const isHeading =
        tag === "h1" || tag === "h2" || tag === "h3" || /\bboxTtl\b/i.test(cls);
      const hasQuestionClass = /\b(?:qu|sw)\b/i.test(cls);
      const wordCount = countWords(txt);
      const startsNumbered = /^\d+(?:\s*[-–]\s*\d+)?\.\s/.test(txt);
      const endsQuestion = /\?\s*(?:[A-Z]|\([^)]+\)\.?)*$/.test(txt);
      const isQuestion =
        hasQuestionClass ||
        (startsNumbered && (endsQuestion || wordCount <= 40)) ||
        (!isHeading &&
          wordCount <= 30 &&
          endsQuestion &&
          !/[.!]\s+[A-ZÀ-Ÿ]/.test(txt.slice(0, -1)));

      if (!seenPids.has(pid)) {
        seenPids.add(pid);
        paragraphs.push({
          pid,
          text: txt,
          wordCount,
          isHeading,
          isQuestion,
        });
        paraEls.push({ pid, el });
      }
      lastQuestionOrPara = txt;
      lastPid = pid;
    }

    // Marque explicitement comme questions tous les paragraphes associés à un champ texte
    const linkedQuestionPids = new Set(
      textFields.map((f) => f.questionPid).filter((pid) => pid != null)
    );
    for (const p of paragraphs) {
      if (linkedQuestionPids.has(p.pid)) p.isQuestion = true;
    }

    // Champs texte orphelins (textarea tt* hors div.gen-field)
    const strayTextareas = Array.from(root.querySelectorAll('textarea[id^="tt"]'));
    for (const ta of strayTextareas) {
      const ttId = attr(ta, "id") || "";
      if (!/^tt\d+$/.test(ttId) || seenTts.has(ttId)) continue;
      seenTts.add(ttId);
      textFields.push({
        textTag: ttId,
        pid: null,
        label: "Champ texte",
        questionText: "",
        questionPid: null,
      });
    }

    // Images : <figure><img alt="..."> avec texte alternatif non vide (les icônes /
    // décorations alt="" ou suppressZoom sont ignorées). Ancre = pid de la légende,
    // sinon paragraphe suivant (ou précédent) dans l'ordre du document.
    const images = [];
    const seenImages = new Set();
    const figures = Array.from(root.querySelectorAll("figure"));
    for (const fig of figures) {
      const img = fig.querySelector("img");
      if (!img) continue;
      const alt = normalizeText(attr(img, "alt") || "");
      if (!alt) continue;
      if (/\bsuppressZoom\b/i.test(attr(img, "class") || "")) continue;
      const src = attr(img, "src") || "";
      const cap = fig.querySelector("figcaption");
      const caption = cap ? stripTags(cap.innerHTML) : "";
      let captionPid = null;
      if (cap) {
        const capPidEl = cap.querySelector("[data-pid]");
        const capPidRaw = attr(capPidEl, "data-pid");
        if (capPidRaw && /^\d+$/.test(capPidRaw)) captionPid = parseInt(capPidRaw, 10);
      }
      let anchor = captionPid;
      if (anchor == null) {
        let afterPid = null;
        let beforePid = null;
        for (const pe of paraEls) {
          // Node.DOCUMENT_POSITION_FOLLOWING = 4, PRECEDING = 2
          if (typeof fig.compareDocumentPosition === "function") {
            const rel = fig.compareDocumentPosition(pe.el);
            if (rel & 4) {
              afterPid = pe.pid;
              break;
            }
            if (rel & 2) beforePid = pe.pid;
          }
        }
        anchor = afterPid != null ? afterPid : beforePid;
      }
      const key = `${anchor}|${alt}`;
      if (seenImages.has(key)) continue;
      seenImages.add(key);
      images.push({ pid: anchor, alt, caption, src });
    }

    return {
      url,
      week: weekLabel,
      category,
      location: {
        keySymbol,
        documentId: docId,
        issueTagNumber,
        mepsLanguage: cfg.meps,
        type: 0,
        title,
      },
      paragraphs,
      textFields,
      images,
      stats: {
        paragraphs: paragraphs.length,
        questions: paragraphs.filter((p) => p.isQuestion).length,
        textFields: textFields.length,
        images: images.length,
      },
    };
  }

  // ============================================================
  // Semaines ISO du mois (port de iso_weeks_for_month)
  // ============================================================
  function isoYearWeek(date) {
    const t = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const dayNum = (t.getUTCDay() + 6) % 7; // lundi = 0
    t.setUTCDate(t.getUTCDate() - dayNum + 3); // jeudi de la semaine ISO
    const isoYear = t.getUTCFullYear();
    const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
    const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
    firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
    const isoWeek = 1 + Math.round((t.getTime() - firstThursday.getTime()) / (7 * 86400000));
    return { isoYear, isoWeek };
  }

  function isoWeeksForMonth(yearMonth) {
    const parts = String(yearMonth || "").split("-");
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    const first = new Date(Date.UTC(year, month - 1, 1));
    const last = new Date(Date.UTC(year, month, 0));
    const seen = new Set();
    const weeks = [];
    const cur = new Date(first.getTime());
    while (cur.getTime() <= last.getTime()) {
      const iy = isoYearWeek(cur);
      const key = `${iy.isoYear}-${iy.isoWeek}`;
      if (!seen.has(key)) {
        seen.add(key);
        const monday = new Date(cur.getTime());
        const dayNum = (monday.getUTCDay() + 6) % 7;
        monday.setUTCDate(monday.getUTCDate() - dayNum);
        const sunday = new Date(monday.getTime());
        sunday.setUTCDate(sunday.getUTCDate() + 6);
        const label =
          `${monday.getUTCDate()}/${String(monday.getUTCMonth() + 1).padStart(2, "0")}` +
          ` – ${sunday.getUTCDate()}/${String(sunday.getUTCMonth() + 1).padStart(2, "0")}`;
        weeks.push({ isoYear: iy.isoYear, isoWeek: iy.isoWeek, label });
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return weeks;
  }

  // ============================================================
  // Couche réseau : Capacitor natif / serveur local / direct / relais CORS
  // ============================================================
  function normalizeLang(lang) {
    const s = String(lang == null ? "fr" : lang).trim().toLowerCase();
    if (/^\d+$/.test(s)) return MEPS_TO_LANG[parseInt(s, 10)] || "fr";
    return LANG_CONFIG[s] ? s : "fr";
  }

  function isCapacitorNative() {
    const cap = global.Capacitor;
    if (!cap) return false;
    try {
      if (typeof cap.isNativePlatform === "function" && cap.isNativePlatform()) return true;
      if (typeof cap.getPlatform === "function") {
        const p = cap.getPlatform();
        if (p === "android" || p === "ios") return true;
      }
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  function isLocalServerOrigin() {
    try {
      const loc = global.location;
      if (!loc) return false;
      const host = loc.hostname;
      return (host === "127.0.0.1" || host === "localhost") && String(loc.port) === "8765";
    } catch (_) {
      return false;
    }
  }

  function getCustomProxy() {
    try {
      const loc = global.location;
      if (loc && loc.search) {
        const p = new URLSearchParams(loc.search).get("wolProxy");
        if (p) return p;
      }
      if (global.localStorage) {
        const saved = global.localStorage.getItem("jwWolProxy");
        if (saved) return saved;
      }
    } catch (_) {
      /* ignore */
    }
    return "";
  }

  const DEFAULT_PROXIES = [
    "https://api.allorigins.win/raw?url={url}",
    "https://api.codetabs.com/v1/proxy?quest={url}",
    "https://corsproxy.io/?url={url}",
  ];

  function buildProxyUrl(template, url) {
    const enc = encodeURIComponent(url);
    if (template.includes("{url}")) return template.replace("{url}", enc);
    if (template.includes("%s")) return template.replace("%s", enc);
    if (template.includes("?url=") || template.endsWith("=")) return template + enc;
    return template + enc;
  }

  function withTimeout(promise, timeoutMs, label) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`délai dépassé (${label || "réseau"})`)), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  async function fetchText(url, timeoutMs) {
    const fetchImpl = global.fetch;
    if (typeof fetchImpl !== "function") throw new Error("fetch indisponible");
    const res = await withTimeout(
      fetchImpl(url, {
        method: "GET",
        redirect: "follow",
        headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
      }),
      timeoutMs || 25000,
      "HTTP"
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  function normalizeProxyResponse(text) {
    const t = String(text || "");
    const trimmed = t.trim();
    if (trimmed.startsWith("{")) {
      try {
        const j = JSON.parse(trimmed);
        if (typeof j.contents === "string") return j.contents;
        if (typeof j.data === "string") return j.data;
      } catch (_) {
        /* pas du JSON : on garde le texte brut */
      }
    }
    return t;
  }

  function looksLikeHtml(text) {
    return !!text && text.length > 200 && /<html|<!doctype|<article|data-pid/i.test(text);
  }

  function cacheHtml(url, html) {
    if (HTML_CACHE.size > 200) HTML_CACHE.clear();
    HTML_CACHE.set(url, html);
    return html;
  }

  /**
   * Récupère le HTML d'une page wol.jw.org.
   * Ordre : Capacitor natif (sans CORS) -> serveur local (server.py) -> fetch direct ->
   * relais CORS (personnalisé puis liste par défaut).
   */
  async function fetchHtml(url, options) {
    const opts = options || {};
    const timeoutMs = opts.timeoutMs || 25000;
    if (!opts.noCache && HTML_CACHE.has(url)) return HTML_CACHE.get(url);
    const errors = [];

    // 1. App Capacitor : fetch est patché par CapacitorHttp (config enabled=true)
    //    ou on passe explicitement par le plugin natif.
    if (isCapacitorNative()) {
      try {
        const html = await fetchText(url, timeoutMs);
        if (looksLikeHtml(html)) return cacheHtml(url, html);
        errors.push("natif: réponse inattendue");
      } catch (err) {
        errors.push(`natif: ${err.message}`);
      }
      try {
        const cap = global.Capacitor;
        const http = cap && cap.Plugins && cap.Plugins.CapacitorHttp;
        // Sans le runtime JS @capacitor/core, window.Capacitor.Plugins n'existe pas : on
        // passe alors directement par le pont natif (cap.nativePromise, toujours fourni).
        let request = null;
        if (http && typeof http.request === "function") {
          request = (opts) => http.request(opts);
        } else if (cap && typeof cap.nativePromise === "function") {
          request = (opts) => cap.nativePromise("CapacitorHttp", "request", opts);
        }
        if (request) {
          const resp = await withTimeout(
            request({ url, method: "GET", responseType: "text", headers: { Accept: "text/html" } }),
            timeoutMs,
            "natif"
          );
          const data = resp && resp.data != null ? String(resp.data) : "";
          if (resp && resp.status >= 200 && resp.status < 400 && looksLikeHtml(data)) {
            return cacheHtml(url, data);
          }
        }
      } catch (err) {
        errors.push(`CapacitorHttp: ${err.message}`);
      }
    }

    // 2. Serveur local server.py (http://127.0.0.1:8765)
    if (isLocalServerOrigin()) {
      try {
        const html = normalizeProxyResponse(
          await fetchText("/api/wol/proxy?url=" + encodeURIComponent(url), timeoutMs)
        );
        if (looksLikeHtml(html)) return cacheHtml(url, html);
      } catch (err) {
        errors.push(`serveur local: ${err.message}`);
      }
    }

    // 3. Requête directe (si CORS autorisé)
    try {
      const html = await fetchText(url, timeoutMs);
      if (looksLikeHtml(html)) return cacheHtml(url, html);
    } catch (err) {
      errors.push(`direct: ${err.message}`);
    }

    // 4. Relais CORS
    const proxies = [];
    const custom = getCustomProxy();
    if (custom) proxies.push(custom);
    for (const tpl of DEFAULT_PROXIES) {
      if (!proxies.includes(tpl)) proxies.push(tpl);
    }
    for (const tpl of proxies) {
      try {
        const html = normalizeProxyResponse(await fetchText(buildProxyUrl(tpl, url), timeoutMs));
        if (looksLikeHtml(html)) return cacheHtml(url, html);
      } catch (err) {
        errors.push(`relais ${tpl.split("?")[0]}: ${err.message}`);
      }
    }

    const detail = errors.length ? ` (${errors.join(" ; ")})` : "";
    throw new Error(
      `Impossible de récupérer ${url}${detail}. ` +
        "Sur un site statique, le navigateur est bloqué par CORS : utilisez l'app Capacitor (HTTP natif), " +
        "les données pré-générées du mois, ou configurez un relais CORS (localStorage « jwWolProxy »)."
    );
  }

  // ============================================================
  // Données statiques pré-générées (GitHub Pages) : data/wol/<lang>/<YYYY-MM>.json
  // ============================================================
  function staticMonthPath(month, langCode) {
    return `data/wol/${langCode}/${month}.json`;
  }

  async function loadStaticMonth(month, langCode) {
    try {
      const path = staticMonthPath(month, langCode);
      const res = await global.fetch(path, { cache: "no-store" });
      if (!res.ok) return null;
      const ct = (res.headers && res.headers.get && res.headers.get("content-type")) || "";
      if (ct && !/json/i.test(ct)) return null;
      const data = await res.json();
      if (!data || !Array.isArray(data.articles)) return null;
      if (data.month && data.month !== month) return null;
      if (data.lang && data.lang !== langCode) return null;
      return Object.assign({ source: "static" }, data);
    } catch (_) {
      return null;
    }
  }

  // ============================================================
  // Scraping d'un mois (port de scrape_month)
  // ============================================================
  async function scrapeMonthLive(yearMonth, langCode, options) {
    const opts = options || {};
    const lang = normalizeLang(langCode);
    const cfg = LANG_CONFIG[lang] || LANG_CONFIG.fr;
    const weeks = isoWeeksForMonth(yearMonth);
    const articles = [];
    const seenUrls = new Set();
    const seenDocIds = new Set();
    const errors = [];
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;

    const addStudyMaterial = async (mwbHtml, weekLabel) => {
      const refs = extractStudyRefs(mwbHtml);
      const pub = refs.pub;
      for (const rel of refs.links || []) {
        const pcUrl = rel.startsWith("/") ? "https://wol.jw.org" + rel : rel;
        try {
          const sHtml = await fetchHtml(pcUrl);
          const sArt = parseArticle(pcUrl, sHtml, {
            langCode: lang,
            weekLabel,
            keySymbolHint: pub,
            categoryOverride: "Étude biblique",
          });
          const sDoc = sArt.location.documentId;
          if (sDoc != null) {
            if (seenDocIds.has(sDoc)) continue;
            seenDocIds.add(sDoc);
          }
          sArt.studyPub = pub;
          articles.push(sArt);
          if (onProgress) onProgress({ phase: "article", title: sArt.location.title, article: sArt });
        } catch (err) {
          errors.push({ week: weekLabel, url: pcUrl, error: err.message });
        }
      }
    };

    for (const w of weeks) {
      const weekLabel = `Semaine ${w.label}`;
      const meetingsUrl = `https://wol.jw.org/${cfg.path}/wol/meetings/${cfg.r}/${cfg.lp}/${w.isoYear}/${w.isoWeek}`;
      if (onProgress) onProgress({ phase: "week", week: w.label, url: meetingsUrl });
      let mHtml;
      try {
        mHtml = await fetchHtml(meetingsUrl);
      } catch (err) {
        errors.push({ week: w.label, url: meetingsUrl, error: err.message });
        continue;
      }

      const relLinks = [];
      const linkRe = new RegExp(
        `href="(/${cfg.path}/wol/d/${cfg.r}/${cfg.lp}/\\d+[^"]*)"`,
        "g"
      );
      let m;
      while ((m = linkRe.exec(mHtml))) {
        const rel = m[1].split("#")[0];
        if (!relLinks.includes(rel)) relLinks.push(rel);
      }

      for (const rel of relLinks) {
        const artUrl = "https://wol.jw.org" + rel;
        if (seenUrls.has(artUrl)) continue;
        seenUrls.add(artUrl);
        try {
          const aHtml = await fetchHtml(artUrl);
          const art = parseArticle(artUrl, aHtml, { langCode: lang, weekLabel });
          const docId = art.location && art.location.documentId;
          if (docId != null) seenDocIds.add(Number(docId));
          articles.push(art);
          if (onProgress) onProgress({ phase: "article", title: art.location.title, article: art });
          if (art.location && art.location.keySymbol === "mwb") {
            await addStudyMaterial(aHtml, weekLabel);
          }
        } catch (err) {
          errors.push({ week: w.label, url: artUrl, error: err.message });
        }
      }
    }

    return {
      month: yearMonth,
      lang,
      mepsLanguage: cfg.meps,
      weeks,
      articles,
      errors,
      source: "live",
    };
  }

  /**
   * Scrape un mois complet. Tente d'abord les données statiques pré-générées
   * (sauf options.live === true), puis le scraping en direct.
   */
  async function scrapeMonth(month, langCode, options) {
    const opts = options || {};
    const lang = normalizeLang(langCode);
    if (!opts.live) {
      const staticData = await loadStaticMonth(month, lang);
      if (staticData) return staticData;
    }
    return scrapeMonthLive(month, lang, opts);
  }

  /** Récupère un article isolé depuis son URL wol.jw.org. */
  async function fetchArticle(url, langCode, options) {
    const lang = normalizeLang(langCode);
    const html = await fetchHtml(url, options);
    return parseArticle(url, html, { langCode: lang });
  }

  global.WolScraper = {
    LANG_CONFIG,
    MEPS_TO_LANG,
    normalizeLang,
    isCapacitorNative,
    isLocalServerOrigin,
    isoWeeksForMonth,
    stripTags,
    parseArticle,
    extractStudyRefs,
    fetchHtml,
    scrapeMonth,
    scrapeMonthLive,
    fetchArticle,
    loadStaticMonth,
    staticMonthPath,
    _clearCache: () => HTML_CACHE.clear(),
  };
})(typeof window !== "undefined" ? window : globalThis);
