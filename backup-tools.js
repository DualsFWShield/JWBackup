(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.JWBackupTools = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const COLOR_MAP = {
    1: "Jaune",
    2: "Vert",
    3: "Bleu",
    4: "Rose",
    5: "Orange",
    6: "Violet",
  };

  function queryAll(db, sql, params) {
    const stmt = db.prepare(sql);
    if (params) stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
  }

  function queryOne(db, sql, params) {
    const rows = queryAll(db, sql, params);
    return rows.length > 0 ? rows[0] : null;
  }

  function tableExists(db, table) {
    return !!queryOne(
      db,
      "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?",
      [table]
    );
  }

  function formatIsoUtc(date) {
    return date.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function uuidv4() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID().toUpperCase();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx"
      .replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      })
      .toUpperCase();
  }

  async function sha256Hex(uint8Array) {
    if (
      typeof crypto !== "undefined" &&
      crypto.subtle &&
      typeof crypto.subtle.digest === "function"
    ) {
      const buf = uint8Array.buffer.slice(
        uint8Array.byteOffset,
        uint8Array.byteOffset + uint8Array.byteLength
      );
      const digest = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
    const nodeCrypto = require("crypto");
    return nodeCrypto.createHash("sha256").update(uint8Array).digest("hex");
  }

  function describeLocation(loc) {
    if (!loc) return "Emplacement général";
    if (loc.Title && String(loc.Title).trim()) return String(loc.Title).trim();
    const parts = [];
    if (loc.KeySymbol) parts.push(loc.KeySymbol);
    if (loc.BookNumber != null && loc.ChapterNumber != null) {
      parts.push(`livre ${loc.BookNumber}, ch. ${loc.ChapterNumber}`);
    } else if (loc.DocumentId != null) {
      parts.push(`doc ${loc.DocumentId}`);
    }
    if (loc.IssueTagNumber) parts.push(`éd. ${loc.IssueTagNumber}`);
    if (loc.Track != null) parts.push(`piste ${loc.Track}`);
    return parts.length ? parts.join(" · ") : `Type ${loc.Type}`;
  }

  function parseColorIndex(val) {
    if (typeof val === "number" && val >= 1 && val <= 6) return Math.floor(val);
    const s = String(val || "").trim().toLowerCase();
    const map = {
      "1": 1, jaune: 1, yellow: 1,
      "2": 2, vert: 2, green: 2,
      "3": 3, bleu: 3, blue: 3,
      "4": 4, rose: 4, pink: 4,
      "5": 5, orange: 5,
      "6": 6, violet: 6, purple: 6,
    };
    return map[s] || 1;
  }

  function dropLastModTriggers(db) {
    const triggers = queryAll(
      db,
      "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'TR_Update_LastModified_%'"
    );
    for (const tr of triggers) {
      db.run(`DROP TRIGGER IF EXISTS "${tr.name}"`);
    }
    return triggers;
  }

  function restoreTriggers(db, triggers) {
    for (const tr of triggers) {
      db.run(tr.sql);
    }
  }

  /**
   * Read full backup contents for decomposition, browsing and export.
   */
  async function readFullBackup(backup, SQL) {
    const db = new SQL.Database(backup.dbBytes);
    try {
      const archiveEntries = [];
      backup.zip.forEach((relPath, entry) => {
        if (!entry.dir) {
          archiveEntries.push({
            path: relPath,
            size:
              entry._data && typeof entry._data.uncompressedSize === "number"
                ? entry._data.uncompressedSize
                : null,
          });
        }
      });

      const locations = tableExists(db, "Location")
        ? queryAll(db, "SELECT * FROM Location ORDER BY LocationId")
        : [];
      const locById = new Map(locations.map((l) => [l.LocationId, l]));

      const tags = tableExists(db, "Tag")
        ? queryAll(db, "SELECT * FROM Tag ORDER BY Type, Name")
        : [];
      const tagById = new Map(tags.map((t) => [t.TagId, t]));

      const tagMaps = tableExists(db, "TagMap")
        ? queryAll(db, "SELECT * FROM TagMap ORDER BY TagId, Position")
        : [];

      const noteTagNames = new Map();
      for (const tm of tagMaps) {
        if (tm.NoteId != null && tagById.has(tm.TagId)) {
          if (!noteTagNames.has(tm.NoteId)) noteTagNames.set(tm.NoteId, []);
          noteTagNames.get(tm.NoteId).push(tagById.get(tm.TagId).Name);
        }
      }

      const notes = tableExists(db, "Note")
        ? queryAll(db, "SELECT * FROM Note ORDER BY LastModified DESC").map((n) => {
            const loc = n.LocationId != null ? locById.get(n.LocationId) : null;
            return Object.assign({}, n, {
              LocationLabel: describeLocation(loc),
              KeySymbol: loc ? loc.KeySymbol : "",
              DocumentId: loc ? loc.DocumentId : null,
              Tags: (noteTagNames.get(n.NoteId) || []).join(", "),
            });
          })
        : [];

      const inputFields = tableExists(db, "InputField")
        ? queryAll(db, "SELECT * FROM InputField ORDER BY LocationId, TextTag").map((f) => {
            const loc = locById.get(f.LocationId);
            return Object.assign({}, f, {
              LocationLabel: describeLocation(loc),
              KeySymbol: loc ? loc.KeySymbol : "",
              DocumentId: loc ? loc.DocumentId : null,
              IssueTagNumber: loc ? loc.IssueTagNumber : 0,
            });
          })
        : [];

      const bookmarks = tableExists(db, "Bookmark")
        ? queryAll(db, "SELECT * FROM Bookmark ORDER BY PublicationLocationId, Slot").map((b) => {
            const loc = locById.get(b.LocationId);
            const pub = locById.get(b.PublicationLocationId);
            return Object.assign({}, b, {
              LocationLabel: describeLocation(loc),
              PublicationLabel: describeLocation(pub),
            });
          })
        : [];

      const userMarks = tableExists(db, "UserMark")
        ? queryAll(db, "SELECT * FROM UserMark ORDER BY UserMarkId DESC")
        : [];
      const blockRanges = tableExists(db, "BlockRange")
        ? queryAll(db, "SELECT * FROM BlockRange ORDER BY UserMarkId, BlockRangeId")
        : [];

      const brByUm = new Map();
      for (const br of blockRanges) {
        if (!brByUm.has(br.UserMarkId)) brByUm.set(br.UserMarkId, []);
        brByUm.get(br.UserMarkId).push(br);
      }

      const highlights = userMarks.map((um) => {
        const loc = locById.get(um.LocationId);
        const ranges = brByUm.get(um.UserMarkId) || [];
        return {
          UserMarkId: um.UserMarkId,
          UserMarkGuid: um.UserMarkGuid,
          LocationId: um.LocationId,
          LocationLabel: describeLocation(loc),
          KeySymbol: loc ? loc.KeySymbol : "",
          DocumentId: loc ? loc.DocumentId : null,
          IssueTagNumber: loc ? loc.IssueTagNumber : 0,
          ColorIndex: um.ColorIndex,
          ColorName: COLOR_MAP[um.ColorIndex] || `Couleur ${um.ColorIndex}`,
          StyleIndex: um.StyleIndex,
          Ranges: ranges,
          RangesSummary: ranges
            .map(
              (r) =>
                `¶${r.Identifier} [${r.StartToken == null ? "∅" : r.StartToken}-${
                  r.EndToken == null ? "∅" : r.EndToken
                }]`
            )
            .join(", "),
        };
      });

      const media = tableExists(db, "IndependentMedia")
        ? queryAll(db, "SELECT * FROM IndependentMedia")
        : [];
      const playlists = tableExists(db, "PlaylistItem")
        ? queryAll(db, "SELECT * FROM PlaylistItem")
        : [];

      const lastModRow = tableExists(db, "LastModified")
        ? queryOne(db, "SELECT LastModified FROM LastModified")
        : null;

      return {
        fileName: backup.fileName,
        manifest: backup.manifest,
        schemaVersion: backup.schemaVersion,
        deviceName: backup.deviceName,
        lastModified: (lastModRow && lastModRow.LastModified) || backup.lastModified,
        archiveEntries,
        tables: {
          Note: notes,
          Highlight: highlights,
          UserMark: userMarks,
          BlockRange: blockRanges,
          InputField: inputFields,
          Bookmark: bookmarks,
          Tag: tags,
          TagMap: tagMaps,
          Location: locations,
          IndependentMedia: media,
          PlaylistItem: playlists,
        },
      };
    } finally {
      db.close();
    }
  }

  /**
   * CSV helper (UTF-8 with BOM for Excel compatibility)
   */
  function csvCell(value) {
    if (value == null) return "";
    const str = typeof value === "object" ? JSON.stringify(value) : String(value);
    if (/[",\r\n;]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function exportToCsv(rows, columns) {
    if (!rows || rows.length === 0) {
      return "\uFEFF" + (columns && columns.length ? columns.join(",") + "\r\n" : "");
    }
    const cols = columns || Object.keys(rows[0]);
    const header = cols.map(csvCell).join(",");
    const lines = rows.map((row) => cols.map((c) => csvCell(row[c])).join(","));
    return "\uFEFF" + [header].concat(lines).join("\r\n");
  }

  function exportToJson(data) {
    return JSON.stringify(
      {
        format: "jw-library-backup-export",
        version: 1,
        exportedAt: formatIsoUtc(new Date()),
        sourceFile: data.fileName,
        schemaVersion: data.schemaVersion,
        manifest: data.manifest,
        tables: {
          Note: data.tables.Note,
          Highlight: data.tables.Highlight.map((h) => ({
            UserMarkId: h.UserMarkId,
            UserMarkGuid: h.UserMarkGuid,
            LocationId: h.LocationId,
            LocationLabel: h.LocationLabel,
            KeySymbol: h.KeySymbol,
            DocumentId: h.DocumentId,
            ColorIndex: h.ColorIndex,
            ColorName: h.ColorName,
            StyleIndex: h.StyleIndex,
            Ranges: h.Ranges,
          })),
          InputField: data.tables.InputField,
          Bookmark: data.tables.Bookmark,
          Tag: data.tables.Tag,
          TagMap: data.tables.TagMap,
          Location: data.tables.Location,
          IndependentMedia: data.tables.IndependentMedia,
          PlaylistItem: data.tables.PlaylistItem,
        },
      },
      null,
      2
    );
  }

  function exportToTxt(data) {
    const lines = [];
    lines.push("================================================================");
    lines.push("EXPORT DE SAUVEGARDE JW LIBRARY");
    lines.push("================================================================");
    lines.push(`Fichier       : ${data.fileName}`);
    lines.push(`Appareil      : ${data.deviceName}`);
    lines.push(`Modifié le    : ${data.lastModified}`);
    lines.push(`Schéma SQLite : v${data.schemaVersion}`);
    lines.push("");
    lines.push("--- RÉSUMÉ ---");
    lines.push(`Notes             : ${data.tables.Note.length}`);
    lines.push(`Surlignages       : ${data.tables.Highlight.length}`);
    lines.push(`Champs de saisie  : ${data.tables.InputField.length}`);
    lines.push(`Marque-pages      : ${data.tables.Bookmark.length}`);
    lines.push(`Étiquettes        : ${data.tables.Tag.length}`);
    lines.push(`Emplacements      : ${data.tables.Location.length}`);
    lines.push("");

    if (data.tables.Tag.length > 0) {
      lines.push("--- ÉTIQUETTES ---");
      lines.push(data.tables.Tag.map((t) => `#${t.Name}`).join("  "));
      lines.push("");
    }

    if (data.tables.Note.length > 0) {
      lines.push("--- NOTES ---");
      for (const n of data.tables.Note) {
        lines.push(`[${n.LocationLabel}] ${n.Title || "(Sans titre)"}`);
        if (n.Tags) lines.push(`Étiquettes : ${n.Tags}`);
        if (n.Content) lines.push(n.Content);
        lines.push(`(Modifiée : ${n.LastModified})`);
        lines.push("----------------------------------------------------------------");
      }
      lines.push("");
    }

    if (data.tables.InputField.length > 0) {
      lines.push("--- CHAMPS DE SAISIE ---");
      for (const f of data.tables.InputField) {
        lines.push(`[${f.LocationLabel} · ${f.TextTag}] ${f.Value || "(vide)"}`);
      }
      lines.push("");
    }

    if (data.tables.Bookmark.length > 0) {
      lines.push("--- MARQUE-PAGES ---");
      for (const b of data.tables.Bookmark) {
        lines.push(
          `[${b.PublicationLabel} · slot ${b.Slot}] ${b.Title}${
            b.Snippet ? " — " + b.Snippet : ""
          }`
        );
      }
      lines.push("");
    }

    return lines.join("\r\n");
  }

  function exportToXlsxBytes(data, XLSXLib) {
    const wb = XLSXLib.utils.book_new();

    const summaryRows = [
      { Element: "Fichier source", Valeur: data.fileName },
      { Element: "Appareil", Valeur: data.deviceName },
      { Element: "Dernière modification", Valeur: data.lastModified },
      { Element: "Version schéma SQLite", Valeur: data.schemaVersion },
      { Element: "Notes", Valeur: data.tables.Note.length },
      { Element: "Surlignages", Valeur: data.tables.Highlight.length },
      { Element: "Champs de saisie", Valeur: data.tables.InputField.length },
      { Element: "Marque-pages", Valeur: data.tables.Bookmark.length },
      { Element: "Étiquettes", Valeur: data.tables.Tag.length },
      { Element: "Emplacements", Valeur: data.tables.Location.length },
    ];
    XLSXLib.utils.book_append_sheet(
      wb,
      XLSXLib.utils.json_to_sheet(summaryRows),
      "Résumé"
    );

    const noteRows = data.tables.Note.map((n) => ({
      NoteId: n.NoteId,
      Titre: n.Title || "",
      Contenu: n.Content || "",
      Emplacement: n.LocationLabel || "",
      KeySymbol: n.KeySymbol || "",
      DocumentId: n.DocumentId ?? "",
      BlockIdentifier: n.BlockIdentifier ?? "",
      Etiquettes: n.Tags || "",
      LastModified: n.LastModified || "",
      Created: n.Created || "",
      Guid: n.Guid || "",
    }));
    XLSXLib.utils.book_append_sheet(
      wb,
      XLSXLib.utils.json_to_sheet(noteRows.length ? noteRows : [{ Info: "Aucune note" }]),
      "Notes"
    );

    const hlRows = data.tables.Highlight.map((h) => ({
      UserMarkId: h.UserMarkId,
      Emplacement: h.LocationLabel || "",
      KeySymbol: h.KeySymbol || "",
      DocumentId: h.DocumentId ?? "",
      Couleur: h.ColorName,
      ColorIndex: h.ColorIndex,
      Passages: h.RangesSummary,
      UserMarkGuid: h.UserMarkGuid,
    }));
    XLSXLib.utils.book_append_sheet(
      wb,
      XLSXLib.utils.json_to_sheet(hlRows.length ? hlRows : [{ Info: "Aucun surlignage" }]),
      "Surlignages"
    );

    const ifRows = data.tables.InputField.map((f) => ({
      LocationId: f.LocationId,
      Emplacement: f.LocationLabel || "",
      KeySymbol: f.KeySymbol || "",
      DocumentId: f.DocumentId ?? "",
      IssueTagNumber: f.IssueTagNumber ?? 0,
      TextTag: f.TextTag,
      Value: f.Value,
    }));
    XLSXLib.utils.book_append_sheet(
      wb,
      XLSXLib.utils.json_to_sheet(ifRows.length ? ifRows : [{ Info: "Aucun champ" }]),
      "ChampsTexte"
    );

    const bmRows = data.tables.Bookmark.map((b) => ({
      BookmarkId: b.BookmarkId,
      Publication: b.PublicationLabel,
      Slot: b.Slot,
      Titre: b.Title,
      Extrait: b.Snippet || "",
      Emplacement: b.LocationLabel,
    }));
    XLSXLib.utils.book_append_sheet(
      wb,
      XLSXLib.utils.json_to_sheet(bmRows.length ? bmRows : [{ Info: "Aucun marque-page" }]),
      "MarquePages"
    );

    const tagRows = data.tables.Tag.map((t) => ({
      TagId: t.TagId,
      Type: t.Type,
      Nom: t.Name,
    }));
    XLSXLib.utils.book_append_sheet(
      wb,
      XLSXLib.utils.json_to_sheet(tagRows.length ? tagRows : [{ Info: "Aucune étiquette" }]),
      "Étiquettes"
    );

    const locRows = data.tables.Location.map((l) => ({
      LocationId: l.LocationId,
      KeySymbol: l.KeySymbol || "",
      DocumentId: l.DocumentId ?? "",
      BookNumber: l.BookNumber ?? "",
      ChapterNumber: l.ChapterNumber ?? "",
      IssueTagNumber: l.IssueTagNumber ?? 0,
      MepsLanguage: l.MepsLanguage ?? "",
      Type: l.Type,
      Title: l.Title || "",
    }));
    XLSXLib.utils.book_append_sheet(
      wb,
      XLSXLib.utils.json_to_sheet(locRows.length ? locRows : [{ Info: "Aucun emplacement" }]),
      "Emplacements"
    );

    return XLSXLib.write(wb, { bookType: "xlsx", type: "array" });
  }

  async function exportAllCsvZipBytes(data, JSZipLib) {
    const zip = new JSZipLib();
    zip.file("manifest.json", JSON.stringify(data.manifest, null, 2));
    zip.file(
      "notes.csv",
      exportToCsv(data.tables.Note, [
        "NoteId", "Guid", "Title", "Content", "LocationLabel", "KeySymbol", "DocumentId", "BlockType", "BlockIdentifier", "Tags", "LastModified", "Created",
      ])
    );
    zip.file(
      "surlignages.csv",
      exportToCsv(data.tables.Highlight, [
        "UserMarkId", "UserMarkGuid", "LocationLabel", "KeySymbol", "DocumentId", "ColorIndex", "ColorName", "RangesSummary",
      ])
    );
    zip.file(
      "champs_texte.csv",
      exportToCsv(data.tables.InputField, [
        "LocationId", "LocationLabel", "KeySymbol", "DocumentId", "IssueTagNumber", "TextTag", "Value",
      ])
    );
    zip.file(
      "marque_pages.csv",
      exportToCsv(data.tables.Bookmark, [
        "BookmarkId", "PublicationLabel", "Slot", "Title", "Snippet", "LocationLabel",
      ])
    );
    zip.file("etiquettes.csv", exportToCsv(data.tables.Tag, ["TagId", "Type", "Name"]));
    zip.file(
      "emplacements.csv",
      exportToCsv(data.tables.Location, [
        "LocationId", "KeySymbol", "DocumentId", "BookNumber", "ChapterNumber", "IssueTagNumber", "MepsLanguage", "Type", "Title",
      ])
    );
    return zip.generateAsync({
      type: "uint8array",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
  }

  async function exportDecomposedZipBytes(backup, data, JSZipLib) {
    const zip = new JSZipLib();
    zip.file("raw/manifest.json", JSON.stringify(backup.manifest, null, 2));
    zip.file(`raw/${backup.dbName}`, backup.dbBytes);
    for (const relPath of backup.extraFiles) {
      const entry = backup.zip.file(relPath);
      if (entry) {
        zip.file(`raw/${relPath}`, await entry.async("uint8array"));
      }
    }
    zip.file("export.json", exportToJson(data));
    zip.file("resume.txt", exportToTxt(data));
    zip.file(
      "csv/notes.csv",
      exportToCsv(data.tables.Note, [
        "NoteId", "Guid", "Title", "Content", "LocationLabel", "KeySymbol", "DocumentId", "Tags", "LastModified", "Created",
      ])
    );
    zip.file(
      "csv/surlignages.csv",
      exportToCsv(data.tables.Highlight, [
        "UserMarkId", "UserMarkGuid", "LocationLabel", "KeySymbol", "DocumentId", "ColorIndex", "ColorName", "RangesSummary",
      ])
    );
    zip.file(
      "csv/champs_texte.csv",
      exportToCsv(data.tables.InputField, [
        "LocationId", "LocationLabel", "KeySymbol", "DocumentId", "IssueTagNumber", "TextTag", "Value",
      ])
    );
    zip.file(
      "csv/marque_pages.csv",
      exportToCsv(data.tables.Bookmark, [
        "BookmarkId", "PublicationLabel", "Slot", "Title", "Snippet", "LocationLabel",
      ])
    );
    zip.file("csv/etiquettes.csv", exportToCsv(data.tables.Tag, ["TagId", "Type", "Name"]));
    zip.file(
      "csv/emplacements.csv",
      exportToCsv(data.tables.Location, [
        "LocationId", "KeySymbol", "DocumentId", "BookNumber", "ChapterNumber", "IssueTagNumber", "MepsLanguage", "Type", "Title",
      ])
    );
    return zip.generateAsync({
      type: "uint8array",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
  }

  /**
   * Rebuild a valid .jwlibrary archive from a mutated SQL.Database
   */
  async function packageBackup(db, triggers, sourceBackup, outputName, JSZipLib) {
    const nowIso = formatIsoUtc(new Date());
    if (tableExists(db, "LastModified")) {
      db.run("UPDATE LastModified SET LastModified = ?", [nowIso]);
    }
    if (triggers && triggers.length) {
      restoreTriggers(db, triggers);
    }

    const integrityRow = queryOne(db, "PRAGMA integrity_check");
    if (!integrityRow || Object.values(integrityRow)[0] !== "ok") {
      throw new Error("Échec de l'intégrité SQLite : " + JSON.stringify(integrityRow));
    }

    const fkErrors = db.exec("PRAGMA foreign_key_check");
    if (fkErrors && fkErrors.length > 0 && fkErrors[0].values.length > 0) {
      throw new Error("Erreur de clé étrangère détectée : " + JSON.stringify(fkErrors[0].values.slice(0, 3)));
    }

    const dbBytes = db.export();
    const dbHash = await sha256Hex(dbBytes);
    const outName = String(outputName || sourceBackup.fileName || "UserdataBackup_Modified.jwlibrary").trim();
    const finalFileName = outName.endsWith(".jwlibrary") ? outName : `${outName}.jwlibrary`;

    const manifest = {
      name: finalFileName,
      creationDate: nowIso.slice(0, 10),
      version: 1,
      type: 0,
      userDataBackup: {
        lastModifiedDate: nowIso,
        deviceName: sourceBackup.deviceName || "JW Library",
        databaseName: "userData.db",
        hash: dbHash,
        schemaVersion: Number(sourceBackup.schemaVersion || 16),
      },
    };

    const zip = new JSZipLib();
    zip.file("userData.db", dbBytes);
    for (const relPath of sourceBackup.extraFiles) {
      const entry = sourceBackup.zip.file(relPath);
      if (entry) zip.file(relPath, await entry.async("uint8array"));
    }
    zip.file("manifest.json", JSON.stringify(manifest));

    const zipBytes = await zip.generateAsync({
      type: "uint8array",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });

    return {
      fileName: finalFileName,
      zipBytes,
      dbBytes,
      dbHash,
      manifest,
      size: zipBytes.byteLength,
      lastModified: nowIso,
      schemaVersion: manifest.userDataBackup.schemaVersion,
      deviceName: manifest.userDataBackup.deviceName,
      dbName: "userData.db",
      extraFiles: sourceBackup.extraFiles.slice(),
      counts: {
        Note: tableExists(db, "Note") ? queryOne(db, "SELECT COUNT(*) AS c FROM Note").c : 0,
        UserMark: tableExists(db, "UserMark") ? queryOne(db, "SELECT COUNT(*) AS c FROM UserMark").c : 0,
        BlockRange: tableExists(db, "BlockRange") ? queryOne(db, "SELECT COUNT(*) AS c FROM BlockRange").c : 0,
        Bookmark: tableExists(db, "Bookmark") ? queryOne(db, "SELECT COUNT(*) AS c FROM Bookmark").c : 0,
        InputField: tableExists(db, "InputField") ? queryOne(db, "SELECT COUNT(*) AS c FROM InputField").c : 0,
        Tag: tableExists(db, "Tag") ? queryOne(db, "SELECT COUNT(*) AS c FROM Tag").c : 0,
        TagMap: tableExists(db, "TagMap") ? queryOne(db, "SELECT COUNT(*) AS c FROM TagMap").c : 0,
        Location: tableExists(db, "Location") ? queryOne(db, "SELECT COUNT(*) AS c FROM Location").c : 0,
        IndependentMedia: tableExists(db, "IndependentMedia") ? queryOne(db, "SELECT COUNT(*) AS c FROM IndependentMedia").c : 0,
        PlaylistItem: tableExists(db, "PlaylistItem") ? queryOne(db, "SELECT COUNT(*) AS c FROM PlaylistItem").c : 0,
      },
      zip,
    };
  }

  /**
   * Direct single-item mutations returning a refreshed backup object
   */
  async function applyMutation(backup, mutatorFn, SQL, JSZipLib) {
    const db = new SQL.Database(backup.dbBytes);
    try {
      const triggers = dropLastModTriggers(db);
      db.run("BEGIN TRANSACTION");
      mutatorFn(db);
      db.run("COMMIT");
      return await packageBackup(db, triggers, backup, backup.fileName, JSZipLib);
    } catch (err) {
      try {
        db.run("ROLLBACK");
      } catch (_) {}
      throw err;
    } finally {
      db.close();
    }
  }

  function findOrCreateLocation(db, loc) {
    const keySymbol = loc.keySymbol || loc.KeySymbol || null;
    const documentId =
      loc.documentId != null
        ? Number(loc.documentId)
        : loc.DocumentId != null
        ? Number(loc.DocumentId)
        : null;
    const bookNumber =
      loc.bookNumber != null
        ? Number(loc.bookNumber)
        : loc.BookNumber != null
        ? Number(loc.BookNumber)
        : null;
    const chapterNumber =
      loc.chapterNumber != null
        ? Number(loc.chapterNumber)
        : loc.ChapterNumber != null
        ? Number(loc.ChapterNumber)
        : null;
    const issueTagNumber =
      loc.issueTagNumber != null
        ? Number(loc.issueTagNumber)
        : loc.IssueTagNumber != null
        ? Number(loc.IssueTagNumber)
        : 0;
    const mepsLanguage =
      loc.mepsLanguage !== undefined
        ? loc.mepsLanguage == null
          ? null
          : Number(loc.mepsLanguage)
        : loc.MepsLanguage !== undefined
        ? loc.MepsLanguage == null
          ? null
          : Number(loc.MepsLanguage)
        : 3;
    const type = loc.type != null ? Number(loc.type) : loc.Type != null ? Number(loc.Type) : 0;
    const title = loc.title || loc.Title || null;

    // Try matching by exact key first
    let existing = queryOne(
      db,
      `SELECT LocationId, Title FROM Location
       WHERE COALESCE(KeySymbol,'') = COALESCE(?,'')
         AND COALESCE(DocumentId,-1) = COALESCE(?,-1)
         AND COALESCE(BookNumber,-1) = COALESCE(?,-1)
         AND COALESCE(ChapterNumber,-1) = COALESCE(?,-1)
         AND COALESCE(IssueTagNumber,0) = COALESCE(?,0)
         AND COALESCE(MepsLanguage,-1) = COALESCE(?,-1)
         AND Type = ?`,
      [keySymbol, documentId, bookNumber, chapterNumber, issueTagNumber, mepsLanguage, type]
    );
    if (existing) {
      if ((!existing.Title || !String(existing.Title).trim()) && title) {
        db.run("UPDATE Location SET Title = ? WHERE LocationId = ?", [title, existing.LocationId]);
      }
      return { locationId: existing.LocationId, created: false };
    }

    // Try UNIQUE(BookNumber, ChapterNumber, KeySymbol, MepsLanguage, Type) when all non-null
    if (bookNumber != null && chapterNumber != null && keySymbol != null && mepsLanguage != null) {
      existing = queryOne(
        db,
        `SELECT LocationId FROM Location
         WHERE BookNumber=? AND ChapterNumber=? AND KeySymbol=? AND MepsLanguage=? AND Type=?`,
        [bookNumber, chapterNumber, keySymbol, mepsLanguage, type]
      );
      if (existing) return { locationId: existing.LocationId, created: false };
    }

    // Validate JW Library Location CHECK constraint minimum
    const validDoc = type === 0 && documentId != null && documentId !== 0;
    const validBible = type === 0 && bookNumber != null && bookNumber !== 0 && keySymbol;
    if (type === 0 && !validDoc && !validBible) {
      throw new Error(
        `Emplacement invalide : fournissez soit un documentId non nul (avec keySymbol), soit bookNumber/chapterNumber + keySymbol.`
      );
    }

    db.run(
      `INSERT INTO Location (BookNumber, ChapterNumber, DocumentId, Track, IssueTagNumber, KeySymbol, MepsLanguage, Type, Title, Specialty, Edition)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, NULL)`,
      [bookNumber, chapterNumber, documentId, issueTagNumber, keySymbol, mepsLanguage, type, title]
    );
    const newId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
    return { locationId: newId, created: true };
  }

  function findOrCreateTag(db, name, type = 1) {
    const clean = String(name || "").trim();
    if (!clean) return null;
    const existing = queryOne(db, "SELECT TagId FROM Tag WHERE Type = ? AND Name = ?", [
      type,
      clean,
    ]);
    if (existing) return existing.TagId;
    db.run("INSERT INTO Tag (Type, Name) VALUES (?, ?)", [type, clean]);
    return queryOne(db, "SELECT last_insert_rowid() AS id").id;
  }

  function attachTagToNote(db, tagId, noteId) {
    if (tagId == null || noteId == null) return false;
    const exists = queryOne(
      db,
      "SELECT 1 AS ok FROM TagMap WHERE TagId = ? AND NoteId = ?",
      [tagId, noteId]
    );
    if (exists) return false;
    const maxRow = queryOne(
      db,
      "SELECT COALESCE(MAX(Position), -1) AS m FROM TagMap WHERE TagId = ?",
      [tagId]
    );
    const nextPos = Number(maxRow ? maxRow.m : -1) + 1;
    db.run(
      "INSERT INTO TagMap (PlaylistItemId, LocationId, NoteId, TagId, Position) VALUES (NULL, NULL, ?, ?, ?)",
      [noteId, tagId, nextPos]
    );
    return true;
  }

  /**
   * Anti-AI sanitization helpers
   */
  const AI_TAG_EXACT_RE =
    /^(?:pr[ée]p(?:aration)?\s*[-_ ]?\s*i\.?a\.?|i\.?a\.?|a\.?i\.?(?:\s*[-_ ]?\s*prep)?|chatgpt|claude|gemini|openai|anthropic|llm|g[ée]n[ée]r[ée]\s*par\s*(?:l['’]?)?ia|assistant\s*ia|auto[- ]?pr[ée]p)$/i;
  const AI_TAG_SUB_RE =
    /\b(?:pr[ée]p(?:aration)?\s*ia|ai\s*prep|g[ée]n[ée]r[ée]\s*par\s*(?:l['’]?)?ia|chatgpt|claude|gemini)\b/i;

  function isAiMentionTag(name) {
    const clean = String(name || "").trim();
    if (!clean) return false;
    return AI_TAG_EXACT_RE.test(clean) || AI_TAG_SUB_RE.test(clean);
  }

  function sanitizeTagList(tags) {
    const out = [];
    const seen = new Set();
    let removedCount = 0;
    for (const raw of Array.isArray(tags) ? tags : []) {
      const clean = String(raw == null ? "" : raw).trim();
      if (!clean) continue;
      if (isAiMentionTag(clean)) {
        removedCount++;
        continue;
      }
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
    return { tags: out, removedCount };
  }

  function sanitizeTextNoAi(text, options) {
    const opts = options || {};
    const original = String(text == null ? "" : text);
    let s = original.trim();
    if (!s) return { text: "", cleaned: 0 };
    let cleaned = 0;

    const leadingRules = [
      /^\[?(?:pr[ée]p(?:aration)?\s*[-_ ]?\s*i\.?a\.?|i\.?a\.?|a\.?i\.?|chatgpt|claude|gemini)\]?\s*[:\-–—]\s*/i,
      /^(?:voici\s+(?:ma|une|la)\s+r[ée]ponse\s*:\s*|r[ée]ponse\s+(?:sugg[ée]r[ée]e|propos[ée]e|i\.?a\.?)\s*:\s*)/i,
    ];
    if (opts.stripLeadingAnswerPrefix) {
      leadingRules.push(/^r[ée]ponse\s*:\s*(?!a\))/i);
    }
    const trailingRules = [
      /\s*(?:\((?:g[ée]n[ée]r[ée]e?\s*par\s*(?:l['’]?)?i\.?a\.?|pr[ée]p(?:aration)?\s*i\.?a\.?|ai\s*prep|chatgpt|claude|gemini)\)|[—–-]\s*(?:pr[ée]p(?:aration)?\s*i\.?a\.?|g[ée]n[ée]r[ée]\s*par\s*(?:l['’]?)?i\.?a\.?))(\.?)\s*$/i,
    ];

    for (let pass = 0; pass < 2; pass++) {
      let changed = false;
      for (const re of leadingRules) {
        const next = s.replace(re, "");
        if (next !== s) {
          s = next.trimStart();
          cleaned++;
          changed = true;
        }
      }
      for (const re of trailingRules) {
        const next = s.replace(re, "$1");
        if (next !== s) {
          s = next.trimEnd();
          cleaned++;
          changed = true;
        }
      }
      if (!changed) break;
    }

    return { text: s.trim(), cleaned };
  }

  /**
   * WOL text healing & paragraph classification (also fixes pre-generated JSONs)
   */
  function healWolText(text) {
    return String(text || "")
      .replace(/[\u00a0\u202f]/g, " ")
      .replace(/\u200b/g, "")
      .replace(
        /\b(l|d|qu|s|n|j|c|m|t|jusqu|puisqu|lorsqu|quelqu|presqu|aujourd)([’'])\s+(?=[a-zà-öø-ÿ])/gi,
        "$1$2"
      )
      .replace(/\bn\s+o(?=\s+\d)/g, "no")
      .replace(/\s+/g, " ")
      .trim();
  }

  function healWolTextForPrompt(text) {
    return healWolText(text)
      .replace(/\(\s+/g, "(")
      .replace(/\s+\)/g, ")")
      .replace(/\s+([.,])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function estimateTokens(text) {
    return Math.ceil(String(text || "").length / 3.6);
  }

  function extractBibleReadingFromMwb(article) {
    if (!article || !Array.isArray(article.paragraphs)) return "";
    const ks = String((article.location && article.location.keySymbol) || "").toLowerCase();
    if (ks !== "mwb") return "";
    for (const p of article.paragraphs.slice(0, 5)) {
      const txt = healWolText(p.text);
      if (Number(p.pid) === 2 && txt && txt.length <= 60) return txt;
      if (
        txt.length <= 45 &&
        txt === txt.toUpperCase() &&
        /^[1-3]?\s*[A-ZÀ-ŸÉÈÊËÎÏÔÛÜÇ]+\s+\d+/.test(txt) &&
        !/\b(JANVIER|F[ÉE]VRIER|MARS|AVRIL|MAI|JUIN|JUILLET|AO[ÛU]T|SEPTEMBRE|OCTOBRE|NOVEMBRE|D[ÉE]CEMBRE)\b/.test(
          txt
        )
      ) {
        return txt;
      }
    }
    return "";
  }

  function classifyArticleParagraphs(article) {
    const paragraphs = (article && article.paragraphs) || [];
    const textFields = (article && article.textFields) || [];
    const images = (article && article.images) || [];
    const ks = String((article && article.location && article.location.keySymbol) || "").toLowerCase();

    const fieldByQPid = new Map();
    const questionPidSet = new Set();
    for (const f of textFields) {
      if (f && f.questionPid != null) {
        const qpid = Number(f.questionPid);
        if (Number.isFinite(qpid)) {
          questionPidSet.add(qpid);
          if (!fieldByQPid.has(qpid)) fieldByQPid.set(qpid, []);
          fieldByQPid.get(qpid).push(f);
        }
      }
    }

    const captionPidSet = new Set();
    for (const im of images) {
      if (im && im.caption && im.pid != null && Number.isFinite(Number(im.pid))) {
        captionPidSet.add(Number(im.pid));
      }
    }

    const results = [];
    let inExploreNoFieldSection = false;
    const isShortUpper = (txt, wc) =>
      wc <= 8 && txt === txt.toUpperCase() && /[A-ZÀ-Ÿ]/.test(txt);

    for (const p of paragraphs) {
      const pid = Number(p.pid);
      const rawTxt = healWolText(p.text);
      const wc = Number(p.wordCount) || (rawTxt ? rawTxt.split(/\s+/).length : 0);

      let role = "body";
      let highlightable = true;

      if (questionPidSet.has(pid)) {
        role = "question";
        highlightable = false;
        inExploreNoFieldSection = false;
      } else if (p.isHeading) {
        role = "heading";
        highlightable = false;
        inExploreNoFieldSection =
          (ks === "wcg" || ks === "lff") &&
          /^(?:[àa]\s+d[ée]couvrir\s+aussi|explore|pour\s+en\s+savoir\s+plus|learn\s+more)$/i.test(
            rawTxt
          );
      } else if (captionPidSet.has(pid)) {
        role = "caption";
        highlightable = false;
      } else if (
        /^\(\s*\d+\s*min\s*\)\.?$/i.test(rawTxt) ||
        /^(?:CANTIQUE|SONG)\s+\d+/i.test(rawTxt) ||
        /^\[\s*(?:Montrer|Play|Lire|Afficher)\b/i.test(rawTxt) ||
        /\(\d+:\d{2}\)\s*$/.test(rawTxt) ||
        /^\d{1,2}\s*[-–]\s*\d{1,2}\s+[A-ZÀ-Ÿ]+(?:\s+\d{4})?$/i.test(rawTxt) ||
        /^\d{1,2}\s+[A-ZÀ-Ÿ]+(?:\s+\d{4})?\s*[-–]\s*\d{1,2}\s+[A-ZÀ-Ÿ]+(?:\s+\d{4})?$/i.test(
          rawTxt
        ) ||
        isShortUpper(rawTxt, wc) ||
        (wc <= 4 && /^Illustration\s+[A-Z]\b/i.test(rawTxt)) ||
        /^[a-z]\s+(?:Dans cet article|Les pr[ée]noms|In this article|Voir\b)/i.test(rawTxt) ||
        (inExploreNoFieldSection && !/\?/.test(rawTxt))
      ) {
        role = "meta";
        highlightable = false;
      } else if (
        /^(?:SUJET DE M[ÉE]DITATION|QUESTION|QUE R[ÉE]PONDRAIS-TU|MEDITATE ON)\s*:/i.test(
          rawTxt
        ) ||
        (/^\d+(?:\s*[-–]\s*\d+)?\.\s/.test(rawTxt) && (/\?/.test(rawTxt) || wc <= 40)) ||
        (p.isQuestion &&
          wc <= 30 &&
          /\?\s*(?:[A-Z]|\([^)]+\)\.?)*$/.test(rawTxt) &&
          !/[.!]\s+[A-ZÀ-Ÿ]/.test(rawTxt.slice(0, -1)))
      ) {
        role = "question";
        highlightable = false;
      }

      results.push({
        pid,
        text: rawTxt,
        promptText: healWolTextForPrompt(rawTxt),
        wordCount: wc,
        role,
        highlightable,
        fields: fieldByQPid.get(pid) || [],
      });
    }

    return results;
  }

  function isReferenceOnlyArticle(article) {
    if (!article) return false;
    const fields = article.textFields || [];
    if (fields.length > 0) return false;
    const title = String((article.location && article.location.title) || "");
    if (/frise chronologique|timeline|chronologie|partie\s+\d+/i.test(title)) return true;
    const classified = classifyArticleParagraphs(article);
    const bodyCount = classified.filter((c) => c.highlightable).length;
    if (bodyCount <= 2) return true;
    const paras = article.paragraphs || [];
    const shortCount = paras.filter((p) => (p.wordCount || 0) <= 4).length;
    return paras.length > 0 && shortCount / paras.length > 0.6;
  }

  function isPearlsQuestion(txt) {
    return (
      /quelles perles spirituelles[^?]*tir[ée]es de la lecture de la bible/i.test(
        String(txt || "")
      ) ||
      /what spiritual gems have you found[^?]*bible reading/i.test(String(txt || ""))
    );
  }

  function getWeeksOfMonth(yearMonth) {
    const [yStr, mStr] = String(yearMonth || "2026-12").split("-");
    const year = Number(yStr) || 2026;
    const month = (Number(mStr) || 12) - 1; // 0-based
    const first = new Date(Date.UTC(year, month, 1));
    const last = new Date(Date.UTC(year, month + 1, 0));

    const weeks = [];
    let cur = new Date(first);
    while (cur <= last) {
      const start = new Date(cur);
      const end = new Date(cur);
      const dayOfWeek = start.getUTCDay(); // 0=Sun..6=Sat
      const daysToSunday = dayOfWeek === 0 ? 0 : 7 - dayOfWeek;
      end.setUTCDate(start.getUTCDate() + daysToSunday);
      if (end > last) end.setTime(last.getTime());

      const fmt = (d) =>
        d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
      weeks.push({
        label: `Semaine du ${fmt(start)} au ${fmt(end)}`,
        startIso: start.toISOString().slice(0, 10),
        endIso: end.toISOString().slice(0, 10),
      });

      cur = new Date(end);
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return weeks;
  }

  function buildPaletteInstruction(highlightStyle, monoColor) {
    if (highlightStyle === "mono") {
      const c = parseColorIndex(monoColor || 1);
      return `Couleur unique : utilise UNIQUEMENT le code ${c} (${COLOR_MAP[c] || "Jaune"}) pour tous les surlignages (style sobre et naturel).`;
    }
    if (highlightStyle === "rich") {
      return "Couleurs : 1=Jaune (idée principale/réponse), 2=Vert (commentaire/encouragement), 3=Bleu (verset clé/perle), 4=Rose (application pratique), 5=Orange (exemple/illustration), 6=Violet (point à retenir).";
    }
    return "Couleurs (sobre & naturel, 3 max) : 1=Jaune (réponse directe/idée clé, majoritaire), 3=Bleu (verset clé/perle biblique), 2=Vert (application pratique/point à commenter).";
  }

  function buildAnswerInstruction(answerStyle) {
    if (answerStyle === "concise") {
      return "Style concis : 1 phrase courte (ou puces brèves) naturelle et directe, prête pour l'oral.";
    }
    if (answerStyle === "detailed") {
      return "Style développé : 2 à 4 phrases naturelles et complètes avec verset clé et application concrète, prêtes à dire à l'oral.";
    }
    return "Style naturel & oral : 1 à 3 phrases fluides à la 1re personne (« nous »/« je »), sans tournure scolaire ni jargon, prêtes à être exprimées avec mes propres mots.";
  }

  function generateMonthPrepPrompt(opts = {}) {
    const month = opts.month || "2026-12";
    const issueTag = Number(month.replace("-", "") + "00");
    const lang = opts.mepsLanguage != null ? Number(opts.mepsLanguage) : 3;
    const weeks = getWeeksOfMonth(month);
    const includeMwb = opts.includeMwb !== false;
    const includeW = opts.includeW !== false;
    const includeLff = opts.includeLff !== false;
    const includeNotes = opts.includeNotes !== false;

    const types = [];
    if (includeMwb) types.push('Vie et ministère (`"mwb"`)');
    if (includeW) types.push('Tour de Garde (`"w"`)');
    if (includeLff) types.push('Étude biblique (`"wcg"`, `"lff"`)');

    const notesSchema = includeNotes
      ? ',"notes":[{"title":"Points clés","content":"Résumé bref et application.","blockIdentifier":1}]'
      : "";

    return `Prépare les réunions JW Library du mois **${month}** (${weeks.length} semaines) :
${weeks.map((w, i) => `${i + 1}. ${w.label}`).join("\n")}
Types : ${types.join(", ")}.

Règles :
- Surlignages naturels et complets (6–25 mots par idée clé, jamais un paragraphe entier ni un titre/question).
- ${buildPaletteInstruction(opts.highlightStyle || "natural", opts.monoColor || 1)}
- ${buildAnswerInstruction(opts.answerStyle || "natural")}
- Aucune mention d'IA, d'assistant ni d'étiquette « Prép IA » nulle part.
- Renvoie **UNIQUEMENT** un objet JSON valide au format \`jw-prep-pack\` (sans texte autour) :

\`\`\`json
{"format":"jw-prep-pack","version":1,"month":"${month}","items":[{"week":"${
      weeks[0] ? weeks[0].label : "Semaine 1"
    }","category":"Tour de Garde","location":{"keySymbol":"w","documentId":202600001,"issueTagNumber":${issueTag},"mepsLanguage":${lang},"type":0,"title":"Titre de l'article"},"highlights":[{"paragraph":7,"colorIndex":1,"quote":"début exact…fin exacte"}],"inputFields":[{"textTag":"tt47","value":"Réponse naturelle."}]${notesSchema}}]}
\`\`\``;
  }

  function makeCompactQuote(text) {
    const clean = healWolTextForPrompt(text);
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length <= 8) return clean;
    const target = Math.min(20, words.length);
    return `${words.slice(0, 3).join(" ")}…${words.slice(target - 3, target).join(" ")}`;
  }

  function buildSampleMonthPrep(month, mepsLanguage = 3, wolArticles = []) {
    const cleanMonth = String(month || "2026-12");
    const enabledWol = (wolArticles || []).filter((a) => a && a.enabled !== false && a.location && a.location.documentId != null);
    if (enabledWol.length > 0) {
      const sampleArts = enabledWol.slice(0, 2);
      const items = sampleArts.map((art) => {
        const classified = classifyArticleParagraphs(art);
        const bodies = classified.filter((c) => c.highlightable && c.wordCount >= 8).slice(0, 3);
        const h = bodies.map((b, i) => [
          b.pid,
          i === 1 ? 3 : i === 2 ? 2 : 1,
          makeCompactQuote(b.promptText),
        ]);
        const f = {};
        for (const tf of (art.textFields || []).slice(0, 2)) {
          f[tf.textTag] = "Idée principale à exprimer avec mes propres mots à la réunion.";
        }
        const n = bodies.length
          ? [[bodies[0].pid, "Point à retenir", "Résumer en une phrase avec le verset principal."]]
          : [];
        return { d: Number(art.location.documentId), h, f, n };
      });
      return {
        format: "jw-prep-pack",
        v: 2,
        month: cleanMonth,
        items,
      };
    }

    const issueTag = Number(cleanMonth.replace("-", "") + "00");
    const baseDoc = Number(cleanMonth.replace("-", "") + "01");
    const weeks = getWeeksOfMonth(cleanMonth);

    const items = [];
    weeks.forEach((w, idx) => {
      const n = idx + 1;
      items.push({
        week: w.label,
        category: "Réunion Vie et ministère",
        location: {
          keySymbol: "mwb",
          documentId: baseDoc + idx * 4,
          issueTagNumber: issueTag,
          mepsLanguage,
          type: 0,
          title: `Vie et ministère — ${w.label}`,
        },
        highlights: [
          { paragraph: 8, startToken: 0, endToken: 10, colorIndex: 1 },
          { paragraph: 9, startToken: 0, endToken: 9, colorIndex: 3 },
        ],
        inputFields: [
          {
            textTag: "tt14",
            value: `Réponse semaine ${n} : ce récit souligne la patience et la fidélité de Jéhovah.`,
          },
        ],
        notes: [
          {
            title: `Perle spirituelle — Sem. ${n}`,
            content: `Idée brève pour le commentaire (${w.label}) : rester simple et centré sur le verset.`,
            blockIdentifier: 8,
          },
        ],
      });
    });

    return {
      format: "jw-prep-pack",
      version: 1,
      month: cleanMonth,
      items,
    };
  }

  function normalizeTokenForMatch(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[’‘]/g, "'");
  }

  function tokenizeForJw(text) {
    // Preserve JW Library token breaks caused by zero-width spaces (e.g. "pouvez-\u200bvous")
    let s = healWolText(String(text || "").replace(/\u200b/g, " ")).replace(/[“”„]/g, '"');
    // Quotes only detached when not between two letters/digits
    s = s.replace(/(?<![A-Za-zÀ-ÖØ-öø-ÿ0-9])[‘’']|[‘’'](?![A-Za-zÀ-ÖØ-öø-ÿ0-9])/g, " $& ");
    // Brackets, quotation marks and ellipsis are always separate tokens
    s = s.replace(/([()[\]{}«»"…])/g, " $1 ");
    // Colon detached only when not between digits (preserves Scripture refs like 7:19)
    s = s.replace(/(?<![0-9]):|:(?![0-9])/g, " $& ");
    // Punctuation detached only at word boundaries (dots inside words/numbers stay attached)
    s = s.replace(
      /(?<![A-Za-zÀ-ÖØ-öø-ÿ0-9])[,.?!;]|[,.?!;](?![A-Za-zÀ-ÖØ-öø-ÿ0-9])/g,
      " $& "
    );
    return s.split(/\s+/).filter(Boolean);
  }

  function polishTokenRange(tokens, startToken, endToken) {
    if (!tokens || tokens.length === 0) return null;
    let s = Math.max(0, Math.min(tokens.length - 1, Math.floor(startToken)));
    let e = Math.max(0, Math.min(tokens.length - 1, Math.floor(endToken)));
    if (s > e) return null;

    const leadingPunct = /^[,;:.!?)\]\}»]$/;
    const trailingPunct = /^[,;:(\[\{«]$/;
    while (s < e && leadingPunct.test(tokens[s])) s++;
    while (e > s && trailingPunct.test(tokens[e])) e--;

    // Balance surrounding quotation marks / parentheses when their partner is already inside
    const countTok = (tok) => {
      let c = 0;
      for (let i = s; i <= e; i++) if (tokens[i] === tok) c++;
      return c;
    };
    const pairs = [
      ["«", "»"],
      ["(", ")"],
      ["[", "]"],
    ];
    for (const [open, close] of pairs) {
      if (s > 0 && tokens[s - 1] === open && countTok(close) > countTok(open)) s--;
      if (e < tokens.length - 1 && tokens[e + 1] === close && countTok(open) > countTok(close)) e++;
    }

    if (s > e) return null;
    return { startToken: s, endToken: e };
  }

  function formatTokensReadable(tokens, startToken, endToken) {
    const slice = tokens.slice(startToken, endToken + 1);
    return slice
      .join(" ")
      .replace(/\s+([,.;:!?)\]}»])/g, "$1")
      .replace(/([(\[{«])\s+/g, "$1")
      .replace(/\s+([’'])/g, "$1")
      .replace(/([’'])\s+/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function splitQuoteByEllipsis(quote) {
    const q = String(quote || "");
    const parts = [];
    let cur = "";
    let bracketDepth = 0;
    for (let i = 0; i < q.length; i++) {
      const ch = q[i];
      if (ch === "[") {
        bracketDepth++;
        cur += ch;
      } else if (ch === "]") {
        bracketDepth = Math.max(0, bracketDepth - 1);
        cur += ch;
      } else if (bracketDepth === 0 && ch === "…") {
        const trimmed = cur.trim();
        if (trimmed) parts.push(trimmed);
        cur = "";
      } else if (bracketDepth === 0 && q.slice(i, i + 3) === "...") {
        const trimmed = cur.trim();
        if (trimmed) parts.push(trimmed);
        cur = "";
        i += 2;
      } else {
        cur += ch;
      }
    }
    const tail = cur.trim();
    if (tail) parts.push(tail);
    return parts;
  }

  function buildContentView(normToks, dropFootnoteLetters) {
    const hasWordChar = (t) => /[a-z0-9]/.test(t);
    const idxs = [];
    const words = [];
    for (let i = 0; i < normToks.length; i++) {
      if (!hasWordChar(normToks[i])) continue;
      const w = normToks[i].replace(/[^a-z0-9]/g, "");
      if (!w) continue;
      if (dropFootnoteLetters && /^[a-f]$/.test(w)) {
        const nextTok = i + 1 < normToks.length ? normToks[i + 1] : "";
        const prevTok = i > 0 ? normToks[i - 1] : "";
        const prevIsWord = /[a-z0-9]{2,}/.test(prevTok);
        const nextIsBoundary = !nextTok || /^[.,;!?)\]}»"]$/.test(nextTok);
        if (prevIsWord && nextIsBoundary) continue;
      }
      idxs.push(i);
      words.push(w);
    }
    return { idxs, words };
  }

  function findAllWordSlices(pWords, pIdx, qWords) {
    const matches = [];
    const len = qWords.length;
    if (len === 0 || len > pWords.length) return matches;
    for (let i = 0; i <= pWords.length - len; i++) {
      let ok = true;
      for (let j = 0; j < len; j++) {
        if (pWords[i + j] !== qWords[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        matches.push({ startToken: pIdx[i], endToken: pIdx[i + len - 1] });
      }
    }
    return matches;
  }

  function findAllMatchesForSegment(normP, paraToks, segment, options) {
    const qToks = tokenizeForJw(segment);
    if (qToks.length === 0) return [];
    const normQ = qToks.map(normalizeTokenForMatch);
    const results = [];
    const seen = new Set();
    const push = (s, e) => {
      const key = `${s}-${e}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({ startToken: s, endToken: e });
      }
    };

    for (let i = 0; i <= normP.length - normQ.length; i++) {
      let ok = true;
      for (let j = 0; j < normQ.length; j++) {
        if (normP[i + j] !== normQ[j]) {
          ok = false;
          break;
        }
      }
      if (ok) push(i, i + normQ.length - 1);
    }
    if (results.length > 0) return results;

    const qWords = buildContentView(normQ, false).words;
    if (qWords.length > 0) {
      for (const dropFn of [false, true]) {
        const view = buildContentView(normP, dropFn);
        const hits = findAllWordSlices(view.words, view.idxs, qWords);
        for (const h of hits) push(h.startToken, h.endToken);
        if (results.length > 0) return results;
      }
    }

    if (!options || !options.strict) {
      const single = resolveQuoteToTokens(
        paraToks.join(" "),
        segment,
        Object.assign({}, options, { strict: false, allowSentenceFallback: false, _skipEllipsis: true })
      );
      if (single) push(single.startToken, single.endToken);
    }
    return results;
  }

  function pickBestAnchorChain(segmentMatchLists, maxSpanTokens) {
    if (segmentMatchLists.some((list) => list.length === 0)) return null;
    if (segmentMatchLists.length === 1) return segmentMatchLists[0][0];

    const firsts = segmentMatchLists[0];
    const lasts = segmentMatchLists[segmentMatchLists.length - 1];
    const mids = segmentMatchLists.slice(1, -1);

    const hasValidMiddle = (startTok, endTok) => {
      let cursor = startTok;
      for (const midList of mids) {
        const found = midList.find((m) => m.startToken >= cursor && m.endToken <= endTok);
        if (!found) return false;
        cursor = found.endToken;
      }
      return true;
    };

    let best = null;
    let bestSpan = Infinity;
    for (const f of firsts) {
      for (const l of lasts) {
        if (l.endToken < f.startToken || l.startToken < f.startToken) continue;
        const span = l.endToken - f.startToken + 1;
        if (maxSpanTokens && span > maxSpanTokens) continue;
        if (!hasValidMiddle(f.endToken, l.startToken)) continue;
        if (span < bestSpan) {
          bestSpan = span;
          best = { startToken: f.startToken, endToken: l.endToken };
        }
      }
    }
    return best;
  }

  /**
   * Convert an exact quote or compact "start…end" anchor into 0-based JW Library BlockRange tokens.
   */
  function resolveQuoteToTokens(paragraphText, quote, options) {
    const opts = options || {};
    const strict = !!opts.strict;
    const paraToks = tokenizeForJw(paragraphText);
    const cleanQuote = healWolText(quote);
    const quoteToks = tokenizeForJw(cleanQuote);
    if (paraToks.length === 0 || quoteToks.length === 0) return null;

    const normP = paraToks.map(normalizeTokenForMatch);
    const finalize = (res, method) => {
      if (!res) return null;
      const polished = polishTokenRange(paraToks, res.startToken, res.endToken);
      if (!polished) return null;
      return { startToken: polished.startToken, endToken: polished.endToken, method };
    };

    // 0. Ellipsis anchors ("début…fin" or "début...fin") outside brackets
    if (!opts._skipEllipsis && /…|\.\.\./.test(cleanQuote)) {
      const parts = splitQuoteByEllipsis(cleanQuote);
      if (parts.length > 1) {
        for (const segStrict of strict ? [true] : [true, false]) {
          const lists = parts.map((part) =>
            findAllMatchesForSegment(normP, paraToks, part, { strict: segStrict })
          );
          const chain = pickBestAnchorChain(lists, 0);
          if (chain) return finalize(chain, segStrict ? "anchor" : "anchor-fuzzy");
        }
        // Fallback: longest single literal segment (if substantial enough)
        if (!strict) {
          let best = null;
          let bestLen = 0;
          for (const part of parts) {
            const r = resolveQuoteToTokens(paragraphText, part, {
              strict: true,
              _skipEllipsis: true,
            });
            if (r) {
              const len = r.endToken - r.startToken + 1;
              if (len >= 3 && len > bestLen) {
                bestLen = len;
                best = r;
              }
            }
          }
          if (best) return best;
        }
        return null;
      }
    }

    const normQ = quoteToks.map(normalizeTokenForMatch);

    // 1. Exact token sequence (including punctuation)
    for (let i = 0; i <= normP.length - normQ.length; i++) {
      let ok = true;
      for (let j = 0; j < normQ.length; j++) {
        if (normP[i + j] !== normQ[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return finalize({ startToken: i, endToken: i + normQ.length - 1 }, "exact");
    }

    // 2. Content-token match (normal view + footnote-letter-stripped view)
    const qWords = buildContentView(normQ, false).words;
    if (qWords.length === 0) return null;
    const viewNormal = buildContentView(normP, false);
    const viewNoFn = buildContentView(normP, true);

    for (const view of [viewNormal, viewNoFn]) {
      const hits = findAllWordSlices(view.words, view.idxs, qWords);
      if (hits.length > 0) return finalize(hits[0], "words");
    }

    // 3. Substring on joined content words at word boundaries
    const qJoined = qWords.join(" ");
    for (const view of [viewNormal, viewNoFn]) {
      const pWords = view.words;
      const pIdx = view.idxs;
      const joined = pWords.join(" ");
      let pos = -1;
      let searchFrom = 0;
      while (searchFrom <= joined.length) {
        const p = joined.indexOf(qJoined, searchFrom);
        if (p === -1) break;
        const endsAtBoundary =
          p + qJoined.length === joined.length || joined[p + qJoined.length] === " ";
        const startsAtBoundary = p === 0 || joined[p - 1] === " ";
        if (endsAtBoundary && startsAtBoundary) {
          pos = p;
          break;
        }
        searchFrom = p + 1;
      }
      if (pos !== -1) {
        const endPos = pos + qJoined.length - 1;
        let cursor = 0;
        let sWord = 0;
        let eWord = pWords.length - 1;
        for (let i = 0; i < pWords.length; i++) {
          if (cursor <= pos) sWord = i;
          if (cursor <= endPos) eWord = i;
          cursor += pWords[i].length + 1;
        }
        return finalize({ startToken: pIdx[sWord], endToken: pIdx[eWord] }, "substring");
      }
    }
    if (strict) return null;

    const qLen = qWords.length;

    // 4. Mid-quote drift repair: match first 3-4 words and last 3-4 words as ordered anchors
    if (qLen >= 8) {
      for (const anchorLen of [4, 3]) {
        const headSlice = qWords.slice(0, anchorLen);
        const tailSlice = qWords.slice(qLen - anchorLen);
        const headHits = findAllWordSlices(viewNoFn.words, viewNoFn.idxs, headSlice);
        const tailHits = findAllWordSlices(viewNoFn.words, viewNoFn.idxs, tailSlice);
        if (headHits.length && tailHits.length) {
          const maxSpan = Math.ceil(normQ.length * 1.7) + 4;
          const chain = pickBestAnchorChain([headHits, tailHits], maxSpan);
          if (chain) return finalize(chain, "anchor-repair");
        }
      }
    }

    // 5. Edge trimming (up to 5 words total, min 60% of quote)
    const minSlice = Math.max(2, Math.ceil(qLen * 0.6));
    if (qLen >= minSlice + 1) {
      for (let trim = 1; trim <= Math.min(5, qLen - minSlice); trim++) {
        for (let head = 0; head <= trim; head++) {
          const tail = trim - head;
          if (head + tail >= qLen) continue;
          const slice = qWords.slice(head, qLen - tail);
          if (slice.length < minSlice) continue;
          const hits = findAllWordSlices(viewNoFn.words, viewNoFn.idxs, slice);
          if (hits.length > 0) return finalize(hits[0], "trimmed");
        }
      }
    }

    // 6. Fuzzy word-level LCS over sliding windows (threshold >= 0.72)
    if (qLen >= 4) {
      const pWords = viewNoFn.words;
      const pIdx = viewNoFn.idxs;
      const lcsLen = (a, b) => {
        const prev = new Array(b.length + 1).fill(0);
        const cur = new Array(b.length + 1).fill(0);
        for (let i = 1; i <= a.length; i++) {
          for (let j = 1; j <= b.length; j++) {
            cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
          }
          for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
        }
        return prev[b.length];
      };
      let best = null;
      let bestScore = 0;
      const winMin = Math.max(1, qLen - 3);
      const winMax = qLen + 3;
      for (let i = 0; i < pWords.length; i++) {
        for (let w = winMin; w <= winMax && i + w <= pWords.length; w++) {
          const lcs = lcsLen(qWords, pWords.slice(i, i + w));
          const score = (2 * lcs) / (qLen + w);
          if (score > bestScore) {
            bestScore = score;
            best = { startToken: pIdx[i], endToken: pIdx[i + w - 1] };
          }
        }
      }
      if (best && bestScore >= 0.72) return finalize(best, "lcs");
    }

    // 7. Single-sentence fallback (never highlights the entire paragraph!)
    if (opts.allowSentenceFallback !== false) {
      const qSig = new Set(qWords.filter((w) => w.length >= 3));
      if (qSig.size >= 2) {
        const sentences = [];
        let sStart = 0;
        for (let i = 0; i < paraToks.length; i++) {
          const isEnd = /^[.!?]$/.test(paraToks[i]);
          if (isEnd || i === paraToks.length - 1) {
            const nextIsQuoteClose =
              isEnd && i + 1 < paraToks.length && /^[»")]$/.test(paraToks[i + 1]);
            const sEnd = nextIsQuoteClose ? i + 1 : i;
            if (sEnd >= sStart) {
              sentences.push({ startToken: sStart, endToken: sEnd });
            }
            if (nextIsQuoteClose) i++;
            sStart = i + 1;
          }
        }
        if (sentences.length >= 2) {
          let bestSent = null;
          let bestScore = 0;
          for (const sent of sentences) {
            const sentWords = new Set();
            for (let t = sent.startToken; t <= sent.endToken; t++) {
              const w = normP[t].replace(/[^a-z0-9]/g, "");
              if (w.length >= 3) sentWords.add(w);
            }
            if (sentWords.size < 2) continue;
            let common = 0;
            for (const w of qSig) if (sentWords.has(w)) common++;
            const score = common / qSig.size;
            if (score > bestScore) {
              bestScore = score;
              bestSent = sent;
            }
          }
          if (bestSent && bestScore >= 0.55) {
            return finalize(bestSent, "sentence");
          }
        }
      }
    }

    return null;
  }

  /**
   * Build an ultra-compact, token-efficient prompt embedding REAL wol.jw.org articles.
   */
  function generateDetailedPromptFromWol(articles, opts = {}) {
    const selected = (articles || []).filter((a) => a && a.enabled !== false);
    if (selected.length === 0) {
      return generateMonthPrepPrompt(opts);
    }

    const highlightStyle = opts.highlightStyle || "natural";
    const monoColor = parseColorIndex(opts.monoColor || 1);
    const answerStyle = opts.answerStyle || "natural";
    const includeNotes = opts.includeNotes !== false;

    let totalFields = 0;
    let totalBodyParas = 0;

    const sections = selected
      .map((art, idx) => {
        const loc = art.location || {};
        const ks = String(loc.keySymbol || "w").toLowerCase();
        const weekShort = String(art.week || "").replace(/^Semaine\s+/i, "Sem. ");
        const reading = extractBibleReadingFromMwb(art);
        const titleClean = healWolTextForPrompt(loc.title || art.url || "");
        const headerParts = [`## A${idx + 1}`, `doc=${loc.documentId}`, ks];
        if (weekShort) headerParts.push(weekShort);
        if (titleClean) headerParts.push(titleClean);
        if (reading) headerParts.push(`Lecture:${reading}`);

        const classified = classifyArticleParagraphs(art);
        const emittedFieldTags = new Set();
        const lines = [];

        for (const c of classified) {
          if (c.role === "meta") continue;
          if (c.role === "caption") {
            lines.push(`C${c.pid}: ${c.promptText}`);
            continue;
          }
          if (c.role === "heading") {
            lines.push(`#${c.pid}: ${c.promptText}`);
            continue;
          }
          if (c.role === "question") {
            if (c.fields.length > 0) {
              const tags = c.fields.map((f) => {
                emittedFieldTags.add(f.textTag);
                totalFields++;
                if (isPearlsQuestion(f.questionText || c.promptText)) {
                  return `${f.textTag}|PERLES:${reading || "lecture de la semaine"}`;
                }
                return f.textTag;
              });
              lines.push(`Q${c.pid}[${tags.join(",")}]: ${c.promptText}`);
            } else {
              lines.push(`Q${c.pid}: ${c.promptText}`);
            }
            continue;
          }
          totalBodyParas++;
          lines.push(`P${c.pid}: ${c.promptText}`);
        }

        // Orphan textFields whose questionPid was not matched to a paragraph
        for (const f of art.textFields || []) {
          if (!f || emittedFieldTags.has(f.textTag)) continue;
          totalFields++;
          const q = healWolTextForPrompt(f.questionText || f.label || "Réponse").slice(0, 180);
          const pearlFlag = isPearlsQuestion(q)
            ? `|PERLES:${reading || "lecture de la semaine"}`
            : "";
          lines.push(`F[${f.textTag}${pearlFlag}]: ${q}`);
        }

        // Images (alt text only, concise)
        const images = (art.images || []).filter((im) => im && im.alt && String(im.alt).trim());
        for (const im of images) {
          lines.push(`IMG: ${healWolTextForPrompt(im.alt)}`);
        }

        return `${headerParts.join(" | ")}\n${lines.join("\n")}`;
      })
      .join("\n\n");

    const sampleDoc =
      (selected[0].location && selected[0].location.documentId) || 2026566;
    const sampleBody =
      classifyArticleParagraphs(selected[0]).find((c) => c.highlightable) || { pid: 7 };
    const sampleField =
      (selected[0].textFields && selected[0].textFields[0] && selected[0].textFields[0].textTag) ||
      "tt47";
    const sampleColor = highlightStyle === "mono" ? monoColor : 1;
    const sampleNotesPart = includeNotes
      ? `,"n":[[${sampleBody.pid},"Titre court","Idée utile et non redondante."]]`
      : "";
    const notesRule = includeNotes
      ? `- **Notes (\`n\`)** : 1 à 3 notes courtes et vraiment utiles par article (verset parallèle, angle pratique, résumé d'un \`SUJET DE MÉDITATION\`) sous forme \`[pid,"Titre","Contenu"]\`. **Aucune note pour les images** (ajoutées automatiquement).`
      : `- **Notes (\`n\`)** : ne pas inclure le champ \`"n"\` (économie de tokens).`;

    return `Prépare ${selected.length} article(s) JW Library (${totalBodyParas} paragraphes \`P\`, ${totalFields} champs \`[ttXX]\`).
Légende : \`#pid\`=titre, \`Qpid\`=question, \`Ppid\`=corps surlignable, \`[ttXX]\`=champ à remplir, \`IMG\`=illustration.

RÈGLES :
- **Surlignages (\`h\`)** : UNIQUEMENT sur des lignes \`Ppid\` (jamais \`#\`, \`Q\`, \`C\`, \`IMG\`).
  - Couvre **chaque paragraphe d'étude** (en \`w\` : chaque paragraphe numéroté ; en \`wcg\`/\`lff\` : chaque paragraphe porteur d'une leçon ou réponse ; en \`mwb\` : chaque idée clé).
  - **1 à 2 passages naturels par paragraphe** (6–25 mots chacun : jamais tout le paragraphe, jamais 1–2 mots isolés). Pour les questions \`a)\`/\`b)\` ou paragraphes longs (>90 mots), mets 2 surlignages distincts.
  - Format économique : \`[pid, couleur, "citation"]\`. Si >8 mots, écris \`"3-4 premiers mots…3-4 derniers mots"\` copiés **mot pour mot** du paragraphe (jamais de reformulation). Sinon copie mot pour mot.
  - ${buildPaletteInstruction(highlightStyle, monoColor)}
- **Réponses (\`f\`)** : remplis **100 % des \`[ttXX]\`** (${totalFields} clés exactes).
  - ${buildAnswerInstruction(answerStyle)}
  - Pour \`a)\`/\`b)\`, réponds clairement à chaque partie (\`a) …\\nb) …\`). Si la question renvoie à une illustration, appuie-toi sur \`IMG\`.
  - Si un champ est marqué \`|PERLES:…\`, donne **2 perles distinctes** tirées des chapitres indiqués, **3 phrases complètes chacune**, en commençant chaque perle par \`Livre chap:verset(s) : …\`, séparées par \`\\n\`.
${notesRule}
- **Zéro mention d'IA** : aucune étiquette, aucun préfixe (« Prép IA », « IA », « Voici ma réponse ») ni remarque méta.
- Réponds **UNIQUEMENT** avec ce JSON compact v2 (sans texte autour) :

\`\`\`json
{"format":"jw-prep-pack","v":2,"items":[{"d":${sampleDoc},"h":[[${sampleBody.pid},${sampleColor},"début exact…fin exacte"]],"f":{"${sampleField}":"Réponse naturelle."}${sampleNotesPart}}]}
\`\`\`

---
${sections}`;
  }

  function extractJsonObjects(rawText) {
    const results = [];
    const text = String(rawText || "").trim();
    if (!text) return results;

    const fencedRe = /```(?:json)?\s*([\s\S]*?)```/gi;
    const fencedMatches = [];
    let fm;
    while ((fm = fencedRe.exec(text)) !== null) {
      fencedMatches.push(fm[1].trim());
    }
    if (fencedMatches.length > 0) return fencedMatches;

    // Otherwise scan for balanced top-level { ... } objects respecting strings/escapes
    let depth = 0;
    let start = -1;
    let inStr = false;
    let esc = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === "{") {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === "}") {
        if (depth > 0) {
          depth--;
          if (depth === 0 && start !== -1) {
            results.push(text.slice(start, i + 1));
            start = -1;
          }
        }
      }
    }

    if (results.length === 0) results.push(text);
    return results;
  }

  function safeJsonParse(chunk) {
    const cleaned = String(chunk || "")
      .trim()
      .replace(/,\s*([}\]])/g, "$1");
    try {
      return JSON.parse(cleaned);
    } catch (err) {
      const looksTruncated = cleaned.startsWith("{") && !cleaned.endsWith("}");
      if (looksTruncated) {
        throw new Error(
          `JSON tronqué (la réponse semble coupée avant la fin). Essayez de préparer semaine par semaine pour réduire la taille de réponse.`
        );
      }
      throw new Error(`JSON invalide : ${err.message}`);
    }
  }

  function normalizeHighlightEntry(hl) {
    if (Array.isArray(hl)) {
      if (hl.length >= 3) {
        return {
          paragraph: Number(hl[0]),
          colorIndex: parseColorIndex(hl[1]),
          quote: String(hl[2] == null ? "" : hl[2]).trim(),
        };
      }
      if (hl.length === 2) {
        return {
          paragraph: Number(hl[0]),
          colorIndex: 1,
          quote: String(hl[1] == null ? "" : hl[1]).trim(),
        };
      }
      return null;
    }
    if (hl && typeof hl === "object") {
      return {
        paragraph: Number(hl.paragraph != null ? hl.paragraph : hl.identifier != null ? hl.identifier : hl.pid),
        blockType: hl.blockType != null ? Number(hl.blockType) : 1,
        colorIndex: parseColorIndex(hl.colorIndex != null ? hl.colorIndex : hl.color),
        quote: hl.quote != null ? String(hl.quote).trim() : "",
        startToken: hl.startToken != null ? Number(hl.startToken) : null,
        endToken: hl.endToken != null ? Number(hl.endToken) : null,
      };
    }
    return null;
  }

  function normalizeInputFieldEntry(rawTag, rawValue) {
    const textTag = String(rawTag || "").trim();
    if (!textTag) return { field: null, cleaned: 0 };
    const san = sanitizeTextNoAi(rawValue, { stripLeadingAnswerPrefix: true });
    return {
      field: { textTag, value: san.text },
      cleaned: san.cleaned,
    };
  }

  function normalizeNoteEntry(n) {
    let rawTitle = "";
    let rawContent = "";
    let blockIdentifier = null;
    let rawTags = [];

    if (Array.isArray(n)) {
      blockIdentifier = n[0] != null && Number.isFinite(Number(n[0])) ? Number(n[0]) : null;
      rawTitle = n[1] != null ? String(n[1]) : "";
      rawContent = n[2] != null ? String(n[2]) : "";
      rawTags = Array.isArray(n[3]) ? n[3] : [];
    } else if (n && typeof n === "object") {
      rawTitle = n.title != null ? String(n.title) : "";
      rawContent = n.content != null ? String(n.content) : "";
      if (n.blockIdentifier != null && Number.isFinite(Number(n.blockIdentifier))) {
        blockIdentifier = Number(n.blockIdentifier);
      } else if (n.pid != null && Number.isFinite(Number(n.pid))) {
        blockIdentifier = Number(n.pid);
      }
      rawTags = Array.isArray(n.tags) ? n.tags : [];
    } else {
      return { note: null, cleaned: 0 };
    }

    const tSan = sanitizeTextNoAi(rawTitle);
    const cSan = sanitizeTextNoAi(rawContent);
    const tagSan = sanitizeTagList(rawTags);
    const cleaned = tSan.cleaned + cSan.cleaned + tagSan.removedCount;
    if (!tSan.text && !cSan.text) return { note: null, cleaned };

    return {
      note: {
        title: tSan.text,
        content: cSan.text,
        blockIdentifier,
        tags: tagSan.tags,
      },
      cleaned,
    };
  }

  function mergePrepPacks(basePack, extraPack) {
    if (!basePack) return extraPack;
    if (!extraPack) return basePack;

    const mergedItems = basePack.items.map((it) => Object.assign({}, it));
    const idxByDoc = new Map();
    mergedItems.forEach((it, idx) => {
      const docId = it.location && it.location.documentId;
      if (docId != null) idxByDoc.set(Number(docId), idx);
    });

    for (const incoming of extraPack.items || []) {
      const docId = incoming.location && incoming.location.documentId;
      if (docId != null && idxByDoc.has(Number(docId))) {
        const target = mergedItems[idxByDoc.get(Number(docId))];
        const existingHlKeys = new Set(
          (target.highlights || []).map((h) => `${h.paragraph}|${h.quote || ""}|${h.startToken ?? ""}|${h.endToken ?? ""}`)
        );
        const hlList = (target.highlights || []).slice();
        for (const h of incoming.highlights || []) {
          const k = `${h.paragraph}|${h.quote || ""}|${h.startToken ?? ""}|${h.endToken ?? ""}`;
          if (!existingHlKeys.has(k)) {
            existingHlKeys.add(k);
            hlList.push(h);
          }
        }
        const fieldMap = new Map((target.inputFields || []).map((f) => [f.textTag, f]));
        for (const f of incoming.inputFields || []) fieldMap.set(f.textTag, f);

        const noteKeys = new Set(
          (target.notes || []).map((n) => `${n.blockIdentifier ?? ""}|${n.title}|${n.content}`)
        );
        const notesList = (target.notes || []).slice();
        for (const n of incoming.notes || []) {
          const k = `${n.blockIdentifier ?? ""}|${n.title}|${n.content}`;
          if (!noteKeys.has(k)) {
            noteKeys.add(k);
            notesList.push(n);
          }
        }

        target.highlights = hlList;
        target.inputFields = Array.from(fieldMap.values());
        target.notes = notesList;
        target.enabled = target.enabled !== false || incoming.enabled !== false;
      } else {
        const newIdx = mergedItems.length;
        mergedItems.push(Object.assign({}, incoming, { index: newIdx }));
        if (docId != null) idxByDoc.set(Number(docId), newIdx);
      }
    }

    mergedItems.forEach((it, idx) => {
      it.index = idx;
    });

    const tagSan = sanitizeTagList([].concat(basePack.defaultTags || [], extraPack.defaultTags || []));
    return {
      format: basePack.format || "jw-prep-pack",
      version: Math.max(basePack.version || 1, extraPack.version || 1),
      month: basePack.month || extraPack.month || "",
      defaultTags: tagSan.tags,
      sanitizedCount: (basePack.sanitizedCount || 0) + (extraPack.sanitizedCount || 0) + tagSan.removedCount,
      items: mergedItems,
    };
  }

  function parsePrepPack(rawText, wolArticles) {
    const text = String(rawText || "").trim();
    if (!text) throw new Error("Collez d'abord un JSON de préparation.");

    const wolByDoc = new Map();
    for (const art of wolArticles || []) {
      const docId = art && art.location && art.location.documentId;
      if (docId != null) wolByDoc.set(Number(docId), art);
    }

    const chunks = extractJsonObjects(text);
    const parsedObjects = chunks.map((chunk) => safeJsonParse(chunk));

    let combined = null;
    for (const obj of parsedObjects) {
      if (!obj || !Array.isArray(obj.items)) {
        throw new Error(
          'Format non reconnu : chaque bloc JSON doit contenir un tableau "items" (format jw-prep-pack).'
        );
      }

      const tagSan = sanitizeTagList(Array.isArray(obj.defaultTags) ? obj.defaultTags : []);
      let sanitizedCount = tagSan.removedCount;
      const normalizedItems = [];

      for (let idx = 0; idx < obj.items.length; idx++) {
        const item = obj.items[idx];
        if (!item || typeof item !== "object") {
          throw new Error(`Élément #${idx + 1} invalide.`);
        }

        // Resolve location (v1 explicit object OR v2 compact docId hydrated from WOL)
        const docKeyRaw = item.d != null ? item.d : item.doc != null ? item.doc : item.documentId;
        const matchedWol =
          docKeyRaw != null && Number.isFinite(Number(docKeyRaw))
            ? wolByDoc.get(Number(docKeyRaw))
            : item.location && item.location.documentId != null
            ? wolByDoc.get(Number(item.location.documentId))
            : null;

        let location = null;
        if (item.location && typeof item.location === "object") {
          location = Object.assign(
            {},
            matchedWol && matchedWol.location ? matchedWol.location : {},
            item.location
          );
        } else if (matchedWol && matchedWol.location) {
          location = Object.assign({}, matchedWol.location);
        } else if (docKeyRaw != null) {
          throw new Error(
            `Élément #${idx + 1} (doc=${docKeyRaw}) : article introuvable. Chargez d'abord les articles WOL du mois correspondant.`
          );
        } else {
          throw new Error(`Élément #${idx + 1} : champ "location" ou "d" (documentId) manquant.`);
        }

        const rawHighlights = Array.isArray(item.h)
          ? item.h
          : Array.isArray(item.highlights)
          ? item.highlights
          : [];
        const highlights = rawHighlights.map(normalizeHighlightEntry).filter(Boolean);

        const inputFields = [];
        const seenTags = new Set();
        const addField = (tag, val) => {
          const { field, cleaned } = normalizeInputFieldEntry(tag, val);
          sanitizedCount += cleaned;
          if (!field || seenTags.has(field.textTag)) return;
          seenTags.add(field.textTag);
          inputFields.push(field);
        };
        if (item.f && !Array.isArray(item.f) && typeof item.f === "object") {
          for (const [k, v] of Object.entries(item.f)) addField(k, v);
        } else if (Array.isArray(item.f)) {
          for (const f of item.f) {
            if (Array.isArray(f) && f.length >= 2) addField(f[0], f[1]);
            else if (f && typeof f === "object") addField(f.textTag || f.tag, f.value);
          }
        }
        if (Array.isArray(item.inputFields)) {
          for (const f of item.inputFields) {
            if (f && typeof f === "object") addField(f.textTag || f.tag, f.value);
          }
        }

        const rawNotes = Array.isArray(item.n)
          ? item.n
          : Array.isArray(item.notes)
          ? item.notes
          : [];
        const notes = [];
        for (const rn of rawNotes) {
          const { note, cleaned } = normalizeNoteEntry(rn);
          sanitizedCount += cleaned;
          if (note) notes.push(note);
        }

        normalizedItems.push({
          index: idx,
          enabled: item.enabled !== false,
          week: item.week || (matchedWol && matchedWol.week) || `Article ${idx + 1}`,
          category: item.category || (matchedWol && matchedWol.category) || "Réunion",
          location,
          highlights,
          inputFields,
          notes,
        });
      }

      const packObj = {
        format: obj.format || "jw-prep-pack",
        version: Number(obj.v || obj.version || 1),
        month: obj.month || "",
        defaultTags: tagSan.tags,
        sanitizedCount,
        items: normalizedItems,
      };
      combined = combined ? mergePrepPacks(combined, packObj) : packObj;
    }

    return combined;
  }

  /**
   * Shared WOL indexing & highlight resolution (used by both previewPrepPack and applyPrepPack)
   */
  function buildWolIndex(wolArticles) {
    const byDoc = new Map();
    for (const art of wolArticles || []) {
      const docId = art && art.location && art.location.documentId;
      if (docId == null) continue;
      const keyDoc = Number(docId);
      const classified = classifyArticleParagraphs(art);
      const pMap = new Map();
      const bodyList = [];
      const excludedPids = new Set();

      for (const c of classified) {
        pMap.set(c.pid, c.text);
        if (c.highlightable) {
          bodyList.push({ pid: c.pid, text: c.text });
        } else {
          excludedPids.add(c.pid);
        }
      }

      const imgs = [];
      for (const im of art.images || []) {
        if (!im || im.alt == null) continue;
        const alt = healWolTextForPrompt(im.alt);
        if (!alt) continue;
        const pid = im.pid != null && Number.isFinite(Number(im.pid)) ? Number(im.pid) : null;
        imgs.push({ pid, alt, caption: im.caption ? healWolTextForPrompt(im.caption) : "" });
      }

      const fieldMap = new Map();
      for (const f of art.textFields || []) {
        if (f && f.textTag) fieldMap.set(f.textTag, f);
      }

      byDoc.set(keyDoc, {
        article: art,
        pMap,
        bodyList,
        excludedPids,
        images: imgs,
        fieldMap,
      });
    }
    return byDoc;
  }

  function applyOverlapGuard(usedList, startToken, endToken, nToks) {
    let s = startToken;
    let e = endToken;
    for (const u of usedList) {
      if (e < u.start || s > u.end) continue;
      const ovStart = Math.max(s, u.start);
      const ovEnd = Math.min(e, u.end);
      const ovLen = ovEnd - ovStart + 1;
      const curLen = e - s + 1;
      const existingLen = u.end - u.start + 1;
      if (ovLen / Math.min(curLen, existingLen) >= 0.75) {
        return { skipped: true };
      }
      // Partial overlap: trim the colliding edge
      if (s < u.start && e >= u.start && e <= u.end) {
        e = u.start - 1;
      } else if (e > u.end && s >= u.start && s <= u.end) {
        s = u.end + 1;
      } else {
        return { skipped: true };
      }
      if (e - s + 1 < 2) return { skipped: true };
    }
    if (s < 0 || e < s || (nToks > 0 && e >= nToks)) return { skipped: true };
    return { skipped: false, startToken: s, endToken: e };
  }

  function findParagraphForQuote(docCtx, quote, preferPid) {
    if (!docCtx || !docCtx.bodyList || !quote) return null;
    for (const strict of [true, false]) {
      for (const p of docCtx.bodyList) {
        if (p.pid === preferPid) continue;
        const r = resolveQuoteToTokens(p.text, quote, { strict, allowSentenceFallback: false });
        if (!r) continue;
        if (!strict && r.endToken - r.startToken < 1) continue;
        return { pid: p.pid, range: r, text: p.text };
      }
    }
    return null;
  }

  function resolveSingleHighlight(hl, docCtx, usedRangesByBlock, monoColorOverride) {
    const colorIndex = monoColorOverride
      ? parseColorIndex(monoColorOverride)
      : parseColorIndex(hl.colorIndex != null ? hl.colorIndex : hl.color);
    const blockType = hl.blockType != null ? Number(hl.blockType) : 1;
    let identifier = Number(hl.paragraph != null ? hl.paragraph : hl.identifier);
    if (!Number.isFinite(identifier) || identifier <= 0) {
      return { status: "invalid", colorIndex, blockType, identifier, quote: String(hl.quote || "") };
    }

    const quote = hl.quote != null ? String(hl.quote).trim() : "";
    let pText = docCtx ? docCtx.pMap.get(identifier) : null;
    let startToken = hl.startToken != null ? Number(hl.startToken) : null;
    let endToken = hl.endToken != null ? Number(hl.endToken) : null;
    let hasTokens =
      Number.isFinite(startToken) &&
      Number.isFinite(endToken) &&
      startToken >= 0 &&
      endToken >= startToken;
    let repaired = false;
    let method = hasTokens ? "tokens" : "";

    // Never highlight titles, headings, questions, captions or metadata
    if (docCtx && docCtx.excludedPids.has(identifier)) {
      const moved = quote ? findParagraphForQuote(docCtx, quote, identifier) : null;
      if (moved) {
        identifier = moved.pid;
        pText = moved.text;
        startToken = moved.range.startToken;
        endToken = moved.range.endToken;
        hasTokens = true;
        repaired = true;
        method = moved.range.method;
      } else {
        return {
          status: "skipped-title",
          colorIndex,
          blockType,
          identifier,
          quote,
        };
      }
    }

    // Clamp & polish explicit token ranges against real paragraph tokens
    if (hasTokens && pText) {
      const toks = tokenizeForJw(pText);
      if (toks.length > 0) {
        if (startToken >= toks.length) {
          hasTokens = false;
        } else {
          const polished = polishTokenRange(toks, startToken, endToken);
          if (polished) {
            startToken = polished.startToken;
            endToken = polished.endToken;
          } else {
            hasTokens = false;
          }
        }
      }
    }

    // Resolve quote to exact token range
    if (!hasTokens && quote) {
      if (pText) {
        const resolved = resolveQuoteToTokens(pText, quote);
        if (resolved) {
          startToken = resolved.startToken;
          endToken = resolved.endToken;
          hasTokens = true;
          method = resolved.method;
        }
      }
      if (!hasTokens && docCtx) {
        const found = findParagraphForQuote(docCtx, quote, identifier);
        if (found) {
          identifier = found.pid;
          pText = found.text;
          startToken = found.range.startToken;
          endToken = found.range.endToken;
          hasTokens = true;
          repaired = true;
          method = found.range.method;
        }
      }
    }

    // Only fall back to whole paragraph if NO quote was given and paragraph is short (<= 20 words)
    if (!hasTokens && !quote && pText) {
      const toks = tokenizeForJw(pText);
      if (toks.length > 0 && toks.length <= 25) {
        startToken = 0;
        endToken = toks.length - 1;
        hasTokens = true;
        method = "short-para";
      }
    }

    if (!hasTokens) {
      return {
        status: "unresolved",
        colorIndex,
        blockType,
        identifier,
        quote,
      };
    }

    const toks = pText ? tokenizeForJw(pText) : [];
    const blockKey = `${blockType}:${identifier}`;
    if (!usedRangesByBlock.has(blockKey)) usedRangesByBlock.set(blockKey, []);
    const usedList = usedRangesByBlock.get(blockKey);

    const guarded = applyOverlapGuard(usedList, startToken, endToken, toks.length);
    if (guarded.skipped) {
      return {
        status: "overlap-skipped",
        colorIndex,
        blockType,
        identifier,
        quote,
      };
    }

    startToken = guarded.startToken;
    endToken = guarded.endToken;
    usedList.push({ start: startToken, end: endToken });

    const matchedText = toks.length
      ? formatTokensReadable(toks, startToken, endToken)
      : quote || `tokens ${startToken}–${endToken}`;

    return {
      status: repaired ? "repaired" : method === "sentence" ? "sentence" : "resolved",
      colorIndex,
      blockType,
      identifier,
      startToken,
      endToken,
      quote,
      method,
      matchedText,
    };
  }

  function previewPrepPack(pack, options) {
    const opts = Object.assign(
      {
        wolArticles: [],
        monoColorOverride: null,
        autoImageNotes: true,
      },
      options || {}
    );
    const wolIndex = buildWolIndex(opts.wolArticles);
    const totals = {
      enabledItems: 0,
      resolved: 0,
      repaired: 0,
      sentenceFallback: 0,
      skippedTitle: 0,
      overlapSkipped: 0,
      unresolved: 0,
      fieldsTotal: 0,
      fieldsExpected: 0,
      fieldsMissing: 0,
      notesTotal: 0,
      imageNotesTotal: 0,
      sanitizedCount: (pack && pack.sanitizedCount) || 0,
    };

    const items = (pack && pack.items ? pack.items : []).map((item) => {
      const docId = item.location && item.location.documentId != null ? Number(item.location.documentId) : null;
      const docCtx = docId != null ? wolIndex.get(docId) : null;
      const usedRanges = new Map();

      const hlPreviews = (item.highlights || []).map((hl) =>
        resolveSingleHighlight(hl, docCtx, usedRanges, opts.monoColorOverride)
      );

      const fieldPreviews = (item.inputFields || []).map((f) => {
        const meta = docCtx ? docCtx.fieldMap.get(f.textTag) : null;
        return {
          textTag: f.textTag,
          value: f.value,
          question: meta ? healWolTextForPrompt(meta.questionText || meta.label || "") : "",
        };
      });

      const providedTags = new Set(fieldPreviews.map((f) => f.textTag));
      const missingFields = [];
      if (docCtx) {
        for (const [tag, meta] of docCtx.fieldMap.entries()) {
          if (!providedTags.has(tag)) {
            missingFields.push({
              textTag: tag,
              question: healWolTextForPrompt(meta.questionText || meta.label || ""),
            });
          }
        }
      }

      const imageNotesCount =
        opts.autoImageNotes !== false && docCtx
          ? docCtx.images.filter((im) => im.pid != null && im.alt).length
          : 0;

      if (item.enabled !== false) {
        totals.enabledItems++;
        for (const hp of hlPreviews) {
          if (hp.status === "resolved") totals.resolved++;
          else if (hp.status === "repaired") {
            totals.resolved++;
            totals.repaired++;
          } else if (hp.status === "sentence") {
            totals.resolved++;
            totals.sentenceFallback++;
          } else if (hp.status === "skipped-title") totals.skippedTitle++;
          else if (hp.status === "overlap-skipped") totals.overlapSkipped++;
          else totals.unresolved++;
        }
        totals.fieldsTotal += fieldPreviews.length;
        totals.fieldsExpected += docCtx ? docCtx.fieldMap.size : fieldPreviews.length;
        totals.fieldsMissing += missingFields.length;
        totals.notesTotal += (item.notes || []).length;
        totals.imageNotesTotal += imageNotesCount;
      }

      return {
        index: item.index,
        enabled: item.enabled !== false,
        week: item.week,
        category: item.category,
        title: (item.location && item.location.title) || (item.location && item.location.keySymbol) || "Article",
        docId,
        keySymbol: (item.location && item.location.keySymbol) || "",
        issueTagNumber: (item.location && item.location.issueTagNumber) || 0,
        highlights: hlPreviews,
        inputFields: fieldPreviews,
        missingFields,
        notes: item.notes || [],
        imageNotesCount,
      };
    });

    return { totals, items };
  }

  async function applyPrepPack(backup, pack, options, SQL, JSZipLib) {
    const opts = Object.assign(
      {
        overwriteInputFields: false,
        addDefaultTags: false,
        autoImageNotes: true,
        customTags: [],
        monoColorOverride: null,
        wolArticles: [],
      },
      options || {}
    );

    const wolIndex = buildWolIndex(opts.wolArticles);
    const customTagSan = sanitizeTagList(opts.customTags);
    const packTagSan = opts.addDefaultTags
      ? sanitizeTagList(pack.defaultTags)
      : { tags: [], removedCount: 0 };
    const finalDefaultTags = sanitizeTagList([].concat(customTagSan.tags, packTagSan.tags));

    const summary = {
      locationsCreated: 0,
      highlightsAdded: 0,
      highlightsSkipped: 0,
      quotesResolved: 0,
      highlightsRepaired: 0,
      highlightsSentence: 0,
      highlightsOnTitleOrQuestion: 0,
      highlightsOverlapSkipped: 0,
      highlightsUnresolved: 0,
      inputFieldsAdded: 0,
      inputFieldsUpdated: 0,
      inputFieldsSkipped: 0,
      notesAdded: 0,
      notesSkipped: 0,
      imageNotesAdded: 0,
      tagsLinked: 0,
      sanitizedCount:
        (pack.sanitizedCount || 0) +
        customTagSan.removedCount +
        packTagSan.removedCount +
        finalDefaultTags.removedCount,
      unresolved: [],
    };

    const updatedBackup = await applyMutation(
      backup,
      (db) => {
        const defaultTagIds = [];
        for (const t of finalDefaultTags.tags) {
          const id = findOrCreateTag(db, t, 1);
          if (id != null) defaultTagIds.push(id);
        }

        const addNoteRecord = (locId, n, attachDefaults = true) => {
          const tSan = sanitizeTextNoAi(n && n.title);
          const cSan = sanitizeTextNoAi(n && n.content);
          summary.sanitizedCount += tSan.cleaned + cSan.cleaned;
          const title = tSan.text;
          const content = cSan.text;
          if (!title && !content) return false;
          const biRaw =
            n && n.blockIdentifier != null && Number.isFinite(Number(n.blockIdentifier))
              ? Number(n.blockIdentifier)
              : null;
          const blockIdentifier = biRaw;
          const blockType = blockIdentifier != null ? 1 : 0;

          const dup = queryOne(
            db,
            `SELECT NoteId FROM Note
             WHERE COALESCE(LocationId,-1) = ?
               AND COALESCE(Title,'') = ?
               AND COALESCE(Content,'') = ?
               AND BlockType = ?
               AND COALESCE(BlockIdentifier,-1) = COALESCE(?, -1)`,
            [locId, title, content, blockType, blockIdentifier]
          );
          if (dup) {
            summary.notesSkipped++;
            return false;
          }

          const nowIso = formatIsoUtc(new Date());
          db.run(
            `INSERT INTO Note (Guid, UserMarkId, LocationId, Title, Content, LastModified, Created, BlockType, BlockIdentifier)
             VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
            [uuidv4(), locId, title, content, nowIso, nowIso, blockType, blockIdentifier]
          );
          const noteId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
          summary.notesAdded++;

          const tagIds = new Set(attachDefaults ? defaultTagIds : []);
          if (n && Array.isArray(n.tags)) {
            const nTagSan = sanitizeTagList(n.tags);
            summary.sanitizedCount += nTagSan.removedCount;
            for (const tn of nTagSan.tags) {
              const tid = findOrCreateTag(db, tn, 1);
              if (tid != null) tagIds.add(tid);
            }
          }
          for (const tid of tagIds) {
            if (attachTagToNote(db, tid, noteId)) summary.tagsLinked++;
          }
          return true;
        };

        for (const item of pack.items) {
          if (item.enabled === false) continue;

          const baseLoc = Object.assign({}, item.location || {});
          const hlLoc = findOrCreateLocation(
            db,
            Object.assign({}, baseLoc, {
              mepsLanguage:
                baseLoc.mepsLanguage != null
                  ? baseLoc.mepsLanguage
                  : baseLoc.MepsLanguage != null
                  ? baseLoc.MepsLanguage
                  : 3,
              title: baseLoc.title || baseLoc.Title || null,
            })
          );
          const ifLoc = findOrCreateLocation(
            db,
            Object.assign({}, baseLoc, {
              mepsLanguage: null,
              MepsLanguage: null,
              title: null,
              Title: null,
            })
          );
          if (hlLoc.created) summary.locationsCreated++;
          if (ifLoc.created) summary.locationsCreated++;
          const locationId = hlLoc.locationId;
          const inputLocationId = ifLoc.locationId;

          // Seed overlap guard with existing highlights already in userData.db for this location
          const usedRanges = new Map();
          const existingRanges = queryAll(
            db,
            `SELECT br.BlockType, br.Identifier, br.StartToken, br.EndToken
             FROM BlockRange br
             JOIN UserMark um ON br.UserMarkId = um.UserMarkId
             WHERE um.LocationId = ?
               AND br.StartToken IS NOT NULL
               AND br.EndToken IS NOT NULL`,
            [locationId]
          );
          for (const er of existingRanges) {
            const bk = `${er.BlockType}:${er.Identifier}`;
            if (!usedRanges.has(bk)) usedRanges.set(bk, []);
            usedRanges.get(bk).push({ start: Number(er.StartToken), end: Number(er.EndToken) });
          }

          const docId =
            item.location && item.location.documentId != null
              ? Number(item.location.documentId)
              : null;
          const docCtx = docId != null ? wolIndex.get(docId) : null;

          for (const hl of item.highlights || []) {
            const res = resolveSingleHighlight(hl, docCtx, usedRanges, opts.monoColorOverride);
            if (res.status === "invalid") {
              summary.highlightsSkipped++;
              continue;
            }
            if (res.status === "skipped-title") {
              summary.highlightsOnTitleOrQuestion++;
              continue;
            }
            if (res.status === "overlap-skipped") {
              summary.highlightsOverlapSkipped++;
              summary.highlightsSkipped++;
              continue;
            }
            if (res.status === "unresolved") {
              summary.highlightsUnresolved++;
              if (summary.unresolved.length < 40) {
                summary.unresolved.push({
                  documentId: docId,
                  paragraph: res.identifier,
                  quote: String(res.quote || "").slice(0, 120),
                });
              }
              continue;
            }

            if (res.quote) summary.quotesResolved++;
            if (res.status === "repaired") summary.highlightsRepaired++;
            if (res.status === "sentence") summary.highlightsSentence++;

            db.run(
              "INSERT INTO UserMark (ColorIndex, LocationId, StyleIndex, UserMarkGuid, Version) VALUES (?, ?, 0, ?, 1)",
              [res.colorIndex, locationId, uuidv4()]
            );
            const umId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
            db.run(
              "INSERT INTO BlockRange (BlockType, Identifier, StartToken, EndToken, UserMarkId) VALUES (?, ?, ?, ?, ?)",
              [res.blockType, res.identifier, res.startToken, res.endToken, umId]
            );
            summary.highlightsAdded++;
          }

          // InputFields (sanitized against any AI prefix/suffix)
          for (const field of item.inputFields || []) {
            const textTag = String(field.textTag || "").trim();
            if (!textTag) continue;
            const vSan = sanitizeTextNoAi(field.value, { stripLeadingAnswerPrefix: true });
            summary.sanitizedCount += vSan.cleaned;
            const value = vSan.text;

            const existing = queryOne(
              db,
              "SELECT Value FROM InputField WHERE LocationId = ? AND TextTag = ?",
              [inputLocationId, textTag]
            );
            if (!existing) {
              db.run(
                "INSERT INTO InputField (LocationId, TextTag, Value) VALUES (?, ?, ?)",
                [inputLocationId, textTag, value]
              );
              summary.inputFieldsAdded++;
            } else if (existing.Value === value) {
              summary.inputFieldsSkipped++;
            } else if (opts.overwriteInputFields || !String(existing.Value || "").trim()) {
              db.run(
                "UPDATE InputField SET Value = ? WHERE LocationId = ? AND TextTag = ?",
                [value, inputLocationId, textTag]
              );
              summary.inputFieldsUpdated++;
            } else {
              summary.inputFieldsSkipped++;
            }
          }

          // Notes (sanitized, optional custom tags only)
          for (const n of item.notes || []) {
            addNoteRecord(locationId, n, true);
          }

          // Automatic « Image » notes (no extra tags polluting the Tag table)
          if (opts.autoImageNotes !== false && docCtx && docCtx.images.length > 0) {
            for (const im of docCtx.images) {
              if (im.pid == null || !im.alt) continue;
              const already = queryOne(
                db,
                `SELECT NoteId FROM Note
                 WHERE COALESCE(LocationId,-1) = ?
                   AND BlockType = 1
                   AND COALESCE(BlockIdentifier,-1) = ?
                   AND (Content = ? OR Title = 'Image')`,
                [locationId, im.pid, im.alt]
              );
              if (already) {
                summary.notesSkipped++;
                continue;
              }
              if (
                addNoteRecord(
                  locationId,
                  {
                    title: "Image",
                    content: im.alt,
                    blockIdentifier: im.pid,
                    tags: [],
                  },
                  false
                )
              ) {
                summary.imageNotesAdded++;
              }
            }
          }
        }
      },
      SQL,
      JSZipLib
    );

    return { backup: updatedBackup, summary };
  }

  return {
    COLOR_MAP,
    readFullBackup,
    exportToCsv,
    exportToJson,
    exportToTxt,
    exportToXlsxBytes,
    exportAllCsvZipBytes,
    exportDecomposedZipBytes,
    applyMutation,
    findOrCreateLocation,
    findOrCreateTag,
    attachTagToNote,
    getWeeksOfMonth,
    healWolText,
    classifyArticleParagraphs,
    isReferenceOnlyArticle,
    estimateTokens,
    sanitizeTextNoAi,
    sanitizeTagList,
    generateMonthPrepPrompt,
    generateDetailedPromptFromWol,
    tokenizeForJw,
    resolveQuoteToTokens,
    buildSampleMonthPrep,
    parsePrepPack,
    mergePrepPacks,
    previewPrepPack,
    applyPrepPack,
    uuidv4,
  };
});
