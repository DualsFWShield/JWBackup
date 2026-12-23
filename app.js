(function () {
  "use strict";

  const EXAMPLE_FILES = {
    A: "UserdataBackup_2026-12-19_Google_Pixel_10_Pro.jwlibrary",
    B: "UserdataBackup_2026-12-19_Nothing_A024.jwlibrary",
  };

  let sqlPromise = null;
  const state = {
    A: null,
    B: null,
    result: null,
    activeConflictCategory: "all",
  };

  const els = {
    dropA: document.getElementById("dropA"),
    dropB: document.getElementById("dropB"),
    fileA: document.getElementById("fileA"),
    fileB: document.getElementById("fileB"),
    btnSwap: document.getElementById("btnSwap"),
    btnLoadExamples: document.getElementById("btnLoadExamples"),
    btnAnalyze: document.getElementById("btnAnalyze"),
    btnDownload: document.getElementById("btnDownload"),
    statusBanner: document.getElementById("statusBanner"),
    optNoteConflict: document.getElementById("optNoteConflict"),
    optBookmarkConflict: document.getElementById("optBookmarkConflict"),
    optInputFieldConflict: document.getElementById("optInputFieldConflict"),
    optSemanticNotes: document.getElementById("optSemanticNotes"),
    optSemanticHighlights: document.getElementById("optSemanticHighlights"),
    optTrimTags: document.getElementById("optTrimTags"),
    optOutputName: document.getElementById("optOutputName"),
    resultSection: document.getElementById("resultSection"),
    resultSummaryText: document.getElementById("resultSummaryText"),
    kpiGrid: document.getElementById("kpiGrid"),
    summaryTableBody: document.getElementById("summaryTableBody"),
    conflictCountBadge: document.getElementById("conflictCountBadge"),
    conflictFilters: document.getElementById("conflictFilters"),
    conflictList: document.getElementById("conflictList"),
    noteSearch: document.getElementById("noteSearch"),
    noteSourceFilter: document.getElementById("noteSourceFilter"),
    notesPreviewList: document.getElementById("notesPreviewList"),
    tagsPreviewList: document.getElementById("tagsPreviewList"),
  };

  function getSql() {
    if (!sqlPromise) {
      sqlPromise = window.initSqlJs({
        locateFile: (file) => `vendor/${file}`,
      });
    }
    return sqlPromise;
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString("fr-FR");
  }

  function formatBytes(bytes) {
    if (!bytes) return "0 o";
    if (bytes < 1024) return `${bytes} o`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
  }

  function formatDate(iso) {
    if (!iso) return "Date inconnue";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("fr-FR", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  }

  function showStatus(msg, type = "info") {
    els.statusBanner.textContent = msg;
    els.statusBanner.className = `status-banner ${type}`;
    els.statusBanner.hidden = false;
  }

  function hideStatus() {
    els.statusBanner.hidden = true;
  }

  function setDefaultOutputName() {
    const today = new Date().toISOString().slice(0, 10);
    els.optOutputName.value = `UserdataBackup_${today}_Merged.jwlibrary`;
  }

  function renderSlot(slot) {
    const drop = slot === "A" ? els.dropA : els.dropB;
    const emptyEl = drop.querySelector(".drop-empty");
    const loadedEl = drop.querySelector(".drop-loaded");
    const data = state[slot];

    if (!data) {
      drop.classList.remove("loaded");
      emptyEl.hidden = false;
      loadedEl.hidden = true;
      loadedEl.innerHTML = "";
      return;
    }

    drop.classList.add("loaded");
    emptyEl.hidden = true;
    loadedEl.hidden = false;

    const pillClass = slot === "A" ? "slot-a" : "slot-b";
    const pillLabel =
      slot === "A" ? "Sauvegarde A (principale)" : "Sauvegarde B (à fusionner)";

    loadedEl.innerHTML = `
      <div class="loaded-top">
        <span class="slot-pill ${pillClass}">${pillLabel}</span>
        <div class="loaded-actions">
          <button type="button" class="icon-btn" data-replace="${slot}">Remplacer</button>
          <button type="button" class="icon-btn danger" data-clear="${slot}">Retirer</button>
        </div>
      </div>
      <p class="loaded-device">${escapeHtml(data.deviceName)}</p>
      <p class="loaded-file">${escapeHtml(data.fileName)} · ${formatBytes(data.size)}</p>
      <div class="loaded-meta">
        <div class="mini-stat"><strong>${formatNumber(data.counts.Note)}</strong><span>Notes</span></div>
        <div class="mini-stat"><strong>${formatNumber(data.counts.UserMark)}</strong><span>Surlignages</span></div>
        <div class="mini-stat"><strong>${formatNumber(data.counts.Bookmark)}</strong><span>Marque-pages</span></div>
        <div class="mini-stat"><strong>${formatNumber(data.counts.Tag)}</strong><span>Étiquettes</span></div>
        <div class="mini-stat"><strong>${formatNumber(data.counts.InputField)}</strong><span>Champs</span></div>
        <div class="mini-stat"><strong>${formatNumber(data.counts.Location)}</strong><span>Emplacements</span></div>
      </div>
      <div class="loaded-foot">
        <span>Modifiée : ${escapeHtml(formatDate(data.lastModified))}</span>
        <span>Schéma v${escapeHtml(data.schemaVersion)}</span>
      </div>
    `;

    loadedEl.querySelector(`[data-replace="${slot}"]`).addEventListener("click", (e) => {
      e.stopPropagation();
      (slot === "A" ? els.fileA : els.fileB).click();
    });
    loadedEl.querySelector(`[data-clear="${slot}"]`).addEventListener("click", (e) => {
      e.stopPropagation();
      state[slot] = null;
      state.result = null;
      els.resultSection.hidden = true;
      (slot === "A" ? els.fileA : els.fileB).value = "";
      renderSlot(slot);
      updateControls();
    });
  }

  function updateControls() {
    els.btnAnalyze.disabled = !(state.A && state.B);
    els.btnSwap.disabled = !(state.A || state.B);
  }

  async function loadBufferIntoSlot(slot, buffer, fileName) {
    try {
      showStatus(`Lecture de "${fileName}"…`, "info");
      const SQL = await getSql();
      const backup = await window.JWMerger.inspectBackup(
        buffer,
        fileName,
        SQL,
        window.JSZip
      );
      state[slot] = backup;
      renderSlot(slot);
      updateControls();

      if (state.A && state.B) {
        if (state.A.schemaVersion !== state.B.schemaVersion) {
          showStatus(
            `Attention : versions de schéma différentes (A: v${state.A.schemaVersion}, B: v${state.B.schemaVersion}). La fusion utilisera la structure de A.`,
            "warn"
          );
        } else {
          showStatus(
            "Les deux sauvegardes sont prêtes. Analyse de la fusion en cours…",
            "success"
          );
        }
        await runMerge();
      } else {
        showStatus(`Sauvegarde ${slot} chargée (${backup.deviceName}). Sélectionnez maintenant l'autre sauvegarde.`, "success");
      }
    } catch (err) {
      console.error(err);
      showStatus(err.message || "Erreur lors de la lecture du fichier .jwlibrary.", "error");
    }
  }

  async function handleFileSelect(slot, file) {
    if (!file) return;
    const buffer = await file.arrayBuffer();
    await loadBufferIntoSlot(slot, buffer, file.name);
  }

  // Dans l'app Android (Capacitor/WebView), un attribut accept=".jwlibrary,.zip" est traduit en
  // types MIME par le système : .jwlibrary n'ayant pas de MIME connu, seuls les .zip restent
  // sélectionnables et l'import des sauvegardes est bloqué. On n'applique donc le filtre
  // d'extension que dans un navigateur web classique ; le contenu est validé à la lecture.
  const WEB_FILE_ACCEPT = {
    fileA: ".jwlibrary,.zip",
    fileB: ".jwlibrary,.zip",
    bmFileInput: ".jwlibrary,.zip",
    aiJsonFile: ".json,.txt",
  };

  function isCapacitorNative() {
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

  function applyWebFileAcceptFilters() {
    if (isCapacitorNative()) return;
    Object.keys(WEB_FILE_ACCEPT).forEach((id) => {
      const input = document.getElementById(id);
      if (input) input.setAttribute("accept", WEB_FILE_ACCEPT[id]);
    });
  }

  function bindDropZone(dropEl, fileInput, slot) {
    dropEl.addEventListener("click", (e) => {
      if (state[slot]) return;
      if (e.target.closest("button")) return;
      fileInput.click();
    });
    dropEl.addEventListener("keydown", (e) => {
      if (!state[slot] && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files[0]) {
        handleFileSelect(slot, fileInput.files[0]);
      }
    });

    ["dragenter", "dragover"].forEach((evt) => {
      dropEl.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropEl.classList.add("dragover");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      dropEl.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropEl.classList.remove("dragover");
      });
    });
    dropEl.addEventListener("drop", (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files[0]) {
        handleFileSelect(slot, files[0]);
      }
    });
  }

  function getOptions() {
    return {
      noteConflict: els.optNoteConflict.value,
      bookmarkConflict: els.optBookmarkConflict.value,
      inputFieldConflict: els.optInputFieldConflict.value,
      semanticNotes: els.optSemanticNotes.checked,
      semanticHighlights: els.optSemanticHighlights.checked,
      trimTags: els.optTrimTags.checked,
      outputName: els.optOutputName.value.trim() || "UserdataBackup_Merged.jwlibrary",
    };
  }

  async function runMerge() {
    if (!state.A || !state.B) return;
    els.btnAnalyze.disabled = true;
    const prevLabel = els.btnAnalyze.textContent;
    els.btnAnalyze.textContent = "Fusion en cours…";

    try {
      const SQL = await getSql();
      const t0 = performance.now();
      const result = await window.JWMerger.mergeBackups(
        state.A,
        state.B,
        getOptions(),
        SQL,
        window.JSZip
      );
      const elapsed = Math.round(performance.now() - t0);
      state.result = result;
      state.activeConflictCategory = "all";
      renderResult(result, elapsed);
      els.resultSection.hidden = false;
      showStatus(
        `Fusion prête en ${elapsed} ms · intégrité SQLite vérifiée (ok) · taille : ${formatBytes(result.zipBytes.byteLength)}.`,
        "success"
      );
      els.resultSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      console.error(err);
      showStatus(`Erreur pendant la fusion : ${err.message}`, "error");
    } finally {
      els.btnAnalyze.disabled = !(state.A && state.B);
      els.btnAnalyze.textContent = prevLabel;
    }
  }

  function renderResult(result, elapsedMs) {
    const sm = result.statsMap;
    const totalDuplicatesAvoided = result.stats.reduce((acc, s) => acc + s.skipped, 0);

    els.resultSummaryText.textContent = `Fichier prêt : ${result.fileName} (${formatBytes(
      result.zipBytes.byteLength
    )}) · SHA-256 : ${result.dbHash.slice(0, 12)}… · calculé en ${elapsedMs} ms`;

    els.kpiGrid.innerHTML = `
      <div class="kpi">
        <div class="kpi-value">${formatNumber(sm.Note.final)}</div>
        <div class="kpi-label">Notes au total (+${formatNumber(sm.Note.added)} de B)</div>
      </div>
      <div class="kpi">
        <div class="kpi-value">${formatNumber(sm.UserMark.final)}</div>
        <div class="kpi-label">Surlignages (+${formatNumber(sm.UserMark.added)} de B)</div>
      </div>
      <div class="kpi kpi-accent">
        <div class="kpi-value">${formatNumber(sm.Bookmark.final)}</div>
        <div class="kpi-label">Marque-pages (+${formatNumber(sm.Bookmark.added)} de B)</div>
      </div>
      <div class="kpi kpi-warn">
        <div class="kpi-value">${formatNumber(totalDuplicatesAvoided)}</div>
        <div class="kpi-label">Doublons évités au total</div>
      </div>
    `;

    els.summaryTableBody.innerHTML = result.stats
      .map(
        (s) => `
        <tr>
          <td><strong>${escapeHtml(s.label)}</strong></td>
          <td class="num">${formatNumber(s.a)}</td>
          <td class="num">${formatNumber(s.b)}</td>
          <td class="num ${s.added > 0 ? "added-val" : ""}">${s.added > 0 ? "+" : ""}${formatNumber(s.added)}</td>
          <td class="num ${s.skipped > 0 ? "dup-val" : ""}">${formatNumber(s.skipped)}</td>
          <td class="num"><strong>${formatNumber(s.final)}</strong></td>
        </tr>
      `
      )
      .join("");

    els.conflictCountBadge.textContent = formatNumber(result.conflicts.length);
    renderConflicts();
    renderNotesPreview();
    renderTagsPreview();
  }

  function renderConflicts() {
    if (!state.result) return;
    const conflicts = state.result.conflicts;
    const categories = [
      { id: "all", label: "Tous" },
      { id: "note", label: "Notes" },
      { id: "highlight", label: "Surlignages" },
      { id: "bookmark", label: "Marque-pages" },
      { id: "inputfield", label: "Champs de saisie" },
      { id: "tag", label: "Étiquettes" },
    ];

    const countsByCat = { all: conflicts.length };
    for (const c of conflicts) {
      countsByCat[c.category] = (countsByCat[c.category] || 0) + 1;
    }

    els.conflictFilters.innerHTML = categories
      .filter((c) => c.id === "all" || countsByCat[c.id] > 0)
      .map(
        (c) => `
        <button type="button" class="filter-pill ${
          state.activeConflictCategory === c.id ? "active" : ""
        }" data-cat="${c.id}">
          ${escapeHtml(c.label)} (${countsByCat[c.id] || 0})
        </button>
      `
      )
      .join("");

    els.conflictFilters.querySelectorAll(".filter-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeConflictCategory = btn.dataset.cat;
        renderConflicts();
      });
    });

    const filtered =
      state.activeConflictCategory === "all"
        ? conflicts
        : conflicts.filter((c) => c.category === state.activeConflictCategory);

    if (filtered.length === 0) {
      els.conflictList.innerHTML = `<div class="empty-state">Aucun conflit ou doublon notable dans cette catégorie.</div>`;
      return;
    }

    els.conflictList.innerHTML = filtered
      .slice(0, 150)
      .map(
        (c) => `
        <div class="conflict-item">
          <div class="conflict-top">
            <span class="conflict-kind">${escapeHtml(c.label)}</span>
            <span class="conflict-action">${escapeHtml(c.action)}</span>
          </div>
          <p class="conflict-detail">${escapeHtml(c.detail)}</p>
          <div class="conflict-compare">
            <div class="conflict-side"><strong>Sauvegarde A</strong>${escapeHtml(c.sideA)}</div>
            <div class="conflict-side"><strong>Sauvegarde B</strong>${escapeHtml(c.sideB)}</div>
          </div>
        </div>
      `
      )
      .join("");
  }

  function renderNotesPreview() {
    if (!state.result) return;
    const q = els.noteSearch.value.trim().toLowerCase();
    const src = els.noteSourceFilter.value;

    let list = state.result.notesPreview;
    if (src !== "all") {
      list = list.filter((n) => n.source === src);
    }
    if (q) {
      list = list.filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.content.toLowerCase().includes(q) ||
          n.locationLabel.toLowerCase().includes(q)
      );
    }

    if (list.length === 0) {
      els.notesPreviewList.innerHTML = `<div class="empty-state">Aucune note ne correspond à votre recherche.</div>`;
      return;
    }

    const shown = list.slice(0, 80);
    els.notesPreviewList.innerHTML =
      shown
        .map(
          (n) => `
          <div class="note-row">
            <div class="note-row-head">
              <span class="note-row-title">${escapeHtml(n.title || "(Sans titre)")}</span>
              <span class="slot-pill ${n.source === "A" ? "slot-a" : "slot-b"}">Source ${n.source}</span>
            </div>
            <p class="note-row-content">${escapeHtml(
              n.content.length > 260 ? n.content.slice(0, 260) + "…" : n.content || "(Contenu vide)"
            )}</p>
            <div class="note-row-meta">${escapeHtml(n.locationLabel)} · ${escapeHtml(
              formatDate(n.lastModified)
            )}</div>
          </div>
        `
        )
        .join("") +
      (list.length > 80
        ? `<div class="empty-state">Affichage des 80 premières notes sur ${formatNumber(list.length)}. Utilisez la recherche pour filtrer.</div>`
        : "");
  }

  function renderTagsPreview() {
    if (!state.result) return;
    if (state.result.tagsPreview.length === 0) {
      els.tagsPreviewList.innerHTML = `<div class="empty-state">Aucune étiquette trouvée.</div>`;
      return;
    }
    els.tagsPreviewList.innerHTML = state.result.tagsPreview
      .map((t) => {
        const cls =
          t.origin === "both" ? "tag-both" : t.origin === "A" ? "tag-a" : "tag-b";
        return `<span class="tag-chip ${cls}">${escapeHtml(t.name)} <small>${formatNumber(
          t.count
        )}</small></span>`;
      })
      .join("");
  }

  async function downloadMerged() {
    if (!state.result) return;
    const blob = new Blob([state.result.zipBytes], {
      type: "application/zip",
    });
    if (window.JWBackupSaveFile) {
      try {
        const nativeResult = await window.JWBackupSaveFile(blob, state.result.fileName);
        if (nativeResult) {
          const where =
            nativeResult.mode === "share"
              ? "partage Android"
              : "Téléchargements/DFWJWBackup";
          showStatus(`Sauvegarde fusionnée enregistrée (${where}) : ${state.result.fileName}`, "success");
          return;
        }
      } catch (err) {
        console.warn("Enregistrement natif impossible, téléchargement web :", err);
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = state.result.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function loadExamples() {
    els.btnLoadExamples.disabled = true;
    try {
      showStatus("Chargement des deux sauvegardes d'exemple…", "info");
      const [resA, resB] = await Promise.all([
        fetch(EXAMPLE_FILES.A),
        fetch(EXAMPLE_FILES.B),
      ]);
      if (!resA.ok || !resB.ok) {
        throw new Error(
          "Impossible de charger les fichiers d'exemple automatiquement. Utilisez un serveur local ou déposez-les manuellement dans les zones A et B."
        );
      }
      const [bufA, bufB] = await Promise.all([
        resA.arrayBuffer(),
        resB.arrayBuffer(),
      ]);
      await loadBufferIntoSlot("A", bufA, EXAMPLE_FILES.A);
      await loadBufferIntoSlot("B", bufB, EXAMPLE_FILES.B);
    } catch (err) {
      console.error(err);
      showStatus(err.message, "error");
    } finally {
      els.btnLoadExamples.disabled = false;
    }
  }

  // Tabs switching
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      document.querySelectorAll(".tab-panel").forEach((p) => {
        p.hidden = true;
        p.classList.remove("active");
      });
      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
      const panel = document.getElementById(`panel-${tab.dataset.tab}`);
      if (panel) {
        panel.hidden = false;
        panel.classList.add("active");
      }
    });
  });

  // Wire events
  setDefaultOutputName();
  applyWebFileAcceptFilters();
  bindDropZone(els.dropA, els.fileA, "A");
  bindDropZone(els.dropB, els.fileB, "B");

  els.btnSwap.addEventListener("click", async () => {
    const tmp = state.A;
    state.A = state.B;
    state.B = tmp;
    renderSlot("A");
    renderSlot("B");
    updateControls();
    if (state.A && state.B) {
      await runMerge();
    }
  });

  els.btnLoadExamples.addEventListener("click", loadExamples);
  els.btnAnalyze.addEventListener("click", runMerge);
  els.btnDownload.addEventListener("click", downloadMerged);

  [
    els.optNoteConflict,
    els.optBookmarkConflict,
    els.optInputFieldConflict,
    els.optSemanticNotes,
    els.optSemanticHighlights,
    els.optTrimTags,
  ].forEach((input) => {
    input.addEventListener("change", () => {
      if (state.A && state.B) runMerge();
    });
  });

  els.optOutputName.addEventListener("input", () => {
    if (state.result) {
      const v = els.optOutputName.value.trim() || "UserdataBackup_Merged.jwlibrary";
      state.result.fileName = v.endsWith(".jwlibrary") ? v : `${v}.jwlibrary`;
    }
  });

  els.noteSearch.addEventListener("input", renderNotesPreview);
  els.noteSourceFilter.addEventListener("change", renderNotesPreview);

  updateControls();

  window.JWMergerBridge = {
    getSql,
    getBackupA: () => state.A,
    getMergedResult: () => state.result,
  };
})();
