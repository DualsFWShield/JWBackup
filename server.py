#!/usr/bin/env python3
"""
Serveur local pour JW Library Merger & Backup Manipulation.
Sert les fichiers statiques ET expose des routes locales /api/wol/*
pour récupérer les réunions/articles réels depuis wol.jw.org sans blocage CORS.
Bibliothèque standard Python uniquement (aucune dépendance pip).
"""

import datetime
import html as html_lib
import json
import mimetypes
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
HOST = "127.0.0.1"
PORT = int(os.environ.get("PORT", "8765"))

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/javascript", ".js")

LANG_CONFIG = {
    "fr": {"path": "fr", "r": "r30", "lp": "lp-f", "meps": 3},
    "en": {"path": "en", "r": "r1", "lp": "lp-e", "meps": 0},
    "es": {"path": "es", "r": "r4", "lp": "lp-s", "meps": 1},
    "de": {"path": "de", "r": "r10", "lp": "lp-x", "meps": 2},
    "it": {"path": "it", "r": "r6", "lp": "lp-i", "meps": 4},
    "pt": {"path": "pt", "r": "r5", "lp": "lp-t", "meps": 5},
}

MEPS_TO_LANG = {cfg["meps"]: code for code, cfg in LANG_CONFIG.items()}

# Simple in-memory cache to avoid hammering wol.jw.org
_CACHE = {}


def fetch_html(url: str, timeout: int = 20) -> str:
    if url in _CACHE:
        return _CACHE[url]
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept-Language": "fr,fr-FR;q=0.9,en;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read().decode("utf-8", errors="ignore")
    if len(_CACHE) > 200:
        _CACHE.clear()
    _CACHE[url] = data
    return data


def strip_tags(fragment: str) -> str:
    txt = re.sub(r"<script.*?</script>|<style.*?</style>", " ", fragment, flags=re.S | re.I)
    # Paragraph numbers (sup 3, sup 4...) are NOT part of JW Library highlight tokens
    txt = re.sub(
        r'<span[^>]*class="[^"]*\bparNum\b[^"]*"[^>]*>.*?</span>',
        " ",
        txt,
        flags=re.S | re.I,
    )
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = html_lib.unescape(txt)
    txt = txt.replace("\u00a0", " ").replace("\u202f", " ").replace("\u200b", "")
    txt = re.sub(r"\s+", " ", txt).strip()
    return txt


def count_words(text: str) -> int:
    if not text:
        return 0
    return len(re.findall(r"\S+", text))


def extract_article_body(html: str) -> str:
    """Article content only, with study-box titles normalized to <p data-pid>."""
    m_article = re.search(r'<article[^>]*id="article"[^>]*>(.*?)</article>', html, flags=re.S | re.I)
    body = m_article.group(1) if m_article else html
    # Some study box titles are <div class="boxTtl" data-pid="..."><h2>...</h2></div>
    # (highlighted in JW Library with their own pid, e.g. "QUE RÉPONDRAIS-TU ?").
    # Turn them into <p class="boxTtl" data-pid="..."> so they are parsed in document order.
    body = re.sub(
        r'<div\b(?=[^>]*\bclass="[^"]*\bboxTtl\b)(?=[^>]*\bdata-pid="(\d+)")[^>]*>(.*?)</div>',
        r'<p data-pid="\1" class="boxTtl">\2</p>',
        body,
        flags=re.S | re.I,
    )
    return body


def detect_pub_symbol(html: str) -> str:
    """Publication symbol (wcg, lff, ...) from the publication link shown on a WOL doc page."""
    m = re.search(
        r'<a\b[^>]*href="[^"]*/wol/publication/[^/]+/[^/]+/([a-zA-Z0-9-]+)',
        html,
        flags=re.I,
    )
    return m.group(1) if m else None


def infer_key_symbol(url: str, title: str, doc_id: int, html: str = "") -> str:
    # 1. Publication link in the page itself (wcg, lff, ...)
    sym = detect_pub_symbol(html) if html else None
    if sym:
        return sym.lower()
    s_doc = str(doc_id or "")
    t_low = (title or "").lower()
    # 2. Periodicals / meeting workbooks
    if s_doc.startswith("2020") and len(s_doc) == 9:
        return "mwb"
    if "vie et ministère" in t_low or re.search(r"\d+\s*[-–]\s*\d+\s+[a-zéûîôà]", t_low):
        if len(s_doc) == 9:
            return "mwb"
    if len(s_doc) == 7:
        return "w"
    if s_doc.startswith("1102021"):
        return "lff"
    return "w"


# ============================================================
# "Étude biblique de l'assemblée" (section 8 du mwb)
# The mwb only links to the study material, without naming a doc id:
#   <h3 data-pid="40">8. Étude biblique de l'assemblée</h3>
#   <p data-pid="41">(30 min) <a href="/fr/wol/pc/.../9/0">wcg chap. 22</a>.</p>
# The /pc/ links redirect to the real document (/fr/wol/d/r30/lp-f/1102025922).
# ============================================================
STUDY_HEADING_RE = re.compile(
    r"(étude biblique|bible study|estudio b[íi]blico|bibelstudium|studio biblico|estudo b[íi]blico)",
    re.I,
)
PC_LINK_RE = re.compile(r'<a\b[^>]*href="([^"]*/pc/[^"]+)"[^>]*>(.*?)</a>', re.S | re.I)
_PC_CACHE = {}


def extract_study_refs(html: str, lang_code: str = "fr") -> dict:
    """Return {"pub": "wcg", "links": ["/fr/wol/pc/..."]} for the congregation Bible study section."""
    body = extract_article_body(html)
    blocks = list(
        re.finditer(
            r'<(h[1-6]|p)\b[^>]*\bdata-pid="(\d+)"[^>]*>(.*?)</\1>',
            body,
            flags=re.S | re.I,
        )
    )
    result = {"pub": None, "links": []}
    for idx, m in enumerate(blocks):
        tag = m.group(1).lower()
        if not tag.startswith("h"):
            continue
        txt = strip_tags(m.group(3))
        if not STUDY_HEADING_RE.search(txt):
            continue
        collected = []
        for m2 in blocks[idx + 1:]:
            if m2.group(1).lower().startswith("h"):
                break
            collected.append(m2.group(3))
        chunk = " ".join(collected)
        for lm in PC_LINK_RE.finditer(chunk):
            href = lm.group(1)
            if href not in result["links"]:
                result["links"].append(href)
        plain = strip_tags(chunk)
        plain_no_min = re.sub(r"\(\s*\d+\s*min\s*\)", " ", plain, flags=re.I)
        pm = re.search(r"\b([a-z][a-z0-9]{1,5})\b", plain_no_min)
        if pm:
            result["pub"] = pm.group(1).lower()
        break
    return result


def resolve_redirect(url: str, timeout: int = 20) -> str:
    if url in _PC_CACHE:
        return _PC_CACHE[url]
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept-Language": "fr,fr-FR;q=0.9,en;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        final = resp.geturl()
    if len(_PC_CACHE) > 500:
        _PC_CACHE.clear()
    _PC_CACHE[url] = final
    return final


def parse_article(
    url: str,
    html: str,
    lang_code: str = "fr",
    week_label: str = "",
    key_symbol_hint: str = None,
    category_override: str = None,
) -> dict:
    cfg = LANG_CONFIG.get(lang_code, LANG_CONFIG["fr"])

    m_doc = re.search(r'<input[^>]*id="docId"[^>]*value="(\d+)"', html)
    doc_id = int(m_doc.group(1)) if m_doc else None
    if doc_id is None:
        m_url_doc = re.search(r"/d/[^/]+/[^/]+/(\d+)", url)
        if m_url_doc:
            doc_id = int(m_url_doc.group(1))

    m_issue = re.search(r'<input[^>]*id="issue"[^>]*value="(\d+)"', html)
    issue_raw = m_issue.group(1) if m_issue else ""
    issue_tag_number = int(issue_raw) * 100 if issue_raw.isdigit() and len(issue_raw) == 6 else (int(issue_raw) if issue_raw.isdigit() else 0)

    m_h1 = re.search(r"<h1[^>]*>(.*?)</h1>", html, flags=re.S | re.I)
    title = strip_tags(m_h1.group(1)) if m_h1 else ""
    if not title:
        m_title = re.search(r"<title[^>]*>(.*?)</title>", html, flags=re.S | re.I)
        if m_title:
            title = strip_tags(m_title.group(1)).split("—")[0].strip()

    key_symbol = (key_symbol_hint or infer_key_symbol(url, title, doc_id or 0, html)).lower()
    category_map = {
        "mwb": "Réunion Vie et ministère",
        "w": "Tour de Garde",
        "lff": "Étude biblique",
        "wcg": "Étude biblique",
    }
    category = category_override or category_map.get(key_symbol, "Publication")

    body = extract_article_body(html)

    # Extract ordered blocks: paragraphs (p with data-pid), headings (h1-h3 with data-pid), and textareas (div.gen-field with tt*)
    token_re = re.compile(
        r'(<(?P<tag>p|h1|h2|h3)\b[^>]*\bdata-pid="(?P<pid>\d+)"[^>]*>(?P<inner>.*?)</(?P=tag)>)'
        r'|(<div[^>]*class="[^"]*gen-field[^"]*"[^>]*\bdata-pid="(?P<fpid>\d+)"[^>]*>(?P<finner>.*?)</div>)',
        flags=re.S | re.I,
    )

    paragraphs = []
    text_fields = []
    seen_pids = set()
    seen_tts = set()
    last_question_or_para = ""
    last_pid = None

    for m in token_re.finditer(body):
        if m.group("tag"):
            pid = int(m.group("pid"))
            inner = m.group("inner")
            txt = strip_tags(inner)
            if not txt:
                continue
            tag_open = m.group(1).split(">", 1)[0]
            is_heading = m.group("tag").lower() in ("h1", "h2", "h3") or bool(
                re.search(r'class="[^"]*\bboxTtl\b', tag_open, flags=re.I)
            )
            is_question = bool(
                re.search(r'class="[^"]*\b(?:qu|sw)\b[^"]*"', tag_open, flags=re.I)
                or re.search(r"\?\s*$", txt)
                or re.match(r"^\d+(?:\s*[-–]\s*\d+)?\.\s", txt)
            )
            if pid not in seen_pids:
                seen_pids.add(pid)
                paragraphs.append(
                    {
                        "pid": pid,
                        "text": txt,
                        "wordCount": count_words(txt),
                        "isHeading": is_heading,
                        "isQuestion": is_question,
                    }
                )
            last_question_or_para = txt
            last_pid = pid
        else:
            fpid = int(m.group("fpid"))
            finner = m.group("finner")
            m_ta = re.search(r'<textarea[^>]*\bid="(tt\d+)"', finner, flags=re.I)
            if not m_ta:
                continue
            tt_id = m_ta.group(1)
            if tt_id in seen_tts:
                continue
            seen_tts.add(tt_id)
            m_label = re.search(r"<label[^>]*>(.*?)</label>", finner, flags=re.S | re.I)
            label = strip_tags(m_label.group(1)) if m_label else "Ta réponse"
            text_fields.append(
                {
                    "textTag": tt_id,
                    "pid": fpid,
                    "label": label,
                    "questionText": last_question_or_para,
                    "questionPid": last_pid,
                }
            )

    # Fallback: pick up any stray <textarea id="tt*"> not inside div.gen-field
    for m_ta in re.finditer(r'<textarea[^>]*\bid="(tt\d+)"', body, flags=re.I):
        tt_id = m_ta.group(1)
        if tt_id not in seen_tts:
            seen_tts.add(tt_id)
            text_fields.append(
                {
                    "textTag": tt_id,
                    "pid": None,
                    "label": "Champ texte",
                    "questionText": "",
                    "questionPid": None,
                }
            )

    # Images: real content figures with a non-empty alt text (icons/decorative figures
    # have alt="" or class suppressZoom and are ignored). The note anchor is the
    # figcaption paragraph pid when present, otherwise the next (or previous) paragraph.
    para_positions = []
    for m in token_re.finditer(body):
        if m.group("tag"):
            pid_val = int(m.group("pid"))
            if pid_val in seen_pids:
                para_positions.append((m.start(), pid_val))
    images = []
    seen_images = set()
    for fig in re.finditer(r"<figure\b[^>]*>(.*?)</figure>", body, flags=re.S | re.I):
        f_inner = fig.group(1)
        m_img = re.search(r"<img\b[^>]*>", f_inner, flags=re.I)
        if not m_img:
            continue
        img_tag = m_img.group(0)
        m_alt = re.search(r'\balt="([^"]*)"', img_tag, flags=re.I)
        alt = html_lib.unescape(m_alt.group(1)) if m_alt else ""
        alt = re.sub(r"\s+", " ", alt).strip()
        if not alt:
            continue
        if re.search(r'class="[^"]*\bsuppressZoom\b', img_tag, flags=re.I):
            continue
        m_src = re.search(r'\bsrc="([^"]*)"', img_tag, flags=re.I)
        src = m_src.group(1) if m_src else ""
        m_cap = re.search(r"<figcaption\b[^>]*>(.*?)</figcaption>", f_inner, flags=re.S | re.I)
        caption_text = strip_tags(m_cap.group(1)) if m_cap else ""
        caption_pid = None
        if m_cap:
            m_cpid = re.search(r'\bdata-pid="(\d+)"', m_cap.group(1))
            if m_cpid:
                caption_pid = int(m_cpid.group(1))
        anchor = caption_pid
        if anchor is None:
            after = [pp for pp in para_positions if pp[0] > fig.end()]
            before = [pp for pp in para_positions if pp[0] < fig.start()]
            if after:
                anchor = after[0][1]
            elif before:
                anchor = before[-1][1]
        key = (anchor, alt)
        if key in seen_images:
            continue
        seen_images.add(key)
        images.append(
            {
                "pid": anchor,
                "alt": alt,
                "caption": caption_text,
                "src": src,
            }
        )

    return {
        "url": url,
        "week": week_label,
        "category": category,
        "location": {
            "keySymbol": key_symbol,
            "documentId": doc_id,
            "issueTagNumber": issue_tag_number,
            "mepsLanguage": cfg["meps"],
            "type": 0,
            "title": title,
        },
        "paragraphs": paragraphs,
        "textFields": text_fields,
        "images": images,
        "stats": {
            "paragraphs": len(paragraphs),
            "questions": sum(1 for p in paragraphs if p["isQuestion"]),
            "textFields": len(text_fields),
            "images": len(images),
        },
    }


def iso_weeks_for_month(year_month: str):
    parts = year_month.split("-")
    year = int(parts[0])
    month = int(parts[1])
    first = datetime.date(year, month, 1)
    if month == 12:
        last = datetime.date(year, 12, 31)
    else:
        last = datetime.date(year, month + 1, 1) - datetime.timedelta(days=1)

    seen = set()
    weeks = []
    cur = first
    while cur <= last:
        iso_y, iso_w, _ = cur.isocalendar()
        if (iso_y, iso_w) not in seen:
            seen.add((iso_y, iso_w))
            monday = cur - datetime.timedelta(days=cur.weekday())
            sunday = monday + datetime.timedelta(days=6)
            label = f"{monday.day}/{monday.month:02d} – {sunday.day}/{sunday.month:02d}"
            weeks.append({"isoYear": iso_y, "isoWeek": iso_w, "label": label})
        cur += datetime.timedelta(days=1)
    return weeks


def scrape_month(year_month: str, lang_code: str = "fr") -> dict:
    cfg = LANG_CONFIG.get(lang_code, LANG_CONFIG["fr"])
    weeks = iso_weeks_for_month(year_month)
    articles = []
    seen_urls = set()
    seen_doc_ids = set()
    errors = []

    def add_study_material(mwb_html, week_label):
        """Resolve the 'Étude biblique de l'assemblée' links of a mwb (wcg chapters, lff lessons, ...)."""
        refs = extract_study_refs(mwb_html, lang_code)
        pub = refs.get("pub")
        for rel in refs.get("links", []):
            pc_url = "https://wol.jw.org" + rel if rel.startswith("/") else rel
            try:
                final_url = resolve_redirect(pc_url).split("#")[0]
                m_doc = re.search(r"/d/[^/]+/[^/]+/(\d+)", final_url)
                if not m_doc:
                    continue
                sdoc = int(m_doc.group(1))
                if sdoc in seen_doc_ids:
                    continue
                seen_doc_ids.add(sdoc)
                s_html = fetch_html(final_url)
                sart = parse_article(
                    final_url,
                    s_html,
                    lang_code=lang_code,
                    week_label=week_label,
                    key_symbol_hint=pub,
                    category_override="Étude biblique",
                )
                sart["studyPub"] = pub
                articles.append(sart)
            except Exception as exc:
                errors.append({"week": week_label, "url": pc_url, "error": str(exc)})

    for w in weeks:
        week_label = f"Semaine {w['label']}"
        meetings_url = f"https://wol.jw.org/{cfg['path']}/wol/meetings/{cfg['r']}/{cfg['lp']}/{w['isoYear']}/{w['isoWeek']}"
        try:
            m_html = fetch_html(meetings_url)
        except Exception as exc:
            errors.append({"week": w["label"], "url": meetings_url, "error": str(exc)})
            continue

        rel_links = []
        for m in re.finditer(
            rf'href="(/{cfg["path"]}/wol/d/{cfg["r"]}/{cfg["lp"]}/\d+[^"]*)"',
            m_html,
        ):
            rel = m.group(1).split("#")[0]
            if rel not in rel_links:
                rel_links.append(rel)

        for rel in rel_links:
            art_url = "https://wol.jw.org" + rel
            if art_url in seen_urls:
                continue
            seen_urls.add(art_url)
            try:
                a_html = fetch_html(art_url)
                art = parse_article(art_url, a_html, lang_code=lang_code, week_label=week_label)
                doc_id = art.get("location", {}).get("documentId")
                if doc_id is not None:
                    seen_doc_ids.add(int(doc_id))
                articles.append(art)
                if art.get("location", {}).get("keySymbol") == "mwb":
                    add_study_material(a_html, week_label)
            except Exception as exc:
                errors.append({"week": w["label"], "url": art_url, "error": str(exc)})

    return {
        "month": year_month,
        "lang": lang_code,
        "mepsLanguage": cfg["meps"],
        "weeks": weeks,
        "articles": articles,
        "errors": errors,
    }


class JWHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)

    def send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/wol/health":
            return self.send_json({"ok": True, "service": "wol-scraper"})

        if parsed.path == "/api/wol/month":
            qs = urllib.parse.parse_qs(parsed.query)
            month = (qs.get("month") or [""])[0].strip()
            lang_param = (qs.get("lang") or ["fr"])[0].strip().lower()
            if lang_param.isdigit():
                lang_param = MEPS_TO_LANG.get(int(lang_param), "fr")
            if not re.match(r"^\d{4}-\d{2}$", month):
                return self.send_json({"error": "Paramètre month invalide (attendu YYYY-MM)."}, status=400)
            try:
                data = scrape_month(month, lang_param)
                return self.send_json(data)
            except Exception as exc:
                return self.send_json({"error": str(exc)}, status=500)

        if parsed.path == "/api/wol/proxy":
            # Relais HTML brut pour wol-scraper.js (même origine -> pas de CORS).
            qs = urllib.parse.parse_qs(parsed.query)
            url = (qs.get("url") or [""])[0].strip()
            if not url.startswith("https://wol.jw.org/"):
                return self.send_json(
                    {"error": "URL refusée : seul https://wol.jw.org/ est autorisé."}, status=400
                )
            try:
                html = fetch_html(url)
                body = html.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
                return
            except Exception as exc:
                return self.send_json({"error": str(exc)}, status=500)

        if parsed.path == "/api/wol/article":
            qs = urllib.parse.parse_qs(parsed.query)
            url = (qs.get("url") or [""])[0].strip()
            lang_param = (qs.get("lang") or ["fr"])[0].strip().lower()
            if lang_param.isdigit():
                lang_param = MEPS_TO_LANG.get(int(lang_param), "fr")
            if not url.startswith("https://wol.jw.org/"):
                return self.send_json({"error": "URL refusée : seul https://wol.jw.org/ est autorisé."}, status=400)
            try:
                html = fetch_html(url)
                art = parse_article(url, html, lang_code=lang_param)
                return self.send_json(art)
            except Exception as exc:
                return self.send_json({"error": str(exc)}, status=500)

        return super().do_GET()

    def log_message(self, fmt, *args):
        sys.stdout.write("[server] " + (fmt % args) + "\n")
        sys.stdout.flush()


def main():
    server = ThreadingHTTPServer((HOST, PORT), JWHandler)
    print(f"JW Library Merger & Backup Manipulation serveur actif sur http://{HOST}:{PORT}/")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nArrêt du serveur.")
        server.server_close()


if __name__ == "__main__":
    main()
