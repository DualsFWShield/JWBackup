(function () {
  "use strict";

  const EXAMPLE_A = "UserdataBackup_2026-12-19_Google_Pixel_10_Pro.jwlibrary";
  const T = window.JWBackupTools;

  const bm = {
    backup: null,
    data: null,
    entity: "Note",
    modified: false,
    prepPack: null,
    prepPreview: null,
    selectedWeek: "all",
    wolArticles: [],
  };

  const els = {
    navTabs: document.querySelectorAll(".nav-tab"),
    viewMerger: document.getElementById("view-merger"),
    viewManip: document.getElementById("view-manipulation"),
    drop: document.getElementById("bmDrop"),
    fileInput: document.getElementById("bmFileInput"),
    btnUseMerged: document.getElementById("bmBtnUseMerged"),
    btnUseA: document.getElementById("bmBtnUseA"),
    btnLoadExample: document.getElementById("bmBtnLoadExample"),
    btnDownloadJw: document.getElementById("bmBtnDownloadJw"),
    status: document.getElementById("bmStatus"),
    workspace: document.getElementById("bmWorkspace"),
    kpiGrid: document.getElementById("bmKpiGrid"),
    singleCsvSelect: document.getElementById("bmSingleCsvSelect"),
    btnExportSingleCsv: document.getElementById("bmBtnExportSingleCsv"),
    editorEntities: document.getElementById("bmEditorEntities"),
    editorSearch: document.getElementById("bmEditorSearch"),
    btnAddItem: document.getElementById("bmBtnAddItem"),
    editorFormWrap: document.getElementById("bmEditorFormWrap"),
    editorList: document.getElementById("bmEditorList"),
    archiveTableBody: document.getElementById("bmArchiveTableBody"),
    manifestPre: document.getElementById("bmManifestPre"),
    // Prep controls
    aiMonth: document.getElementById("aiMonth"),
    aiLang: document.getElementById("aiLang"),
    aiIncMwb: document.getElementById("aiIncMwb"),
    aiIncW: document.getElementById("aiIncW"),
    aiIncLff: document.getElementById("aiIncLff"),
    aiHighlightStyle: document.getElementById("aiHighlightStyle"),
    aiMonoColorWrap: document.getElementById("aiMonoColorWrap"),
    aiMonoColor: document.getElementById("aiMonoColor"),
    aiAnswerStyle: document.getElementById("aiAnswerStyle"),
    aiIncludeNotes: document.getElementById("aiIncludeNotes"),
    aiWeeksList: document.getElementById("aiWeeksList"),
    aiBtnFetchWol: document.getElementById("aiBtnFetchWol"),
    aiWolUrl: document.getElementById("aiWolUrl"),
    aiBtnAddWolUrl: document.getElementById("aiBtnAddWolUrl"),
    aiWolStatus: document.getElementById("aiWolStatus"),
    aiWolArticlesList: document.getElementById("aiWolArticlesList"),
    aiTokenEstimate: document.getElementById("aiTokenEstimate"),
    aiPromptOutput: document.getElementById("aiPromptOutput"),
    aiBtnCopyPrompt: document.getElementById("aiBtnCopyPrompt"),
    aiBtnLoadSample: document.getElementById("aiBtnLoadSample"),
    aiJsonInput: document.getElementById("aiJsonInput"),
    aiJsonFile: document.getElementById("aiJsonFile"),
    aiBtnImportFile: document.getElementById("aiBtnImportFile"),
    aiBtnParsePack: document.getElementById("aiBtnParsePack"),
    aiBtnAppendPack: document.getElementById("aiBtnAppendPack"),
    aiOverwriteInputs: document.getElementById("aiOverwriteInputs"),
    aiAutoImageNotes: document.getElementById("aiAutoImageNotes"),
    aiCustomTags: document.getElementById("aiCustomTags"),
    aiPreviewWrap: document.getElementById("aiPreviewWrap"),
    aiPreviewSummary: document.getElementById("aiPreviewSummary"),
    aiPreviewBadges: document.getElementById("aiPreviewBadges"),
    aiPreviewList: document.getElementById("aiPreviewList"),
    aiBtnApplyPack: document.getElementById("aiBtnApplyPack"),
  };

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString("fr-FR");
  }

  function fmtBytes(bytes) {
    if (bytes == null) return "—";
    if (bytes < 1024) return `${bytes} o`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
  }

  function baseName(fileName) {
    return String(fileName || "backup").replace(/\.(jwlibrary|zip)$/i, "");
  }

  function setStatus(msg, type = "info") {
    els.status.textContent = msg;
    els.status.className = `status-banner ${type}`;
    els.status.hidden = false;
  }

  function isNativeApp() {
    const cap = window.Capacitor;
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

  // Appelle une méthode d'un greffon natif Capacitor. L'app n'embarque pas le runtime JS
  // @capacitor/core : window.Capacitor.Plugins n'existe pas dans la WebView, on passe donc
  // par cap.nativePromise (fourni par le pont natif) qui est toujours disponible.
  function callNativePlugin(name, method, options) {
    const cap = window.Capacitor;
    if (!cap) return null;
    if (cap.Plugins && cap.Plugins[name] && typeof cap.Plugins[name][method] === "function") {
      return cap.Plugins[name][method](options);
    }
    if (typeof cap.nativePromise === "function") {
      return cap.nativePromise(name, method, options);
    }
    return null;
  }

  // Sur l'app Android (Capacitor), enregistre le fichier via MediaStore / partage natif
  // (le téléchargement <a download> ne fonctionne pas dans une WebView Android).
  // Renvoie { saved, mode } si le natif a enregistré le fichier, ou false pour laisser
  // le téléchargement web classique.
  async function saveFileNative(blob, filename) {
    if (!isNativeApp()) return false;
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("Lecture du fichier impossible"));
      reader.readAsDataURL(blob);
    });
    const mimeType = blob.type || "application/octet-stream";
    const comma = dataUrl.indexOf(",");
    const base64 = dataUrl.startsWith("data:") && comma !== -1 ? dataUrl.slice(comma + 1) : dataUrl;

    // Export par morceaux : un message du pont JS/natif trop volumineux (sauvegarde avec
    // médias) peut être tronqué ou échouer. On écrit le fichier en blocs de 512 Ko puis on
    // le finalise (Téléchargements/DFWJWBackup sur Android 10+, partage natif sinon).
    const begin = callNativePlugin("DFWSLauncher", "saveFileBegin", { filename, mimeType });
    if (begin) {
      const CHUNK = 524288; // caractères base64 (multiple de 4)
      try {
        await begin;
        for (let i = 0; i < base64.length; i += CHUNK) {
          await callNativePlugin("DFWSLauncher", "saveFileChunk", { data: base64.slice(i, i + CHUNK) });
        }
        const res = await callNativePlugin("DFWSLauncher", "saveFileEnd", {});
        if (res && res.saved) {
          return { saved: true, mode: res.mode || "downloads", filename: res.filename || filename };
        }
        return false;
      } catch (err) {
        console.warn("Export par morceaux impossible, nouvel essai en un seul appel :", err);
      }
    }

    // Repli : ancien greffon (fichiers ≤ quelques Mo).
    const pending = callNativePlugin("DFWSLauncher", "saveFile", {
      filename,
      mimeType,
      data: dataUrl,
      encoding: "base64",
    });
    if (!pending) return false;
    const res = await pending;
    if (res && res.saved) return { saved: true, mode: res.mode || "downloads", filename: res.filename || filename };
    return false;
  }
  window.JWBackupSaveFile = saveFileNative;

  async function downloadBlob(data, filename, mime) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
    if (window.JWBackupSaveFile) {
      try {
        const nativeResult = await window.JWBackupSaveFile(blob, filename);
        if (nativeResult) {
          const where = nativeResult.mode === "share" ? "partage Android" : "Téléchargements/DFWJWBackup";
          if (typeof setStatus === "function") setStatus(`Fichier enregistré (${where}) : ${filename}`, "success");
          return;
        }
      } catch (err) {
        console.warn("Enregistrement natif impossible, téléchargement web :", err);
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function getSql() {
    if (window.JWMergerBridge && window.JWMergerBridge.getSql) {
      return window.JWMergerBridge.getSql();
    }
    return window.initSqlJs({ locateFile: (f) => `vendor/${f}` });
  }

  function refreshBridgeButtons() {
    const bridge = window.JWMergerBridge;
    els.btnUseMerged.hidden = !(bridge && bridge.getMergedResult && bridge.getMergedResult());
    els.btnUseA.hidden = !(bridge && bridge.getBackupA && bridge.getBackupA());
  }

  // Top-level navigation switching
  els.navTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      els.navTabs.forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      const view = tab.dataset.view;
      els.viewMerger.hidden = view !== "merger";
      els.viewManip.hidden = view !== "manipulation";
      if (view === "manipulation") {
        refreshBridgeButtons();
        updatePromptUI();
      }
    });
  });

  // Sub-tabs inside Backup Manipulation
  document.querySelectorAll(".bm-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".bm-tab").forEach((t) => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      document.querySelectorAll(".bm-panel").forEach((p) => {
        p.hidden = true;
        p.classList.remove("active");
      });
      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
      const panel = document.getElementById(`bmpanel-${tab.dataset.bmtab}`);
      if (panel) {
        panel.hidden = false;
        panel.classList.add("active");
      }
    });
  });

  async function setActiveBackup(backup, statusMsg) {
    const SQL = await getSql();
    bm.backup = backup;
    bm.data = await T.readFullBackup(backup, SQL);
    bm.modified = false;
    renderLoadedCard();
    renderOverview();
    renderEditor();
    renderArchiveInfo();
    els.workspace.hidden = false;
    els.btnDownloadJw.disabled = false;
    setStatus(
      statusMsg ||
        `Sauvegarde "${backup.fileName}" décomposée (${fmtNum(
          bm.data.tables.Note.length
        )} notes, ${fmtNum(bm.data.tables.Highlight.length)} surlignages, ${fmtNum(
          bm.data.tables.InputField.length
        )} champs texte).`,
      "success"
    );
  }

  function renderLoadedCard() {
    const emptyEl = els.drop.querySelector(".drop-empty");
    const loadedEl = els.drop.querySelector(".drop-loaded");
    if (!bm.backup) {
      els.drop.classList.remove("loaded");
      emptyEl.hidden = false;
      loadedEl.hidden = true;
      loadedEl.innerHTML = "";
      return;
    }
    els.drop.classList.add("loaded");
    emptyEl.hidden = true;
    loadedEl.hidden = false;
    const b = bm.backup;
    loadedEl.innerHTML = `
      <div class="loaded-top">
        <span class="slot-pill slot-a">Sauvegarde active${bm.modified ? " · modifiée" : ""}</span>
        <div class="loaded-actions">
          <button type="button" class="icon-btn" id="bmBtnReplace">Remplacer</button>
          <button type="button" class="icon-btn danger" id="bmBtnClear">Fermer</button>
        </div>
      </div>
      <p class="loaded-device">${esc(b.deviceName)}</p>
      <p class="loaded-file">${esc(b.fileName)} · ${fmtBytes(b.size)} · Schéma v${esc(b.schemaVersion)}</p>
    `;
    document.getElementById("bmBtnReplace").addEventListener("click", (e) => {
      e.stopPropagation();
      els.fileInput.click();
    });
    document.getElementById("bmBtnClear").addEventListener("click", (e) => {
      e.stopPropagation();
      bm.backup = null;
      bm.data = null;
      bm.modified = false;
      els.workspace.hidden = true;
      els.btnDownloadJw.disabled = true;
      els.fileInput.value = "";
      renderLoadedCard();
    });
  }

  function renderOverview() {
    if (!bm.data) return;
    const t = bm.data.tables;
    els.kpiGrid.innerHTML = `
      <div class="kpi"><div class="kpi-value">${fmtNum(t.Note.length)}</div><div class="kpi-label">Notes</div></div>
      <div class="kpi"><div class="kpi-value">${fmtNum(t.Highlight.length)}</div><div class="kpi-label">Surlignages</div></div>
      <div class="kpi"><div class="kpi-value">${fmtNum(t.InputField.length)}</div><div class="kpi-label">Champs texte</div></div>
      <div class="kpi"><div class="kpi-value">${fmtNum(t.Bookmark.length + t.Tag.length)}</div><div class="kpi-label">${fmtNum(t.Bookmark.length)} marque-pages · ${fmtNum(t.Tag.length)} étiquettes</div></div>
    `;
  }

  function renderArchiveInfo() {
    if (!bm.data) return;
    els.archiveTableBody.innerHTML = bm.data.archiveEntries
      .map(
        (e) => `<tr><td><code>${esc(e.path)}</code></td><td class="num">${fmtBytes(e.size)}</td></tr>`
      )
      .join("");
    els.manifestPre.textContent = JSON.stringify(bm.data.manifest, null, 2);
  }

  async function loadBuffer(buffer, fileName) {
    try {
      setStatus(`Lecture et décomposition de "${fileName}"…`, "info");
      const SQL = await getSql();
      const backup = await window.JWMerger.inspectBackup(
        buffer,
        fileName,
        SQL,
        window.JSZip
      );
      await setActiveBackup(backup);
    } catch (err) {
      console.error(err);
      setStatus(err.message || "Erreur lors de l'ouverture de la sauvegarde.", "error");
    }
  }

  // Drop zone bindings
  els.drop.addEventListener("click", (e) => {
    if (bm.backup || e.target.closest("button")) return;
    els.fileInput.click();
  });
  els.drop.addEventListener("keydown", (e) => {
    if (!bm.backup && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      els.fileInput.click();
    }
  });
  els.fileInput.addEventListener("change", async () => {
    const f = els.fileInput.files && els.fileInput.files[0];
    if (f) await loadBuffer(await f.arrayBuffer(), f.name);
  });
  ["dragenter", "dragover"].forEach((evt) => {
    els.drop.addEventListener(evt, (e) => {
      e.preventDefault();
      els.drop.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    els.drop.addEventListener(evt, (e) => {
      e.preventDefault();
      els.drop.classList.remove("dragover");
    });
  });
  els.drop.addEventListener("drop", async (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) await loadBuffer(await f.arrayBuffer(), f.name);
  });

  // Quick source buttons
  els.btnLoadExample.addEventListener("click", async () => {
    try {
      const res = await fetch(EXAMPLE_A);
      if (!res.ok) throw new Error("Impossible de charger l'exemple localement.");
      await loadBuffer(await res.arrayBuffer(), EXAMPLE_A);
    } catch (err) {
      setStatus(err.message, "error");
    }
  });
  els.btnUseA.addEventListener("click", async () => {
    const a = window.JWMergerBridge.getBackupA();
    if (a) await setActiveBackup(a, `Sauvegarde A ("${a.fileName}") chargée dans Backup Manipulation.`);
  });
  els.btnUseMerged.addEventListener("click", async () => {
    const m = window.JWMergerBridge.getMergedResult();
    if (m) {
      const buf = m.zipBytes.buffer.slice(
        m.zipBytes.byteOffset,
        m.zipBytes.byteOffset + m.zipBytes.byteLength
      );
      await loadBuffer(buf, m.fileName);
    }
  });

  // Export / Convert handlers
  async function downloadCurrentJw() {
    if (!bm.backup) return;
    if (bm.backup.zipBytes) {
      downloadBlob(bm.backup.zipBytes, bm.backup.fileName, "application/zip");
      return;
    }
    const SQL = await getSql();
    const rebuilt = await T.applyMutation(bm.backup, () => {}, SQL, window.JSZip);
    bm.backup = rebuilt;
    downloadBlob(rebuilt.zipBytes, rebuilt.fileName, "application/zip");
  }

  els.btnDownloadJw.addEventListener("click", downloadCurrentJw);
  document.getElementById("bmExpJw").addEventListener("click", downloadCurrentJw);

  document.getElementById("bmExpJson").addEventListener("click", () => {
    if (!bm.data) return;
    downloadBlob(T.exportToJson(bm.data), `${baseName(bm.backup.fileName)}.json`, "application/json");
    setStatus("Export JSON téléchargé.", "success");
  });

  document.getElementById("bmExpTxt").addEventListener("click", () => {
    if (!bm.data) return;
    downloadBlob(T.exportToTxt(bm.data), `${baseName(bm.backup.fileName)}.txt`, "text/plain;charset=utf-8");
    setStatus("Export TXT téléchargé.", "success");
  });

  document.getElementById("bmExpXlsx").addEventListener("click", () => {
    if (!bm.data) return;
    const arr = T.exportToXlsxBytes(bm.data, window.XLSX);
    downloadBlob(
      arr,
      `${baseName(bm.backup.fileName)}.xlsx`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    setStatus("Classeur Excel (.xlsx) téléchargé.", "success");
  });

  document.getElementById("bmExpCsvZip").addEventListener("click", async () => {
    if (!bm.data) return;
    const bytes = await T.exportAllCsvZipBytes(bm.data, window.JSZip);
    downloadBlob(bytes, `${baseName(bm.backup.fileName)}_csv.zip`, "application/zip");
    setStatus("Archive ZIP des fichiers CSV téléchargée.", "success");
  });

  document.getElementById("bmExpDecomposedZip").addEventListener("click", async () => {
    if (!bm.data || !bm.backup) return;
    const bytes = await T.exportDecomposedZipBytes(bm.backup, bm.data, window.JSZip);
    downloadBlob(bytes, `${baseName(bm.backup.fileName)}_decomposed.zip`, "application/zip");
    setStatus("Archive décomposée complète (.zip) téléchargée.", "success");
  });

  els.btnExportSingleCsv.addEventListener("click", () => {
    if (!bm.data) return;
    const key = els.singleCsvSelect.value;
    const rows = bm.data.tables[key] || [];
    const colMap = {
      Note: ["NoteId", "Guid", "Title", "Content", "LocationLabel", "KeySymbol", "DocumentId", "Tags", "LastModified", "Created"],
      Highlight: ["UserMarkId", "UserMarkGuid", "LocationLabel", "KeySymbol", "DocumentId", "ColorIndex", "ColorName", "RangesSummary"],
      InputField: ["LocationId", "LocationLabel", "KeySymbol", "DocumentId", "IssueTagNumber", "TextTag", "Value"],
      Bookmark: ["BookmarkId", "PublicationLabel", "Slot", "Title", "Snippet", "LocationLabel"],
      Tag: ["TagId", "Type", "Name"],
      Location: ["LocationId", "KeySymbol", "DocumentId", "BookNumber", "ChapterNumber", "IssueTagNumber", "MepsLanguage", "Type", "Title"],
    };
    downloadBlob(
      T.exportToCsv(rows, colMap[key]),
      `${baseName(bm.backup.fileName)}_${key.toLowerCase()}.csv`,
      "text/csv;charset=utf-8"
    );
    setStatus(`Export CSV (${key}) téléchargé.`, "success");
  });

  // ============================================================
  // Editor CRUD
  // ============================================================
  els.editorEntities.querySelectorAll(".filter-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      els.editorEntities.querySelectorAll(".filter-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      bm.entity = btn.dataset.entity;
      els.editorFormWrap.hidden = true;
      renderEditor();
    });
  });
  els.editorSearch.addEventListener("input", renderEditor);
  els.btnAddItem.addEventListener("click", () => openForm(bm.entity, null));

  async function mutateAndRefresh(mutator, successMsg) {
    try {
      const SQL = await getSql();
      const updated = await T.applyMutation(bm.backup, mutator, SQL, window.JSZip);
      bm.backup = updated;
      bm.data = await T.readFullBackup(updated, SQL);
      bm.modified = true;
      els.editorFormWrap.hidden = true;
      renderLoadedCard();
      renderOverview();
      renderEditor();
      renderArchiveInfo();
      setStatus(successMsg, "success");
    } catch (err) {
      console.error(err);
      setStatus(`Erreur : ${err.message}`, "error");
    }
  }

  function renderEditor() {
    if (!bm.data) return;
    const q = els.editorSearch.value.trim().toLowerCase();
    const rows = (bm.data.tables[bm.entity] || []).filter((r) => {
      if (!q) return true;
      return JSON.stringify(r).toLowerCase().includes(q);
    });

    if (rows.length === 0) {
      els.editorList.innerHTML = `<div class="empty-state">Aucun élément trouvé.</div>`;
      return;
    }

    const shown = rows.slice(0, 80);
    els.editorList.innerHTML =
      shown
        .map((r, idx) => {
          if (bm.entity === "Note") {
            return `
              <div class="editor-item">
                <div class="editor-item-main">
                  <div class="editor-item-title">${esc(r.Title || "(Sans titre)")}</div>
                  <p class="editor-item-body">${esc((r.Content || "").slice(0, 220))}</p>
                  <div class="editor-item-meta">${esc(r.LocationLabel)}${r.Tags ? " · #" + esc(r.Tags) : ""}</div>
                </div>
                <div class="editor-item-actions">
                  <button type="button" class="icon-btn" data-edit-idx="${idx}">Modifier</button>
                  <button type="button" class="icon-btn danger" data-del-idx="${idx}">Suppr.</button>
                </div>
              </div>`;
          }
          if (bm.entity === "InputField") {
            return `
              <div class="editor-item">
                <div class="editor-item-main">
                  <div class="editor-item-title"><code>${esc(r.TextTag)}</code> · ${esc(r.LocationLabel)}</div>
                  <p class="editor-item-body">${esc(r.Value || "(vide)")}</p>
                </div>
                <div class="editor-item-actions">
                  <button type="button" class="icon-btn" data-edit-idx="${idx}">Modifier</button>
                  <button type="button" class="icon-btn danger" data-del-idx="${idx}">Suppr.</button>
                </div>
              </div>`;
          }
          if (bm.entity === "Highlight") {
            return `
              <div class="editor-item">
                <div class="editor-item-main">
                  <div class="editor-item-title">
                    <span class="color-dot hl-c${r.ColorIndex}"></span>
                    ${esc(r.ColorName)} · ${esc(r.LocationLabel)}
                  </div>
                  <div class="editor-item-meta">${esc(r.RangesSummary || "Aucun bloc")}</div>
                </div>
                <div class="editor-item-actions">
                  <button type="button" class="icon-btn" data-edit-idx="${idx}">Couleur</button>
                  <button type="button" class="icon-btn danger" data-del-idx="${idx}">Suppr.</button>
                </div>
              </div>`;
          }
          if (bm.entity === "Bookmark") {
            return `
              <div class="editor-item">
                <div class="editor-item-main">
                  <div class="editor-item-title">Slot ${r.Slot} · ${esc(r.Title)}</div>
                  <p class="editor-item-body">${esc((r.Snippet || "").slice(0, 180))}</p>
                  <div class="editor-item-meta">${esc(r.PublicationLabel)}</div>
                </div>
                <div class="editor-item-actions">
                  <button type="button" class="icon-btn" data-edit-idx="${idx}">Modifier</button>
                  <button type="button" class="icon-btn danger" data-del-idx="${idx}">Suppr.</button>
                </div>
              </div>`;
          }
          return `
            <div class="editor-item">
              <div class="editor-item-main">
                <div class="editor-item-title">#${esc(r.Name)} <small style="color:var(--text-muted)">(type ${r.Type})</small></div>
              </div>
              <div class="editor-item-actions">
                <button type="button" class="icon-btn" data-edit-idx="${idx}">Renommer</button>
                <button type="button" class="icon-btn danger" data-del-idx="${idx}">Suppr.</button>
              </div>
            </div>`;
        })
        .join("") +
      (rows.length > 80
        ? `<div class="empty-state">Affichage des 80 premiers éléments sur ${fmtNum(rows.length)}. Utilisez le filtre ci-dessus.</div>`
        : "");

    els.editorList.querySelectorAll("[data-edit-idx]").forEach((btn) => {
      btn.addEventListener("click", () => openForm(bm.entity, shown[Number(btn.dataset.editIdx)]));
    });
    els.editorList.querySelectorAll("[data-del-idx]").forEach((btn) => {
      btn.addEventListener("click", () => deleteItem(bm.entity, shown[Number(btn.dataset.delIdx)]));
    });
  }

  function openForm(entity, item) {
    const isNew = !item;
    let html = "";

    if (entity === "Note") {
      html = `
        <h4>${isNew ? "Nouvelle note" : "Modifier la note"}</h4>
        <div class="form-grid">
          <div class="form-field full"><label>Titre</label><input id="fTitle" value="${esc(item ? item.Title : "")}" /></div>
          <div class="form-field full"><label>Contenu</label><textarea id="fContent" rows="4">${esc(item ? item.Content : "")}</textarea></div>
          ${isNew ? `<div class="form-field"><label>Publication (KeySymbol, optionnel)</label><input id="fKey" placeholder="ex. w, mwb, lff" /></div>
          <div class="form-field"><label>DocumentId (optionnel)</label><input id="fDoc" type="number" placeholder="ex. 202612001" /></div>` : ""}
        </div>`;
    } else if (entity === "InputField") {
      html = `
        <h4>${isNew ? "Nouveau champ texte" : "Modifier le champ texte"}</h4>
        <div class="form-grid">
          ${isNew ? `<div class="form-field"><label>KeySymbol</label><input id="fKey" value="mwb" /></div>
          <div class="form-field"><label>DocumentId</label><input id="fDoc" type="number" placeholder="ex. 202612001" /></div>` : ""}
          <div class="form-field"><label>TextTag</label><input id="fTag" value="${esc(item ? item.TextTag : "tt14")}" ${!isNew ? "readonly" : ""} /></div>
          <div class="form-field full"><label>Texte / Réponse</label><textarea id="fVal" rows="3">${esc(item ? item.Value : "")}</textarea></div>
        </div>`;
    } else if (entity === "Highlight") {
      const colorOpts = Object.entries(T.COLOR_MAP)
        .map(
          ([k, v]) =>
            `<option value="${k}" ${item && Number(item.ColorIndex) === Number(k) ? "selected" : ""}>${v} (${k})</option>`
        )
        .join("");
      html = `
        <h4>${isNew ? "Nouveau surlignage" : "Changer la couleur du surlignage"}</h4>
        <div class="form-grid">
          <div class="form-field"><label>Couleur</label><select id="fColor">${colorOpts}</select></div>
          ${isNew ? `
          <div class="form-field"><label>KeySymbol</label><input id="fKey" value="w" /></div>
          <div class="form-field"><label>DocumentId</label><input id="fDoc" type="number" placeholder="ex. 202612201" /></div>
          <div class="form-field"><label>Paragraphe (Identifier)</label><input id="fPara" type="number" value="1" /></div>
          <div class="form-field"><label>StartToken</label><input id="fStart" type="number" value="0" /></div>
          <div class="form-field"><label>EndToken</label><input id="fEnd" type="number" value="10" /></div>` : ""}
        </div>`;
    } else if (entity === "Bookmark") {
      html = `
        <h4>${isNew ? "Nouveau marque-page" : "Modifier le marque-page"}</h4>
        <div class="form-grid">
          <div class="form-field full"><label>Titre</label><input id="fTitle" value="${esc(item ? item.Title : "")}" /></div>
          <div class="form-field full"><label>Extrait (Snippet)</label><textarea id="fSnippet" rows="2">${esc(item ? item.Snippet : "")}</textarea></div>
        </div>`;
    } else if (entity === "Tag") {
      html = `
        <h4>${isNew ? "Nouvelle étiquette" : "Renommer l'étiquette"}</h4>
        <div class="form-grid">
          <div class="form-field full"><label>Nom</label><input id="fName" value="${esc(item ? item.Name : "")}" /></div>
        </div>`;
    }

    els.editorFormWrap.innerHTML =
      html +
      `<div class="btn-row" style="margin-top:12px;">
        <button type="button" class="btn btn-primary" id="fSave">Enregistrer</button>
        <button type="button" class="btn btn-secondary" id="fCancel">Annuler</button>
      </div>`;
    els.editorFormWrap.hidden = false;

    document.getElementById("fCancel").addEventListener("click", () => {
      els.editorFormWrap.hidden = true;
    });
    document.getElementById("fSave").addEventListener("click", async () => {
      if (entity === "Note") {
        const title = document.getElementById("fTitle").value;
        const content = document.getElementById("fContent").value;
        const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
        if (isNew) {
          const key = document.getElementById("fKey").value.trim();
          const docVal = document.getElementById("fDoc").value.trim();
          await mutateAndRefresh((db) => {
            let locId = null;
            if (key && docVal) {
              locId = T.findOrCreateLocation(db, { keySymbol: key, documentId: Number(docVal), mepsLanguage: 3, type: 0 }).locationId;
            }
            db.run(
              "INSERT INTO Note (Guid, UserMarkId, LocationId, Title, Content, LastModified, Created, BlockType, BlockIdentifier) VALUES (?, NULL, ?, ?, ?, ?, ?, 0, NULL)",
              [T.uuidv4(), locId, title, content, now, now]
            );
          }, "Note ajoutée à la sauvegarde.");
        } else {
          await mutateAndRefresh((db) => {
            db.run("UPDATE Note SET Title=?, Content=?, LastModified=? WHERE NoteId=?", [title, content, now, item.NoteId]);
          }, "Note mise à jour.");
        }
      } else if (entity === "InputField") {
        const textTag = document.getElementById("fTag").value.trim();
        const value = document.getElementById("fVal").value;
        if (isNew) {
          const key = document.getElementById("fKey").value.trim();
          const docVal = Number(document.getElementById("fDoc").value);
          if (!key || !docVal) return setStatus("Veuillez indiquer un KeySymbol et un DocumentId.", "warn");
          await mutateAndRefresh((db) => {
            const { locationId } = T.findOrCreateLocation(db, { keySymbol: key, documentId: docVal, mepsLanguage: 3, type: 0 });
            db.run("INSERT OR REPLACE INTO InputField (LocationId, TextTag, Value) VALUES (?, ?, ?)", [locationId, textTag, value]);
          }, "Champ texte enregistré.");
        } else {
          await mutateAndRefresh((db) => {
            db.run("UPDATE InputField SET Value=? WHERE LocationId=? AND TextTag=?", [value, item.LocationId, item.TextTag]);
          }, "Champ texte mis à jour.");
        }
      } else if (entity === "Highlight") {
        const color = Number(document.getElementById("fColor").value);
        if (isNew) {
          const key = document.getElementById("fKey").value.trim();
          const docVal = Number(document.getElementById("fDoc").value);
          const para = Number(document.getElementById("fPara").value);
          const st = Number(document.getElementById("fStart").value);
          const en = Number(document.getElementById("fEnd").value);
          if (!key || !docVal) return setStatus("Veuillez indiquer un KeySymbol et un DocumentId.", "warn");
          await mutateAndRefresh((db) => {
            const { locationId } = T.findOrCreateLocation(db, { keySymbol: key, documentId: docVal, mepsLanguage: 3, type: 0 });
            db.run("INSERT INTO UserMark (ColorIndex, LocationId, StyleIndex, UserMarkGuid, Version) VALUES (?, ?, 0, ?, 1)", [color, locationId, T.uuidv4()]);
            const umId = db.exec("SELECT last_insert_rowid()")[0].values[0][0];
            db.run("INSERT INTO BlockRange (BlockType, Identifier, StartToken, EndToken, UserMarkId) VALUES (1, ?, ?, ?, ?)", [para, st, en, umId]);
          }, "Surlignage ajouté.");
        } else {
          await mutateAndRefresh((db) => {
            db.run("UPDATE UserMark SET ColorIndex=? WHERE UserMarkId=?", [color, item.UserMarkId]);
          }, "Couleur du surlignage mise à jour.");
        }
      } else if (entity === "Bookmark") {
        if (isNew) return setStatus("Pour ajouter un marque-page, utilisez le JSON ou une fusion.", "warn");
        const title = document.getElementById("fTitle").value;
        const snippet = document.getElementById("fSnippet").value;
        await mutateAndRefresh((db) => {
          db.run("UPDATE Bookmark SET Title=?, Snippet=? WHERE BookmarkId=?", [title, snippet, item.BookmarkId]);
        }, "Marque-page mis à jour.");
      } else if (entity === "Tag") {
        const name = document.getElementById("fName").value.trim();
        if (!name) return;
        if (isNew) {
          await mutateAndRefresh((db) => {
            T.findOrCreateTag(db, name, 1);
          }, "Étiquette créée.");
        } else {
          await mutateAndRefresh((db) => {
            db.run("UPDATE Tag SET Name=? WHERE TagId=?", [name, item.TagId]);
          }, "Étiquette renommée.");
        }
      }
    });
  }

  async function deleteItem(entity, item) {
    if (!confirm("Supprimer cet élément de la sauvegarde active ?")) return;
    if (entity === "Note") {
      await mutateAndRefresh((db) => {
        db.run("DELETE FROM TagMap WHERE NoteId=?", [item.NoteId]);
        db.run("DELETE FROM Note WHERE NoteId=?", [item.NoteId]);
      }, "Note supprimée.");
    } else if (entity === "InputField") {
      await mutateAndRefresh((db) => {
        db.run("DELETE FROM InputField WHERE LocationId=? AND TextTag=?", [item.LocationId, item.TextTag]);
      }, "Champ texte supprimé.");
    } else if (entity === "Highlight") {
      await mutateAndRefresh((db) => {
        db.run("UPDATE Note SET UserMarkId=NULL WHERE UserMarkId=?", [item.UserMarkId]);
        db.run("DELETE FROM BlockRange WHERE UserMarkId=?", [item.UserMarkId]);
        db.run("DELETE FROM UserMark WHERE UserMarkId=?", [item.UserMarkId]);
      }, "Surlignage supprimé.");
    } else if (entity === "Bookmark") {
      await mutateAndRefresh((db) => {
        db.run("DELETE FROM Bookmark WHERE BookmarkId=?", [item.BookmarkId]);
      }, "Marque-page supprimé.");
    } else if (entity === "Tag") {
      await mutateAndRefresh((db) => {
        db.run("DELETE FROM TagMap WHERE TagId=?", [item.TagId]);
        db.run("DELETE FROM Tag WHERE TagId=?", [item.TagId]);
      }, "Étiquette supprimée.");
    }
  }

  // ============================================================
  // Meeting Prep (optimized prompts, preview & clean integration)
  // ============================================================
  const PREF_STORAGE_KEY = "jwPrepPrefs";

  function loadPrepPrefs() {
    try {
      const raw = window.localStorage && window.localStorage.getItem(PREF_STORAGE_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (p.highlightStyle && els.aiHighlightStyle) els.aiHighlightStyle.value = p.highlightStyle;
      if (p.monoColor && els.aiMonoColor) els.aiMonoColor.value = String(p.monoColor);
      if (p.answerStyle && els.aiAnswerStyle) els.aiAnswerStyle.value = p.answerStyle;
      if (typeof p.includeNotes === "boolean" && els.aiIncludeNotes) els.aiIncludeNotes.checked = p.includeNotes;
      if (typeof p.autoImageNotes === "boolean" && els.aiAutoImageNotes) els.aiAutoImageNotes.checked = p.autoImageNotes;
      if (typeof p.customTags === "string" && els.aiCustomTags) els.aiCustomTags.value = p.customTags;
    } catch (_) {
      /* ignore */
    }
  }

  function savePrepPrefs() {
    try {
      if (!window.localStorage) return;
      window.localStorage.setItem(
        PREF_STORAGE_KEY,
        JSON.stringify({
          highlightStyle: els.aiHighlightStyle ? els.aiHighlightStyle.value : "natural",
          monoColor: els.aiMonoColor ? Number(els.aiMonoColor.value) : 1,
          answerStyle: els.aiAnswerStyle ? els.aiAnswerStyle.value : "natural",
          includeNotes: els.aiIncludeNotes ? els.aiIncludeNotes.checked : true,
          autoImageNotes: els.aiAutoImageNotes ? els.aiAutoImageNotes.checked : true,
          customTags: els.aiCustomTags ? els.aiCustomTags.value : "",
        })
      );
    } catch (_) {
      /* ignore */
    }
  }

  function parseCustomTags() {
    const raw = els.aiCustomTags ? els.aiCustomTags.value : "";
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function getMonoColorOverride() {
    if (!els.aiHighlightStyle || els.aiHighlightStyle.value !== "mono") return null;
    return Number((els.aiMonoColor && els.aiMonoColor.value) || 1);
  }

  function wolArticleKey(art) {
    const loc = (art && art.location) || {};
    return `${loc.keySymbol || ""}:${loc.documentId != null ? loc.documentId : art && art.url ? art.url : ""}`;
  }

  function getPreparedDocIds() {
    const set = new Set();
    if (!bm.prepPack || !Array.isArray(bm.prepPack.items)) return set;
    for (const it of bm.prepPack.items) {
      if (it.enabled !== false && it.location && it.location.documentId != null) {
        set.add(Number(it.location.documentId));
      }
    }
    return set;
  }

  function mergeWolArticles(list) {
    let added = 0;
    for (const art of list || []) {
      if (!art || !art.location) continue;
      const isRef = T.isReferenceOnlyArticle ? T.isReferenceOnlyArticle(art) : false;
      const key = wolArticleKey(art);
      const existing = bm.wolArticles.find((a) => wolArticleKey(a) === key);
      if (existing) {
        const wasEnabled = existing.enabled !== false;
        Object.assign(existing, art, { enabled: wasEnabled, isReferenceOnly: isRef });
        continue;
      }
      bm.wolArticles.push(Object.assign({}, art, { enabled: !isRef, isReferenceOnly: isRef }));
      added++;
    }
    return added;
  }

  function renderWolArticles() {
    if (!els.aiWolArticlesList || !els.aiWolStatus) return;
    if (bm.wolArticles.length === 0) {
      els.aiWolArticlesList.innerHTML = "";
      els.aiWolStatus.textContent =
        "Aucun article récupéré pour l'instant (lancez « Scraper le mois »).";
      return;
    }
    const enabledCount = bm.wolArticles.filter((a) => a.enabled !== false).length;
    const refCount = bm.wolArticles.filter((a) => a.isReferenceOnly).length;
    const preparedDocs = getPreparedDocIds();
    els.aiWolStatus.textContent = `${bm.wolArticles.length} article(s) récupéré(s) · ${enabledCount} sélectionné(s)${
      refCount ? ` · ${refCount} page(s) de référence décochée(s)` : ""
    }.`;

    els.aiWolArticlesList.innerHTML = bm.wolArticles
      .map((art, idx) => {
        const loc = art.location || {};
        const stats = art.stats || {};
        const nParas =
          stats.paragraphs != null ? stats.paragraphs : (art.paragraphs || []).length;
        const nFields =
          stats.textFields != null ? stats.textFields : (art.textFields || []).length;
        const nImages =
          stats.images != null
            ? stats.images
            : (art.images || []).filter((im) => im && im.alt && String(im.alt).trim()).length;
        const isDone = loc.documentId != null && preparedDocs.has(Number(loc.documentId));
        return `
        <div class="wol-item">
          <label>
            <input type="checkbox" data-wol-idx="${idx}" ${art.enabled !== false ? "checked" : ""} />
            <span>
              <strong>${esc(loc.title || art.url || "Article")}${
                art.isReferenceOnly ? ' <span class="wol-badge-ref">Référence</span>' : ""
              }${isDone ? ' <span class="wol-badge-done">✓ Préparé</span>' : ""}</strong>
              <span class="wol-item-meta">${esc(art.category || "")}${art.week ? " · " + esc(art.week) : ""} · <code>${esc(loc.keySymbol || "?")}</code> doc ${esc(loc.documentId ?? "—")} · ${fmtNum(nParas)} paragraphes · ${fmtNum(nFields)} champs${nImages ? ` · ${fmtNum(nImages)} image(s)` : ""}</span>
            </span>
          </label>
          <button type="button" class="btn btn-secondary btn-sm" data-wol-remove="${idx}" title="Retirer cet article">✕</button>
        </div>`;
      })
      .join("");

    els.aiWolArticlesList.querySelectorAll("[data-wol-idx]").forEach((cb) => {
      cb.addEventListener("change", () => {
        bm.wolArticles[Number(cb.dataset.wolIdx)].enabled = cb.checked;
        updatePromptUI();
      });
    });
    els.aiWolArticlesList.querySelectorAll("[data-wol-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        bm.wolArticles.splice(Number(btn.dataset.wolRemove), 1);
        updatePromptUI();
      });
    });
  }

  function updatePromptUI() {
    const month = els.aiMonth.value || "2026-12";
    const highlightStyle = els.aiHighlightStyle ? els.aiHighlightStyle.value : "natural";
    if (els.aiMonoColorWrap) {
      els.aiMonoColorWrap.hidden = highlightStyle !== "mono";
    }
    const params = {
      month,
      mepsLanguage: Number(els.aiLang.value),
      includeMwb: els.aiIncMwb.checked,
      includeW: els.aiIncW.checked,
      includeLff: els.aiIncLff.checked,
      highlightStyle,
      monoColor: els.aiMonoColor ? Number(els.aiMonoColor.value) : 1,
      answerStyle: els.aiAnswerStyle ? els.aiAnswerStyle.value : "natural",
      includeNotes: els.aiIncludeNotes ? els.aiIncludeNotes.checked : true,
    };
    const typeAllowed = (art) => {
      const ks = String((art.location && art.location.keySymbol) || "");
      if (ks === "mwb") return els.aiIncMwb.checked;
      if (ks === "w") return els.aiIncW.checked;
      return els.aiIncLff.checked;
    };

    const wolByType = bm.wolArticles.filter((a) => a.enabled !== false && typeAllowed(a));
    const uniqueWeeks = [];
    for (const a of wolByType) {
      if (a.week && !uniqueWeeks.includes(a.week)) uniqueWeeks.push(a.week);
    }

    if (bm.selectedWeek !== "all" && !uniqueWeeks.includes(bm.selectedWeek)) {
      bm.selectedWeek = "all";
    }

    if (uniqueWeeks.length > 0) {
      els.aiWeeksList.innerHTML =
        `<button type="button" class="week-chip selectable ${bm.selectedWeek === "all" ? "active" : ""}" data-week-scope="all">Mois complet (${wolByType.length})</button>` +
        uniqueWeeks
          .map((w) => {
            const cnt = wolByType.filter((a) => a.week === w).length;
            const shortLbl = w.replace(/^Semaine\s+/i, "Sem. ");
            return `<button type="button" class="week-chip selectable ${bm.selectedWeek === w ? "active" : ""}" data-week-scope="${esc(w)}">${esc(shortLbl)} (${cnt})</button>`;
          })
          .join("");
      els.aiWeeksList.querySelectorAll("[data-week-scope]").forEach((btn) => {
        btn.addEventListener("click", () => {
          bm.selectedWeek = btn.dataset.weekScope;
          updatePromptUI();
        });
      });
    } else {
      const weeks = T.getWeeksOfMonth(month);
      els.aiWeeksList.innerHTML = weeks
        .map((w) => `<span class="week-chip">${esc(w.label)}</span>`)
        .join("");
    }

    const enabledArticles =
      bm.selectedWeek === "all"
        ? wolByType
        : wolByType.filter((a) => a.week === bm.selectedWeek);

    const promptText =
      enabledArticles.length > 0
        ? T.generateDetailedPromptFromWol(enabledArticles, params)
        : T.generateMonthPrepPrompt(params);
    els.aiPromptOutput.value = promptText;

    if (els.aiTokenEstimate) {
      const tokens = T.estimateTokens(promptText);
      const nFields = enabledArticles.reduce(
        (s, a) => s + ((a.textFields && a.textFields.length) || 0),
        0
      );
      if (enabledArticles.length > 0) {
        els.aiTokenEstimate.textContent = `~${fmtNum(tokens)} tokens · ${enabledArticles.length} art. · ${nFields} champs${
          tokens > 20000 ? " (privilégiez une semaine)" : ""
        }`;
      } else {
        els.aiTokenEstimate.textContent = `~${fmtNum(tokens)} tokens`;
      }
      els.aiTokenEstimate.classList.toggle("warn", tokens > 20000);
    }

    renderWolArticles();
  }

  function wolFetchHint() {
    if (window.WolScraper && window.WolScraper.isCapacitorNative()) return "";
    return "Sur un site statique (GitHub Pages), le navigateur bloque les requêtes directes vers wol.jw.org (CORS) : utilisez l'app Android (HTTP natif), les données pré-générées du mois (data/wol/…) ou un relais CORS (localStorage « jwWolProxy »). En local : « python server.py » puis http://127.0.0.1:8765/.";
  }

  function requireWolScraper() {
    if (!window.WolScraper) {
      throw new Error("Scraper WOL non chargé (wol-scraper.js manquant).");
    }
    return window.WolScraper;
  }

  if (els.aiBtnFetchWol) {
    els.aiBtnFetchWol.addEventListener("click", async () => {
      const month = els.aiMonth.value || "2026-12";
      const lang = els.aiLang.value || "3";
      els.aiBtnFetchWol.disabled = true;
      els.aiWolStatus.textContent = "Récupération des articles sur wol.jw.org…";
      try {
        const scraper = requireWolScraper();
        const data = await scraper.scrapeMonth(month, lang, {
          onProgress: (info) => {
            if (info && info.phase === "week") {
              els.aiWolStatus.textContent = `Scraping WOL : semaine ${info.week}…`;
            } else if (info && info.phase === "article") {
              els.aiWolStatus.textContent = `Scraping WOL : ${info.title || "article"}…`;
            }
          },
        });
        const found = Array.isArray(data.articles) ? data.articles : [];
        const added = mergeWolArticles(found);
        updatePromptUI();
        if (bm.prepPack) refreshPrepPreview();
        const errCount = Array.isArray(data.errors) ? data.errors.length : 0;
        const sourceLabel = data.source === "static" ? "données pré-générées" : "en direct";
        els.aiWolStatus.textContent = `${found.length} article(s) trouvé(s) pour ${month} (${sourceLabel}) · ${added} ajouté(s)${
          errCount ? ` · ${errCount} erreur(s) de scraping` : ""
        }.`;
        setStatus(
          `WOL : ${found.length} article(s) récupéré(s) pour ${month} (${added} nouveau(x), ${sourceLabel}).`,
          "success"
        );
      } catch (err) {
        renderWolArticles();
        const msg = `${err.message}${wolFetchHint() ? " " + wolFetchHint() : ""}`;
        els.aiWolStatus.textContent = `Scraping impossible : ${msg}`;
        setStatus(`Scraping WOL impossible : ${err.message}`, "error");
      } finally {
        els.aiBtnFetchWol.disabled = false;
      }
    });
  }

  if (els.aiBtnAddWolUrl) {
    els.aiBtnAddWolUrl.addEventListener("click", async () => {
      const url = (els.aiWolUrl.value || "").trim();
      if (!url) return;
      if (!/^https:\/\/wol\.jw\.org\//i.test(url)) {
        setStatus("URL refusée : utilisez uniquement une adresse https://wol.jw.org/…", "warn");
        return;
      }
      const lang = els.aiLang.value || "3";
      els.aiBtnAddWolUrl.disabled = true;
      els.aiWolStatus.textContent = "Récupération de l'article…";
      try {
        const scraper = requireWolScraper();
        const data = await scraper.fetchArticle(url, lang);
        if (!data || !data.location || data.location.documentId == null) {
          throw new Error("Page WOL non reconnue (identifiant de document introuvable).");
        }
        const added = mergeWolArticles([data]);
        updatePromptUI();
        if (bm.prepPack) refreshPrepPreview();
        els.aiWolStatus.textContent = added
          ? `Article ajouté : ${(data.location && data.location.title) || url}`
          : "Cet article est déjà dans la liste (données actualisées).";
        if (added) els.aiWolUrl.value = "";
      } catch (err) {
        renderWolArticles();
        const msg = `${err.message}${wolFetchHint() ? " " + wolFetchHint() : ""}`;
        els.aiWolStatus.textContent = `Ajout impossible : ${msg}`;
        setStatus(`Ajout WOL impossible : ${err.message}`, "error");
      } finally {
        els.aiBtnAddWolUrl.disabled = false;
      }
    });
  }

  [
    els.aiMonth,
    els.aiLang,
    els.aiIncMwb,
    els.aiIncW,
    els.aiIncLff,
    els.aiHighlightStyle,
    els.aiMonoColor,
    els.aiAnswerStyle,
    els.aiIncludeNotes,
  ]
    .filter(Boolean)
    .forEach((el) => {
      el.addEventListener("change", () => {
        savePrepPrefs();
        updatePromptUI();
        if (bm.prepPack && (el === els.aiHighlightStyle || el === els.aiMonoColor)) {
          refreshPrepPreview();
        }
      });
    });

  if (els.aiAutoImageNotes) {
    els.aiAutoImageNotes.addEventListener("change", () => {
      savePrepPrefs();
      if (bm.prepPack) refreshPrepPreview();
    });
  }
  if (els.aiCustomTags) {
    els.aiCustomTags.addEventListener("input", savePrepPrefs);
  }

  els.aiBtnCopyPrompt.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(els.aiPromptOutput.value);
      setStatus("Prompt copié dans le presse-papiers.", "success");
    } catch (_) {
      els.aiPromptOutput.select();
      document.execCommand("copy");
      setStatus("Prompt copié.", "success");
    }
  });

  els.aiBtnLoadSample.addEventListener("click", () => {
    const sample = T.buildSampleMonthPrep(
      els.aiMonth.value || "2026-12",
      Number(els.aiLang.value),
      bm.wolArticles
    );
    els.aiJsonInput.value = JSON.stringify(sample, null, 2);
    parseAndRenderPack(false);
  });

  els.aiBtnImportFile.addEventListener("click", () => els.aiJsonFile.click());
  els.aiJsonFile.addEventListener("change", async () => {
    const f = els.aiJsonFile.files && els.aiJsonFile.files[0];
    if (!f) return;
    els.aiJsonInput.value = await f.text();
    parseAndRenderPack(false);
  });

  els.aiBtnParsePack.addEventListener("click", () => parseAndRenderPack(false));
  if (els.aiBtnAppendPack) {
    els.aiBtnAppendPack.addEventListener("click", () => parseAndRenderPack(true));
  }

  function refreshPrepPreview() {
    if (!bm.prepPack) return;
    bm.prepPreview = T.previewPrepPack(bm.prepPack, {
      wolArticles: bm.wolArticles,
      monoColorOverride: getMonoColorOverride(),
      autoImageNotes: els.aiAutoImageNotes ? els.aiAutoImageNotes.checked : true,
    });
    renderPrepPreview();
    renderWolArticles();
  }

  function parseAndRenderPack(appendMode) {
    try {
      const incoming = T.parsePrepPack(els.aiJsonInput.value, bm.wolArticles);
      bm.prepPack =
        appendMode && bm.prepPack ? T.mergePrepPacks(bm.prepPack, incoming) : incoming;
      if (els.aiBtnAppendPack) els.aiBtnAppendPack.hidden = false;
      refreshPrepPreview();
      els.aiPreviewWrap.hidden = false;
      const t = bm.prepPreview.totals;
      setStatus(
        `Pack validé (${bm.prepPack.items.length} article(s)) : ${t.resolved} surlignage(s) résolu(s), ${t.fieldsTotal}/${t.fieldsExpected} champ(s)${
          t.sanitizedCount ? ` · ${t.sanitizedCount} mention(s) IA nettoyée(s)` : ""
        }.`,
        t.unresolved > 0 || t.fieldsMissing > 0 ? "warn" : "success"
      );
    } catch (err) {
      setStatus(err.message, "error");
    }
  }

  function renderPrepPreview() {
    const preview = bm.prepPreview;
    const pack = bm.prepPack;
    if (!preview || !pack) return;
    const t = preview.totals;

    els.aiPreviewSummary.textContent = `${t.enabledItems}/${pack.items.length} article(s) sélectionné(s) · ${t.resolved} surlignage(s) prêt(s) · ${t.fieldsTotal}${
      t.fieldsExpected ? "/" + t.fieldsExpected : ""
    } champ(s) texte · ${t.notesTotal} note(s)${
      t.imageNotesTotal ? ` + ${t.imageNotesTotal} Image` : ""
    }`;

    if (els.aiPreviewBadges) {
      const badges = [];
      badges.push(`<span class="clean-badge">Aucune mention IA${t.sanitizedCount ? ` (${t.sanitizedCount} nettoyée${t.sanitizedCount > 1 ? "s" : ""})` : ""}</span>`);
      if (t.repaired) badges.push(`<span class="tag-chip tag-both">${t.repaired} paragraphe(s) corrigé(s)</span>`);
      if (t.sentenceFallback) badges.push(`<span class="tag-chip tag-a">${t.sentenceFallback} phrase(s) rapprochée(s)</span>`);
      if (t.skippedTitle) badges.push(`<span class="tag-chip warn-chip">${t.skippedTitle} titre/question ignoré(s)</span>`);
      if (t.overlapSkipped) badges.push(`<span class="tag-chip warn-chip">${t.overlapSkipped} chevauchement(s) évité(s)</span>`);
      if (t.unresolved) badges.push(`<span class="tag-chip err-chip">${t.unresolved} citation(s) introuvable(s)</span>`);
      if (t.fieldsMissing) badges.push(`<span class="tag-chip warn-chip">${t.fieldsMissing} champ(s) manquant(s)</span>`);
      els.aiPreviewBadges.innerHTML = badges.join("");
    }

    els.aiPreviewList.innerHTML = preview.items
      .map((item, idx) => {
        const okHl = item.highlights.filter(
          (h) => h.status === "resolved" || h.status === "repaired" || h.status === "sentence"
        );
        const badHl = item.highlights.filter(
          (h) => h.status === "unresolved" || h.status === "skipped-title" || h.status === "overlap-skipped"
        );

        const hlRows = item.highlights
          .map((h) => {
            if (h.status === "resolved" || h.status === "repaired" || h.status === "sentence") {
              const note =
                h.status === "repaired"
                  ? " · reciblé"
                  : h.status === "sentence"
                  ? " · phrase"
                  : "";
              return `<div class="hl-preview-row">
                <span class="color-dot hl-c${h.colorIndex}"></span>
                <span class="hl-pid">¶${h.identifier}${note}</span>
                <span class="hl-snippet hl-bg${h.colorIndex}">${esc(h.matchedText)}</span>
              </div>`;
            }
            const label =
              h.status === "skipped-title"
                ? "Titre/question ignoré"
                : h.status === "overlap-skipped"
                ? "Chevauchement évité"
                : "Introuvable";
            return `<div class="hl-preview-row hl-row-warn">
              <span class="hl-pid">¶${esc(h.identifier)}</span>
              <span><strong>${label}</strong>${h.quote ? ` — ${esc(h.quote.slice(0, 90))}` : ""}</span>
            </div>`;
          })
          .join("");

        const fieldRows = item.inputFields
          .map(
            (f) => `<div class="field-preview-row">
              <code>${esc(f.textTag)}</code>
              <div>
                ${f.question ? `<div class="field-q">${esc(f.question.slice(0, 140))}</div>` : ""}
                <div class="field-v">${esc(f.value)}</div>
              </div>
            </div>`
          )
          .join("");

        const missingBox = item.missingFields.length
          ? `<div class="missing-fields-box">
              <strong>Champs manquants (${item.missingFields.length}) :</strong>
              ${item.missingFields
                .map((m) => `<div><code>${esc(m.textTag)}</code> ${esc(m.question.slice(0, 120))}</div>`)
                .join("")}
            </div>`
          : "";

        const noteRows = item.notes
          .map(
            (n) => `<div class="field-preview-row">
              <code>¶${n.blockIdentifier ?? "—"}</code>
              <div><strong>${esc(n.title || "Note")}</strong> — ${esc(n.content)}</div>
            </div>`
          )
          .join("");

        return `
        <div class="ai-item-card">
          <div class="ai-item-head">
            <label>
              <input type="checkbox" data-pack-idx="${idx}" ${item.enabled ? "checked" : ""} />
              <span>${esc(item.category)} — ${esc(item.title)}</span>
            </label>
            <div class="ai-item-badges">
              <span class="week-chip">${esc(item.week)}</span>
              <span class="tag-chip tag-a">${okHl.length} surlignage(s)${badHl.length ? ` (${badHl.length} ignoré/err.)` : ""}</span>
              <span class="tag-chip ${item.missingFields.length ? "warn-chip" : "tag-b"}">${item.inputFields.length}${
                item.inputFields.length + item.missingFields.length > item.inputFields.length
                  ? "/" + (item.inputFields.length + item.missingFields.length)
                  : ""
              } champ(s)</span>
              <span class="tag-chip tag-both">${item.notes.length}${item.imageNotesCount ? `+${item.imageNotesCount} img` : ""} note(s)</span>
            </div>
          </div>
          <details class="ai-item-expand">
            <summary><code>${esc(item.keySymbol)} · doc ${esc(item.docId ?? "—")}</code> — Voir les extraits surlignés et réponses</summary>
            ${hlRows ? `<div class="preview-subhead">Surlignages</div><div class="hl-preview-list">${hlRows}</div>` : ""}
            ${fieldRows ? `<div class="preview-subhead">Réponses (${item.inputFields.length})</div>${fieldRows}` : ""}
            ${missingBox}
            ${noteRows ? `<div class="preview-subhead">Notes (${item.notes.length})</div>${noteRows}` : ""}
          </details>
        </div>`;
      })
      .join("");

    els.aiPreviewList.querySelectorAll("[data-pack-idx]").forEach((cb) => {
      cb.addEventListener("change", () => {
        pack.items[Number(cb.dataset.packIdx)].enabled = cb.checked;
        refreshPrepPreview();
      });
    });
  }

  els.aiBtnApplyPack.addEventListener("click", async () => {
    if (!bm.backup) return setStatus("Chargez d'abord une sauvegarde .jwlibrary.", "warn");
    if (!bm.prepPack) return setStatus("Analysez d'abord un JSON de préparation.", "warn");

    try {
      const SQL = await getSql();
      const { backup: updated, summary } = await T.applyPrepPack(
        bm.backup,
        bm.prepPack,
        {
          overwriteInputFields: els.aiOverwriteInputs.checked,
          autoImageNotes: els.aiAutoImageNotes ? els.aiAutoImageNotes.checked : true,
          customTags: parseCustomTags(),
          addDefaultTags: false,
          monoColorOverride: getMonoColorOverride(),
          wolArticles: bm.wolArticles,
        },
        SQL,
        window.JSZip
      );
      bm.backup = updated;
      bm.data = await T.readFullBackup(updated, SQL);
      bm.modified = true;
      renderLoadedCard();
      renderOverview();
      renderEditor();
      renderArchiveInfo();

      const hlParts = [`${summary.highlightsSkipped} doublon(s)/chevauchement(s) évité(s)`];
      if (summary.quotesResolved) hlParts.push(`${summary.quotesResolved} citation(s) résolue(s)`);
      if (summary.highlightsRepaired) hlParts.push(`${summary.highlightsRepaired} paragraphe(s) corrigé(s)`);
      if (summary.highlightsSentence) hlParts.push(`${summary.highlightsSentence} phrase(s) rapprochée(s)`);
      if (summary.highlightsOnTitleOrQuestion) hlParts.push(`${summary.highlightsOnTitleOrQuestion} titre(s)/question(s) ignoré(s)`);
      if (summary.highlightsUnresolved) hlParts.push(`${summary.highlightsUnresolved} introuvable(s)`);

      const noteParts = [`+${summary.notesAdded} note(s)`];
      if (summary.imageNotesAdded) noteParts.push(`dont ${summary.imageNotesAdded} Image`);
      if (summary.sanitizedCount) noteParts.push(`${summary.sanitizedCount} mention(s) IA nettoyée(s)`);

      const statusMsg = `Préparation intégrée ! +${summary.highlightsAdded} surlignage(s) (${hlParts.join(", ")}), +${summary.inputFieldsAdded} champ(s) (${summary.inputFieldsUpdated} mis à jour), ${noteParts.join(" · ")}, +${summary.locationsCreated} emplacement(s). Cliquez sur « Exporter .jwlibrary ».`;
      setStatus(statusMsg, summary.highlightsUnresolved ? "warn" : "success");
      if (summary.unresolved && summary.unresolved.length > 0) {
        console.warn("Surlignages non intégrés :", summary.unresolved);
      }
    } catch (err) {
      console.error(err);
      setStatus(`Erreur pendant l'intégration : ${err.message}`, "error");
    }
  });

  loadPrepPrefs();
  updatePromptUI();
})();
