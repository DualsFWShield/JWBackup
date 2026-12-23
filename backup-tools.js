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
        deviceName: sourceBackup.deviceName || "JW Library Backup Manipulation",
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
   * AI Monthly Meeting Prep helpers
   */
  function getWeeksOfMonth(yearMonth) {
    const [yStr, mStr] = String(yearMonth || "2026-12").split("-");
    const year = Number(yStr) || 2026;
    const month = (Number(mStr) || 12) - 1; // 0-based
    const first = new Date(Date.UTC(year, month, 1));
    const last = new Date(Date.UTC(year, month + 1, 0));

    const weeks = [];
    // Find first Monday on or before the 1st of the month (or start at day 1)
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

  function generateMonthPrepPrompt(opts) {
    const month = opts.month || "2026-12";
    const issueTag = Number(month.replace("-", "") + "00");
    const lang = opts.mepsLanguage != null ? Number(opts.mepsLanguage) : 3;
    const weeks = getWeeksOfMonth(month);
    const includeMwb = opts.includeMwb !== false;
    const includeW = opts.includeW !== false;
    const includeLff = opts.includeLff !== false;

    const types = [];
    if (includeMwb) types.push('Réunion Vie et ministère (`keySymbol: "mwb"`)');
    if (includeW) types.push('Tour de Garde d\'étude (`keySymbol: "w"`)');
    if (includeLff) types.push('Étude biblique (`keySymbol: "lff"` ou autre livre)');

    return `Tu es un assistant d'étude biblique pour JW Library.
Prépare le mois complet **${month}** (${weeks.length} semaines) :
${weeks.map((w, i) => `  ${i + 1}. ${w.label}`).join("\n")}

Types de réunions à préparer :
${types.map((t) => `- ${t}`).join("\n")}

Renvoyez **UNIQUEMENT** un objet JSON valide au format \`jw-prep-pack\` ci-dessous (pas de texte autour) :

\`\`\`json
{
  "format": "jw-prep-pack",
  "version": 1,
  "month": "${month}",
  "defaultTags": ["Prép IA", "${month}"],
  "items": [
    {
      "week": "${weeks[0] ? weeks[0].label : "Semaine 1"}",
      "category": "Tour de Garde",
      "location": {
        "keySymbol": "w",
        "documentId": 202600001,
        "issueTagNumber": ${issueTag},
        "mepsLanguage": ${lang},
        "type": 0,
        "title": "Tour de Garde — Titre de l'article"
      },
      "highlights": [
        { "paragraph": 1, "startToken": 0, "endToken": 12, "color": "Jaune", "reason": "Idée principale" },
        { "paragraph": 3, "startToken": 5, "endToken": 18, "color": "Vert", "reason": "Réponse à la question" }
      ],
      "inputFields": [
        { "textTag": "tt14", "value": "Réponse brève et naturelle prête pour la réunion." }
      ],
      "notes": [
        { "title": "Points clés", "content": "Résumé court + application pratique.", "blockIdentifier": 1, "tags": ["Réponse"] }
      ]
    }
  ]
}
\`\`\`

Consignes :
- Couleurs autorisées pour \`color\` : \`Jaune\` (1), \`Vert\` (2), \`Bleu\` (3), \`Rose\` (4), \`Orange\` (5), \`Violet\` (6).
- Remplis chaque semaine du mois (${weeks.length} semaines).
- Utilise les \`documentId\` et \`textTag\` réels de la publication si tu les connais (ou laisse un placeholder clair que je pourrai ajuster avant import).
- Réponses courtes, naturelles et faciles à exprimer avec mes propres mots.`;
  }

  function buildSampleMonthPrep(month, mepsLanguage = 3) {
    const cleanMonth = String(month || "2026-12");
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
          {
            paragraph: 2,
            startToken: 0,
            endToken: 10,
            color: "Jaune",
            reason: "Trésors de la Parole de Dieu — idée principale",
          },
          {
            paragraph: 5,
            startToken: 4,
            endToken: 15,
            color: "Bleu",
            reason: "Perle spirituelle à commenter",
          },
        ],
        inputFields: [
          {
            textTag: "tt14",
            value: `Réponse semaine ${n} : ce récit souligne la patience et la fidélité de Jéhovah.`,
          },
          {
            textTag: "tt19",
            value: `Application semaine ${n} : encourager un membre de l'assemblée après la réunion.`,
          },
        ],
        notes: [
          {
            title: `Perle spirituelle — Sem. ${n}`,
            content: `Idée brève pour le commentaire (${w.label}) : rester simple et centré sur le verset.`,
            blockIdentifier: 5,
            tags: ["Perle"],
          },
        ],
      });

      items.push({
        week: w.label,
        category: "Tour de Garde",
        location: {
          keySymbol: "w",
          documentId: baseDoc + 200 + idx,
          issueTagNumber: issueTag,
          mepsLanguage,
          type: 0,
          title: `Tour de Garde — Étude sem. ${n} (${cleanMonth})`,
        },
        highlights: [
          {
            paragraph: 1,
            startToken: 0,
            endToken: 11,
            color: "Jaune",
            reason: "Introduction / idée clé",
          },
          {
            paragraph: 4,
            startToken: 0,
            endToken: 14,
            color: "Vert",
            reason: "Réponse directe à la question",
          },
        ],
        inputFields: [
          {
            textTag: "tt15",
            value: `Révision sem. ${n} : confiance en Jéhovah, prière et persévérance.`,
          },
        ],
        notes: [
          {
            title: `Idée d'introduction — TG sem. ${n}`,
            content: `Résumer l'article en 1 phrase + noter le verset principal pour la conclusion.`,
            blockIdentifier: 1,
            tags: ["Tour de Garde"],
          },
        ],
      });
    });

    return {
      format: "jw-prep-pack",
      version: 1,
      month: cleanMonth,
      defaultTags: ["Prép IA", cleanMonth],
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

  /**
   * Tokenize text exactly like JW Library does for BlockRange token indices:
   * - split on whitespace
   * - brackets ( ) [ ] { }, quotation marks « » " and ellipsis … are always separate tokens
   *   (e.g. "Mikmas[h]" -> Mikmas [ h ], "début…" -> début …)
   * - dots/commas/?!; are detached only at word boundaries
   *   (dots between alphanumerics like "w24.09" stay inside the word)
   * - keep hyphens, apostrophes and colons inside words (avez-vous, l’aider, 7:4)
   * - detach single quote marks (‘ ’ ') only at word boundaries (résolution’ -> résolution + ’)
   */
  function tokenizeForJw(text) {
    let s = String(text || "")
      .replace(/[\u00a0\u202f\u200b]/g, " ")
      .replace(/[“”„]/g, '"');
    // Quotes only detached when not between two letters/digits
    s = s.replace(/(?<![A-Za-zÀ-ÖØ-öø-ÿ0-9])[‘’']|[‘’'](?![A-Za-zÀ-ÖØ-öø-ÿ0-9])/g, " $& ");
    // Brackets, quotation marks and ellipsis are always separate tokens
    s = s.replace(/([()[\]{}«»"…])/g, " $1 ");
    // Punctuation detached only at word boundaries (dots inside words/numbers stay attached)
    s = s.replace(
      /(?<![A-Za-zÀ-ÖØ-öø-ÿ0-9])[,.?!;]|[,.?!;](?![A-Za-zÀ-ÖØ-öø-ÿ0-9])/g,
      " $& "
    );
    return s.split(/\s+/).filter(Boolean);
  }

  /**
   * Convert an exact (or near-exact) quote from a wol.jw.org paragraph into 0-based token
   * indices matching JW Library's BlockRange (StartToken, EndToken).
   * options.strict = true -> only literal matches (exact, content words, substring,
   * literal ellipsis segments); no trimming/fuzzy guessing.
   */
  function resolveQuoteToTokens(paragraphText, quote, options) {
    const strict = !!(options && options.strict);
    const paraToks = tokenizeForJw(paragraphText);
    const quoteToks = tokenizeForJw(quote);
    if (paraToks.length === 0 || quoteToks.length === 0) return null;

    // 0. Ellipsis inside the quote ("…" or "...") : resolve each literal segment; highlight
    // from the start of the first segment to the end of the last one when they appear in order.
    if (/…|\.\.\./.test(String(quote || ""))) {
      const parts = String(quote)
        .split(/…|\.\.\./)
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length > 1) {
        const resolved = parts.map((part) => resolveQuoteToTokens(paragraphText, part, options));
        if (resolved.every(Boolean)) {
          let ordered = true;
          for (let i = 1; i < resolved.length; i++) {
            if (resolved[i].startToken < resolved[i - 1].endToken) {
              ordered = false;
              break;
            }
          }
          if (ordered) {
            return {
              startToken: resolved[0].startToken,
              endToken: resolved[resolved.length - 1].endToken,
            };
          }
        }
        let best = null;
        let bestLen = 0;
        for (const r of resolved) {
          if (!r) continue;
          const len = r.endToken - r.startToken;
          if (len > bestLen) {
            bestLen = len;
            best = r;
          }
        }
        return best;
      }
    }

    const normP = paraToks.map(normalizeTokenForMatch);
    const normQ = quoteToks.map(normalizeTokenForMatch);

    const findSeq = (pArr, qArr) => {
      const qLen = qArr.length;
      if (qLen === 0) return null;
      for (let i = 0; i <= pArr.length - qLen; i++) {
        let ok = true;
        for (let j = 0; j < qLen; j++) {
          if (pArr[i + j] !== qArr[j]) {
            ok = false;
            break;
          }
        }
        if (ok) return { startToken: i, endToken: i + qLen - 1 };
      }
      return null;
    };

    // 1. Exact token sequence (including punctuation tokens written in the quote)
    const exact = findSeq(normP, normQ);
    if (exact) return exact;

    // 2. Content-token match (ignore punctuation tokens on both sides)
    const hasWordChar = (t) => /[a-z0-9]/.test(t);
    const pIdx = [];
    const pWords = [];
    for (let i = 0; i < normP.length; i++) {
      if (!hasWordChar(normP[i])) continue;
      const w = normP[i].replace(/[^a-z0-9]/g, "");
      if (!w) continue;
      pIdx.push(i);
      pWords.push(w);
    }
    const qWords = normQ.filter(hasWordChar).map((t) => t.replace(/[^a-z0-9]/g, "")).filter(Boolean);
    if (pWords.length === 0 || qWords.length === 0) return null;
    const qLen = qWords.length;

    const matchWordSlice = (slice) => {
      const len = slice.length;
      if (len === 0 || len > pWords.length) return null;
      for (let i = 0; i <= pWords.length - len; i++) {
        let ok = true;
        for (let j = 0; j < len; j++) {
          if (pWords[i + j] !== slice[j]) {
            ok = false;
            break;
          }
        }
        if (ok) return { startToken: pIdx[i], endToken: pIdx[i + len - 1] };
      }
      return null;
    };

    const contentMatch = matchWordSlice(qWords);
    if (contentMatch) return contentMatch;

    // 3. Fallback: quote begins/ends inside a token -> substring of joined content words
    const qJoined = qWords.join(" ");
    const joined = pWords.join(" ");
    let pos = -1;
    let searchFrom = 0;
    while (searchFrom <= joined.length) {
      const p = joined.indexOf(qJoined, searchFrom);
      if (p === -1) break;
      const endsAtBoundary = p + qJoined.length === joined.length || joined[p + qJoined.length] === " ";
      const startsAtBoundary = p === 0 || joined[p - 1] === " ";
      if (endsAtBoundary && startsAtBoundary) {
        pos = p;
        break;
      }
      searchFrom = p + 1;
    }
    if (pos !== -1) {
      const endPos = pos + qJoined.length - 1;
      const starts = [];
      let cursor = 0;
      for (let i = 0; i < pWords.length; i++) {
        starts.push(cursor);
        cursor += pWords[i].length + 1;
      }
      let sWord = 0;
      let eWord = pWords.length - 1;
      for (let i = 0; i < starts.length; i++) {
        if (starts[i] <= pos) sWord = i;
        if (starts[i] <= endPos) eWord = i;
      }
      return { startToken: pIdx[sWord], endToken: pIdx[eWord] };
    }
    if (strict) return null;

    // 4. Quote with a few extra/missing words at its edges: trim up to 6 words total.
    const minSlice = Math.max(2, Math.ceil(qLen * 0.6));
    if (qLen >= minSlice + 1) {
      for (let trim = 1; trim <= Math.min(6, qLen - minSlice); trim++) {
        for (let head = 0; head <= trim; head++) {
          const tail = trim - head;
          if (head + tail >= qLen) continue;
          const slice = qWords.slice(head, qLen - tail);
          if (slice.length < minSlice) continue;
          const r = matchWordSlice(slice);
          if (r) return r;
        }
      }
    }

    // 5. Last resort: fuzzy word-level similarity (LCS) over sliding windows.
    if (qLen >= 4) {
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
      if (best && bestScore >= 0.72) return best;
    }
    return null;
  }

  /**
   * Build a super-precise AI prompt embedding the REAL scraped paragraphs (data-pid)
   * and REAL editable text fields (ttXX) from wol.jw.org.
   */
  function generateDetailedPromptFromWol(articles, opts = {}) {
    const month = opts.month || "2026-12";
    const selected = (articles || []).filter((a) => a && a.enabled !== false);
    if (selected.length === 0) {
      return generateMonthPrepPrompt(opts);
    }

    const totalFields = selected.reduce(
      (sum, a) => sum + ((a.textFields && a.textFields.length) || 0),
      0
    );
    const totalParas = selected.reduce(
      (sum, a) => sum + ((a.paragraphs && a.paragraphs.length) || 0),
      0
    );

    const sections = selected
      .map((art, idx) => {
        const loc = art.location || {};
        const isPearlsQuestion = (txt) =>
          /quelles perles spirituelles[^?]*tir[ée]es de la lecture de la bible/i.test(String(txt || "")) ||
          /what spiritual gems have you found[^?]*bible reading/i.test(String(txt || ""));
        const fieldsText =
          art.textFields && art.textFields.length > 0
            ? art.textFields
                .map((f) => {
                  const qTxt = f.questionText || f.label || "";
                  let line = `  - \`${f.textTag}\` (après pid ${f.questionPid ?? f.pid ?? "?"}) : ${qTxt.slice(
                    0,
                    240
                  )}`;
                  if (isPearlsQuestion(qTxt)) {
                    line +=
                      "\n    >>> EXIGENCE SPÉCIALE POUR CE CHAMP : rédige DEUX perles spirituelles DISTINCTES tirées de la lecture de la Bible de la semaine, chacune développée en TROIS phrases complètes (3 phrases pour la perle 1, puis 3 phrases pour la perle 2), en commençant chaque perle par la référence exacte livre + chapitre + verset(s) (ex. « Ézéchiel 7:19 : … »).";
                  }
                  return line;
                })
                .join("\n")
            : "  - (Aucun champ texte détecté)";

        const parasText = (art.paragraphs || [])
          .map(
            (p) =>
              `  [pid=${p.pid}${p.isHeading ? " · titre" : ""}${p.isQuestion ? " · question" : ""}] ${p.text}`
          )
          .join("\n");

        const images = (art.images || []).filter((im) => im && im.alt && String(im.alt).trim());
        const imagesText =
          images.length > 0
            ? images
                .map(
                  (im) =>
                    `  - pid=${im.pid ?? "?"} · texte alternatif (alt) exact : « ${im.alt} »${
                      im.caption ? ` · légende : ${String(im.caption).slice(0, 200)}` : ""
                    }`
                )
                .join("\n")
            : "  - (Aucune image avec texte alternatif dans cet article)";

        return `### ARTICLE ${idx + 1} : ${art.category} — ${loc.title || art.url}
- Semaine : ${art.week || "—"}
- Location JSON exacte à recopier : ${JSON.stringify(loc)}
- **Champs texte obligatoires (${(art.textFields || []).length}) :**
${fieldsText}
- **Images de l'article (les notes « Image » contenant le texte alt sont ajoutées AUTOMATIQUEMENT par l'application — ne crée AUCUNE note pour les images ; sers-toi de l'alt pour répondre aux questions sur les illustrations) :**
${imagesText}
- **Paragraphes complets (utilise les \`pid\` et cite un extrait exact dans \`quote\`) :**
${parasText}`;
      })
      .join("\n\n");

    return `Tu es un assistant d'étude biblique expert pour JW Library.
Voici **${selected.length} article(s) réels extraits de wol.jw.org** (${totalParas} paragraphes, **${totalFields} champs texte**).

RÈGLES OBLIGATOIRES (TRÈS IMPORTANT) :
1. **Remplis 100 % des champs texte (\`textTag\`) listés ci-dessous** (${totalFields} champs au total). N'en oublie AUCUN ! Réponses brèves, naturelles, faciles à dire à l'oral.
   - **Champ « Quelles perles spirituelles avez-vous tirées de la lecture de la Bible de cette semaine ? »** (signalé par « EXIGENCE SPÉCIALE » dans la liste des champs) : la réponse doit contenir **DEUX perles spirituelles DISTINCTES** tirées de la lecture biblique de la semaine, **chacune développée en TROIS phrases complètes** (donc 6 phrases au total, 3 par perle). Chaque perle commence par la référence exacte **livre + chapitre + verset(s)** (exemple : « Ézéchiel 7:19 : … »). Ne donne pas une seule phrase ni une seule perle !
2. **Surligne TRÈS généreusement les paragraphes de corps de texte, mais JAMAIS les titres ni les questions** :
   - **INTERDIT de surligner** les lignes marquées \`· titre\` ou \`· question\` (titres de section comme « 1. … », « 2. Perles spirituelles », « SUJET DE MÉDITATION », les questions « Éz 12:24 : … ? », « Quelles perles spirituelles… ? », « Quels autres bienfaits… ? », etc.). L'application ignore de toute façon tout surlignage visant un titre ou une question ;
   - surligne uniquement les paragraphes de corps de texte (lignes sans \`· titre\` ni \`· question\`) : 1 à 2 phrases clés par paragraphe d'étude (idée principale, réponse directe à la question, verset clé, application pratique), y compris le premier paragraphe qui répond à chaque question.
   Ne te limite pas à 2 paragraphes surlignés par article !
3. Pour chaque surlignage, donne le **` + "`paragraph`" + ` (pid exact, uniquement un pid présent dans la liste [pid=…])** ET **` + "`quote`" + ` (extrait MOT POUR MOT, LITTÉRAL, copié du paragraphe : jamais de « … », jamais de reformulation, jamais de numéro de paragraphe)** : l'application calculera automatiquement les positions \`startToken\` / \`endToken\` exactes pour JW Library !
4. Légende des couleurs \`color\` :
   - \`Jaune\` (1) : idée principale / réponse directe
   - \`Vert\` (2) : phrase à commenter / encouragement
   - \`Bleu\` (3) : référence biblique / perle spirituelle
   - \`Rose\` (4) : application pratique
   - \`Orange\` (5) : exemple / illustration
   - \`Violet\` (6) : point important à retenir
5. Ajoute des **notes courtes** rattachées au \`blockIdentifier\` (\`pid\`) pour les points forts et les perles spirituelles. **N'ajoute AUCUNE note pour les images** : l'application crée automatiquement une note « Image » avec le texte \`alt\` de chaque image de l'article.
6. Renvoie **UNIQUEMENT** un objet JSON valide au format \`jw-prep-pack\` ci-dessous :

\`\`\`json
{
  "format": "jw-prep-pack",
  "version": 1,
  "month": "${month}",
  "defaultTags": ["Prép IA", "${month}"],
  "items": [
    {
      "week": "...",
      "category": "...",
      "location": { "keySymbol": "...", "documentId": 0, "issueTagNumber": 0, "mepsLanguage": 3, "type": 0, "title": "..." },
      "highlights": [
        { "paragraph": 5, "quote": "extrait exact mot pour mot", "color": "Jaune", "reason": "Réponse à la question" }
      ],
      "inputFields": [
        { "textTag": "tt20", "value": "Réponse brève et naturelle." }
      ],
      "notes": [
        { "title": "Point clé", "content": "Idée concise pour commenter.", "blockIdentifier": 5, "tags": ["Réponse"] }
      ]
    }
  ]
}
\`\`\`

---
## DONNÉES EXACTES DE WOL.JW.ORG

${sections}`;
  }

  function parsePrepPack(rawText) {
    let text = String(rawText || "").trim();
    if (!text) throw new Error("Collez d'abord un JSON de préparation.");
    // Strip markdown ```json ... ``` fences if present
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) text = fenced[1].trim();

    let obj;
    try {
      obj = JSON.parse(text);
    } catch (err) {
      throw new Error(`JSON invalide : ${err.message}`);
    }

    if (!obj || !Array.isArray(obj.items)) {
      throw new Error(
        'Format non reconnu : le JSON doit contenir un tableau "items" (format jw-prep-pack).'
      );
    }

    const defaultTags = Array.isArray(obj.defaultTags) ? obj.defaultTags : ["Prép IA"];
    const normalizedItems = obj.items.map((item, idx) => {
      if (!item || !item.location) {
        throw new Error(`Élément #${idx + 1} : champ "location" manquant.`);
      }
      return {
        index: idx,
        enabled: item.enabled !== false,
        week: item.week || `Semaine ${idx + 1}`,
        category: item.category || "Réunion",
        location: item.location,
        highlights: Array.isArray(item.highlights) ? item.highlights : [],
        inputFields: Array.isArray(item.inputFields) ? item.inputFields : [],
        notes: Array.isArray(item.notes) ? item.notes : [],
      };
    });

    return {
      format: obj.format || "jw-prep-pack",
      version: obj.version || 1,
      month: obj.month || "",
      defaultTags,
      items: normalizedItems,
    };
  }

  async function applyPrepPack(backup, pack, options, SQL, JSZipLib) {
    const opts = Object.assign(
      {
        overwriteInputFields: false,
        addDefaultTags: true,
        wolArticles: [],
      },
      options || {}
    );

    // Index scraped wol.jw.org paragraphs by documentId -> pid -> text (plus ordered
    // paragraph lists for cross-paragraph quote repair and images for automatic notes).
    const wolParaByDoc = new Map();
    const wolListByDoc = new Map();
    const wolExcludedByDoc = new Map();
    const wolImagesByDoc = new Map();
    for (const art of opts.wolArticles || []) {
      const docId = art && art.location && art.location.documentId;
      if (docId == null) continue;
      const keyDoc = Number(docId);
      const pMap = new Map();
      const pList = [];
      const excluded = new Set();
      for (const p of art.paragraphs || []) {
        const pid = Number(p.pid);
        if (!Number.isFinite(pid)) continue;
        pMap.set(pid, p.text);
        pList.push({ pid, text: p.text });
        if (p.isHeading || p.isQuestion) excluded.add(pid);
      }
      wolParaByDoc.set(keyDoc, pMap);
      wolListByDoc.set(keyDoc, pList);
      wolExcludedByDoc.set(keyDoc, excluded);
      const imgs = [];
      for (const im of art.images || []) {
        if (!im || im.alt == null) continue;
        const alt = String(im.alt).trim();
        if (!alt) continue;
        const pid = im.pid != null && Number.isFinite(Number(im.pid)) ? Number(im.pid) : null;
        imgs.push({ pid, alt, caption: im.caption ? String(im.caption).trim() : "" });
      }
      if (imgs.length > 0) wolImagesByDoc.set(keyDoc, imgs);
    }

    const summary = {
      locationsCreated: 0,
      highlightsAdded: 0,
      highlightsSkipped: 0,
      quotesResolved: 0,
      highlightsFallback: 0,
      highlightsRepaired: 0,
      highlightsOnTitleOrQuestion: 0,
      highlightsUnresolved: 0,
      inputFieldsAdded: 0,
      inputFieldsUpdated: 0,
      inputFieldsSkipped: 0,
      notesAdded: 0,
      notesSkipped: 0,
      imageNotesAdded: 0,
      tagsLinked: 0,
      unresolved: [],
    };

    const updatedBackup = await applyMutation(
      backup,
      (db) => {
        const defaultTagIds = [];
        if (opts.addDefaultTags && Array.isArray(pack.defaultTags)) {
          for (const t of pack.defaultTags) {
            const id = findOrCreateTag(db, t, 1);
            if (id != null) defaultTagIds.push(id);
          }
        }

        // Insert a note on the highlights location with its tags. Returns true when inserted.
        const addNoteRecord = (locId, n) => {
          const title = String((n && n.title) || "").trim();
          const content = String((n && n.content) || "").trim();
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

          // Attach default tags + note tags
          const tagIds = new Set(defaultTagIds);
          if (n && Array.isArray(n.tags)) {
            for (const tn of n.tags) {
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
          // Real JW Library layout:
          // - UserMarks (highlights) + Notes live on a Location WITH language + article title
          // - InputFields live on a separate Location with MepsLanguage = NULL and empty Title
          const hlLoc = findOrCreateLocation(
            db,
            Object.assign({}, baseLoc, {
              mepsLanguage: baseLoc.mepsLanguage != null ? baseLoc.mepsLanguage : baseLoc.MepsLanguage != null ? baseLoc.MepsLanguage : 3,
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

          // Highlights (UserMark + BlockRange)
          const docId = item.location && item.location.documentId != null ? Number(item.location.documentId) : null;
          const pMap = docId != null ? wolParaByDoc.get(docId) : null;
          const pList = docId != null ? wolListByDoc.get(docId) : null;
          const excludedPids = docId != null ? wolExcludedByDoc.get(docId) : null;

          // Search the whole scraped article when the pid is wrong (e.g. a gen-field pid)
          // or when the literal quote lives in another paragraph. Titles, headings and
          // question paragraphs are never valid highlight targets.
          const findParagraphForQuote = (q, preferPid) => {
            if (!pList || !q) return null;
            for (const strict of [true, false]) {
              for (const p of pList) {
                if (p.pid === preferPid) continue;
                if (excludedPids && excludedPids.has(p.pid)) continue;
                const r = resolveQuoteToTokens(p.text, q, { strict });
                if (!r) continue;
                if (!strict && r.endToken - r.startToken < 1) continue;
                return { pid: p.pid, range: r, text: p.text };
              }
            }
            return null;
          };

          for (const hl of item.highlights || []) {
            const colorIndex = parseColorIndex(hl.colorIndex != null ? hl.colorIndex : hl.color);
            const blockType = hl.blockType != null ? Number(hl.blockType) : 1;
            let identifier = Number(hl.paragraph != null ? hl.paragraph : hl.identifier);
            if (!Number.isFinite(identifier) || identifier <= 0) {
              summary.highlightsSkipped++;
              continue;
            }
            const quote = hl.quote != null ? String(hl.quote).trim() : "";
            let pText = pMap ? pMap.get(identifier) : null;
            let startToken = hl.startToken != null ? Number(hl.startToken) : null;
            let endToken = hl.endToken != null ? Number(hl.endToken) : null;
            let hasTokens =
              Number.isFinite(startToken) &&
              Number.isFinite(endToken) &&
              startToken >= 0 &&
              endToken >= startToken;

            // Never highlight titles, headings or questions. If the quote actually comes from
            // a body paragraph, retarget the highlight to it; otherwise skip it.
            if (excludedPids && excludedPids.has(identifier)) {
              const moved = quote ? findParagraphForQuote(quote, identifier) : null;
              if (moved) {
                identifier = moved.pid;
                pText = moved.text;
                startToken = moved.range.startToken;
                endToken = moved.range.endToken;
                hasTokens = true;
                summary.quotesResolved++;
                summary.highlightsRepaired++;
              } else {
                summary.highlightsOnTitleOrQuestion++;
                continue;
              }
            }

            // Validate/clamp token positions supplied directly by the AI against the real paragraph
            if (hasTokens && pText) {
              const nToks = tokenizeForJw(pText).length;
              if (nToks > 0) {
                if (startToken >= nToks) hasTokens = false;
                else endToken = Math.min(endToken, nToks - 1);
              }
            }

            if (!hasTokens && quote) {
              if (pText) {
                const resolved = resolveQuoteToTokens(pText, quote);
                if (resolved) {
                  startToken = resolved.startToken;
                  endToken = resolved.endToken;
                  hasTokens = true;
                  summary.quotesResolved++;
                }
              }
              if (!hasTokens) {
                // Quote not in the declared paragraph: try to locate it elsewhere in the article
                const found = findParagraphForQuote(quote, identifier);
                if (found) {
                  identifier = found.pid;
                  pText = found.text;
                  startToken = found.range.startToken;
                  endToken = found.range.endToken;
                  hasTokens = true;
                  summary.quotesResolved++;
                  summary.highlightsRepaired++;
                }
              }
            }

            // Never insert a highlight with missing/empty token range (invisible in JW Library):
            // fall back to the whole paragraph when we know its text.
            if (!hasTokens) {
              if (pText) {
                const nToks = tokenizeForJw(pText).length;
                if (nToks > 0) {
                  startToken = 0;
                  endToken = nToks - 1;
                  hasTokens = true;
                  summary.highlightsFallback++;
                }
              }
              if (!hasTokens) {
                summary.highlightsUnresolved++;
                if (summary.unresolved.length < 40) {
                  summary.unresolved.push({
                    documentId: docId,
                    paragraph: identifier,
                    quote: quote.slice(0, 120),
                  });
                }
                continue;
              }
            }

            // Duplicate check on same location + block + token range
            const dup = queryOne(
              db,
              `SELECT 1 AS ok
               FROM BlockRange br
               JOIN UserMark um ON br.UserMarkId = um.UserMarkId
               WHERE um.LocationId = ?
                 AND br.BlockType = ?
                 AND br.Identifier = ?
                 AND COALESCE(br.StartToken, -1) = COALESCE(?, -1)
                 AND COALESCE(br.EndToken, -1) = COALESCE(?, -1)`,
              [locationId, blockType, identifier, startToken, endToken]
            );
            if (dup) {
              summary.highlightsSkipped++;
              continue;
            }

            db.run(
              "INSERT INTO UserMark (ColorIndex, LocationId, StyleIndex, UserMarkGuid, Version) VALUES (?, ?, 0, ?, 1)",
              [colorIndex, locationId, uuidv4()]
            );
            const umId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
            db.run(
              "INSERT INTO BlockRange (BlockType, Identifier, StartToken, EndToken, UserMarkId) VALUES (?, ?, ?, ?, ?)",
              [blockType, identifier, startToken, endToken, umId]
            );
            summary.highlightsAdded++;
          }

          // InputFields
          for (const field of item.inputFields || []) {
            const textTag = String(field.textTag || "").trim();
            if (!textTag) continue;
            const value = String(field.value == null ? "" : field.value);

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

          // Notes (from the AI pack)
          for (const n of item.notes || []) {
            addNoteRecord(locationId, n);
          }

          // Automatic « Image » notes: title « Image », content = exact wol.jw.org alt text,
          // attached to the caption pid (or next paragraph pid in document order).
          const docImages = docId != null ? wolImagesByDoc.get(docId) : null;
          for (const im of docImages || []) {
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
              addNoteRecord(locationId, {
                title: "Image",
                content: im.alt,
                blockIdentifier: im.pid,
                tags: ["Image"],
              })
            ) {
              summary.imageNotesAdded++;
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
    generateMonthPrepPrompt,
    generateDetailedPromptFromWol,
    tokenizeForJw,
    resolveQuoteToTokens,
    buildSampleMonthPrep,
    parsePrepPack,
    applyPrepPack,
    uuidv4,
  };
});
