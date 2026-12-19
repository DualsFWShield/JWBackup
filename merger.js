(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.JWMerger = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const COLOR_NAMES = {
    0: "Aucune",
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

  function countTable(db, table) {
    const row = queryOne(db, `SELECT COUNT(*) AS c FROM "${table}"`);
    return row ? Number(row.c) : 0;
  }

  function tableExists(db, table) {
    const row = queryOne(
      db,
      "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?",
      [table]
    );
    return !!row;
  }

  function formatIsoUtc(date) {
    return date.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function formatDateOnly(date) {
    return date.toISOString().slice(0, 10);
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
    // Fallback for Node test runner
    const nodeCrypto = require("crypto");
    return nodeCrypto.createHash("sha256").update(uint8Array).digest("hex");
  }

  function normalizeNull(v) {
    return v === undefined ? null : v;
  }

  function locationExactKey(loc) {
    return JSON.stringify([
      normalizeNull(loc.BookNumber),
      normalizeNull(loc.ChapterNumber),
      normalizeNull(loc.DocumentId),
      normalizeNull(loc.Track),
      loc.IssueTagNumber == null ? 0 : loc.IssueTagNumber,
      loc.KeySymbol == null ? "" : loc.KeySymbol,
      normalizeNull(loc.MepsLanguage),
      loc.Type,
      loc.Specialty == null ? "" : loc.Specialty,
      loc.Edition == null ? "" : loc.Edition,
    ]);
  }

  function locationUniqueConstraintKey(loc) {
    // SQLite enforces UNIQUE(BookNumber, ChapterNumber, KeySymbol, MepsLanguage, Type)
    // only when all 5 columns are non-NULL.
    if (
      loc.BookNumber == null ||
      loc.ChapterNumber == null ||
      loc.KeySymbol == null ||
      loc.MepsLanguage == null ||
      loc.Type == null
    ) {
      return null;
    }
    return JSON.stringify([
      loc.BookNumber,
      loc.ChapterNumber,
      loc.KeySymbol,
      loc.MepsLanguage,
      loc.Type,
    ]);
  }

  function locationMediaIndexKey(loc) {
    // IX_Location_Media UNIQUE(KeySymbol, IssueTagNumber, MepsLanguage, DocumentId, Track, Type, COALESCE(Specialty,''), COALESCE(Edition,''))
    // SQLite treats NULL as distinct unless all nullable columns are non-NULL.
    if (
      loc.KeySymbol == null ||
      loc.MepsLanguage == null ||
      loc.DocumentId == null ||
      loc.Track == null ||
      loc.Type == null
    ) {
      return null;
    }
    return JSON.stringify([
      loc.KeySymbol,
      loc.IssueTagNumber == null ? 0 : loc.IssueTagNumber,
      loc.MepsLanguage,
      loc.DocumentId,
      loc.Track,
      loc.Type,
      loc.Specialty == null ? "" : loc.Specialty,
      loc.Edition == null ? "" : loc.Edition,
    ]);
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
    if (loc.Track != null) parts.push(`piste ${loc.Track}`);
    return parts.length > 0 ? parts.join(" · ") : `Type ${loc.Type}`;
  }

  function tagKey(type, name, trimAndLower) {
    const raw = name == null ? "" : String(name);
    const norm = trimAndLower ? raw.trim().toLowerCase() : raw;
    return `${type}::${norm}`;
  }

  function blockRangeSignature(locId, br) {
    return `${locId}|${br.BlockType}|${br.Identifier}|${
      br.StartToken == null ? "N" : br.StartToken
    }|${br.EndToken == null ? "N" : br.EndToken}`;
  }

  function noteSemanticKey(title, content, locId, blockType, blockIdentifier) {
    const t = (title == null ? "" : String(title)).trim();
    const c = (content == null ? "" : String(content)).trim();
    if (!t && !c) return null;
    return JSON.stringify([
      t,
      c,
      locId == null ? null : locId,
      blockType == null ? 0 : blockType,
      blockIdentifier == null ? null : blockIdentifier,
    ]);
  }

  async function inspectBackup(arrayBuffer, fileName, SQL, JSZipLib) {
    const zip = await JSZipLib.loadAsync(arrayBuffer);
    const manifestFile = zip.file("manifest.json");
    if (!manifestFile) {
      throw new Error(`Le fichier "${fileName}" ne contient pas de manifest.json valide.`);
    }
    const manifestText = await manifestFile.async("string");
    let manifest;
    try {
      manifest = JSON.parse(manifestText);
    } catch (err) {
      throw new Error(`Impossible de lire manifest.json dans "${fileName}".`);
    }

    const dbName =
      (manifest.userDataBackup && manifest.userDataBackup.databaseName) ||
      "userData.db";
    const dbEntry = zip.file(dbName);
    if (!dbEntry) {
      throw new Error(
        `Le fichier "${fileName}" ne contient pas la base "${dbName}".`
      );
    }

    const dbBytes = await dbEntry.async("uint8array");
    const db = new SQL.Database(dbBytes);
    try {
      const schemaVersionRow = queryOne(db, "PRAGMA user_version");
      const schemaVersion = schemaVersionRow
        ? Number(schemaVersionRow.user_version)
        : manifest.userDataBackup && manifest.userDataBackup.schemaVersion;

      const lastModRow = tableExists(db, "LastModified")
        ? queryOne(db, "SELECT LastModified FROM LastModified")
        : null;

      const counts = {
        Note: tableExists(db, "Note") ? countTable(db, "Note") : 0,
        UserMark: tableExists(db, "UserMark") ? countTable(db, "UserMark") : 0,
        BlockRange: tableExists(db, "BlockRange")
          ? countTable(db, "BlockRange")
          : 0,
        Bookmark: tableExists(db, "Bookmark") ? countTable(db, "Bookmark") : 0,
        InputField: tableExists(db, "InputField")
          ? countTable(db, "InputField")
          : 0,
        Tag: tableExists(db, "Tag") ? countTable(db, "Tag") : 0,
        TagMap: tableExists(db, "TagMap") ? countTable(db, "TagMap") : 0,
        Location: tableExists(db, "Location") ? countTable(db, "Location") : 0,
        IndependentMedia: tableExists(db, "IndependentMedia")
          ? countTable(db, "IndependentMedia")
          : 0,
        PlaylistItem: tableExists(db, "PlaylistItem")
          ? countTable(db, "PlaylistItem")
          : 0,
      };

      const extraFiles = [];
      zip.forEach((relPath, entry) => {
        if (
          !entry.dir &&
          relPath !== dbName &&
          relPath !== "manifest.json" &&
          !relPath.endsWith("-journal") &&
          !relPath.endsWith("-wal") &&
          !relPath.endsWith("-shm")
        ) {
          extraFiles.push(relPath);
        }
      });

      return {
        fileName,
        size: arrayBuffer.byteLength,
        manifest,
        dbName,
        dbBytes,
        schemaVersion,
        deviceName:
          (manifest.userDataBackup && manifest.userDataBackup.deviceName) ||
          "Appareil inconnu",
        lastModified:
          (lastModRow && lastModRow.LastModified) ||
          (manifest.userDataBackup && manifest.userDataBackup.lastModifiedDate) ||
          manifest.creationDate ||
          "",
        counts,
        extraFiles,
        zip,
      };
    } finally {
      db.close();
    }
  }

  async function mergeBackups(backupA, backupB, options, SQL, JSZipLib) {
    const opts = Object.assign(
      {
        noteConflict: "newest", // 'newest' | 'A' | 'B'
        bookmarkConflict: "shift", // 'shift' | 'A' | 'B'
        inputFieldConflict: "preferNonEmptyA", // 'preferNonEmptyA' | 'A' | 'B'
        semanticNotes: true,
        semanticHighlights: true,
        trimTags: false,
        outputName: "UserdataBackup_Merged.jwlibrary",
      },
      options || {}
    );

    const db = new SQL.Database(backupA.dbBytes);
    const dbB = new SQL.Database(backupB.dbBytes);

    const conflicts = [];
    const stats = {};
    function initStat(key, label) {
      stats[key] = {
        key,
        label,
        a: countTable(db, key),
        b: tableExists(dbB, key) ? countTable(dbB, key) : 0,
        added: 0,
        skipped: 0,
        final: 0,
      };
    }

    try {
      // Save and drop LastModified update triggers during bulk merge for speed & determinism
      const updateTriggers = queryAll(
        db,
        "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'TR_Update_LastModified_%'"
      );
      for (const tr of updateTriggers) {
        db.run(`DROP TRIGGER IF EXISTS "${tr.name}"`);
      }

      // Initialize counters
      const trackedTables = [
        ["Note", "Notes"],
        ["UserMark", "Surlignages (UserMark)"],
        ["BlockRange", "Blocs surlignés (BlockRange)"],
        ["Bookmark", "Marque-pages"],
        ["InputField", "Champs de saisie"],
        ["Tag", "Étiquettes"],
        ["TagMap", "Associations d'étiquettes"],
        ["Location", "Emplacements"],
        ["IndependentMedia", "Médias indépendants"],
        ["PlaylistItem", "Éléments de playlist"],
      ];
      for (const [tbl, label] of trackedTables) {
        initStat(tbl, label);
      }

      db.run("BEGIN TRANSACTION");

      // 1. PlaylistItemAccuracy
      const accMapB = new Map();
      if (tableExists(db, "PlaylistItemAccuracy") && tableExists(dbB, "PlaylistItemAccuracy")) {
        const accByDesc = new Map();
        for (const row of queryAll(db, "SELECT * FROM PlaylistItemAccuracy")) {
          accByDesc.set(row.Description, row.PlaylistItemAccuracyId);
        }
        for (const row of queryAll(dbB, "SELECT * FROM PlaylistItemAccuracy")) {
          if (accByDesc.has(row.Description)) {
            accMapB.set(row.PlaylistItemAccuracyId, accByDesc.get(row.Description));
          } else {
            db.run("INSERT INTO PlaylistItemAccuracy (Description) VALUES (?)", [
              row.Description,
            ]);
            const newId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
            accByDesc.set(row.Description, newId);
            accMapB.set(row.PlaylistItemAccuracyId, newId);
          }
        }
      }

      // 2. IndependentMedia
      const mediaMapB = new Map();
      const mediaFilePathMapB = new Map();
      const mediaFilesToCopyFromB = new Set();
      if (tableExists(db, "IndependentMedia") && tableExists(dbB, "IndependentMedia")) {
        const byHash = new Map();
        const byPath = new Map();
        for (const row of queryAll(db, "SELECT * FROM IndependentMedia")) {
          byHash.set(row.Hash, row);
          byPath.set(row.FilePath, row);
        }
        for (const row of queryAll(dbB, "SELECT * FROM IndependentMedia")) {
          if (byHash.has(row.Hash)) {
            const existing = byHash.get(row.Hash);
            mediaMapB.set(row.IndependentMediaId, existing.IndependentMediaId);
            mediaFilePathMapB.set(row.FilePath, existing.FilePath);
            stats.IndependentMedia.skipped++;
          } else {
            let targetPath = row.FilePath;
            if (byPath.has(targetPath)) {
              targetPath = `merged_${row.Hash.slice(0, 8)}_${row.FilePath}`;
            }
            db.run(
              "INSERT INTO IndependentMedia (OriginalFilename, FilePath, MimeType, Hash) VALUES (?, ?, ?, ?)",
              [row.OriginalFilename, targetPath, row.MimeType, row.Hash]
            );
            const newId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
            const inserted = Object.assign({}, row, {
              IndependentMediaId: newId,
              FilePath: targetPath,
            });
            byHash.set(row.Hash, inserted);
            byPath.set(targetPath, inserted);
            mediaMapB.set(row.IndependentMediaId, newId);
            mediaFilePathMapB.set(row.FilePath, targetPath);
            mediaFilesToCopyFromB.add({ from: row.FilePath, to: targetPath });
            stats.IndependentMedia.added++;
          }
        }
      }

      // 3. Location
      const locMapB = new Map();
      const locByIdMerged = new Map();
      const locByExact = new Map();
      const locByUnique = new Map();
      const locByMediaIdx = new Map();

      function indexLocation(row) {
        locByIdMerged.set(row.LocationId, row);
        locByExact.set(locationExactKey(row), row);
        const uk = locationUniqueConstraintKey(row);
        if (uk) locByUnique.set(uk, row);
        const mk = locationMediaIndexKey(row);
        if (mk) locByMediaIdx.set(mk, row);
      }

      for (const row of queryAll(db, "SELECT * FROM Location")) {
        indexLocation(row);
      }

      const locBById = new Map();
      for (const row of queryAll(dbB, "SELECT * FROM Location")) {
        locBById.set(row.LocationId, row);
        const ek = locationExactKey(row);
        const uk = locationUniqueConstraintKey(row);
        const mk = locationMediaIndexKey(row);
        const existing =
          locByExact.get(ek) ||
          (uk ? locByUnique.get(uk) : null) ||
          (mk ? locByMediaIdx.get(mk) : null);

        if (existing) {
          locMapB.set(row.LocationId, existing.LocationId);
          // Enrich empty Title if B has one
          if (
            (!existing.Title || !String(existing.Title).trim()) &&
            row.Title &&
            String(row.Title).trim()
          ) {
            db.run("UPDATE Location SET Title = ? WHERE LocationId = ?", [
              row.Title,
              existing.LocationId,
            ]);
            existing.Title = row.Title;
          }
          stats.Location.skipped++;
        } else {
          db.run(
            `INSERT INTO Location (BookNumber, ChapterNumber, DocumentId, Track, IssueTagNumber, KeySymbol, MepsLanguage, Type, Title, Specialty, Edition)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              normalizeNull(row.BookNumber),
              normalizeNull(row.ChapterNumber),
              normalizeNull(row.DocumentId),
              normalizeNull(row.Track),
              row.IssueTagNumber == null ? 0 : row.IssueTagNumber,
              normalizeNull(row.KeySymbol),
              normalizeNull(row.MepsLanguage),
              row.Type,
              normalizeNull(row.Title),
              normalizeNull(row.Specialty),
              normalizeNull(row.Edition),
            ]
          );
          const newId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
          const inserted = Object.assign({}, row, { LocationId: newId });
          indexLocation(inserted);
          locMapB.set(row.LocationId, newId);
          stats.Location.added++;
        }
      }

      // 4. Tag
      const tagMapB = new Map();
      const tagByKey = new Map();
      const tagsPreview = new Map(); // mergedTagId -> { name, type, origin, count }

      for (const row of queryAll(db, "SELECT * FROM Tag")) {
        const k = tagKey(row.Type, row.Name, opts.trimTags);
        if (!tagByKey.has(k)) {
          tagByKey.set(k, row);
        }
        tagsPreview.set(row.TagId, {
          tagId: row.TagId,
          type: row.Type,
          name: row.Name,
          origin: "A",
          count: 0,
        });
      }

      for (const row of queryAll(dbB, "SELECT * FROM Tag")) {
        const k = tagKey(row.Type, row.Name, opts.trimTags);
        if (tagByKey.has(k)) {
          const existing = tagByKey.get(k);
          tagMapB.set(row.TagId, existing.TagId);
          const p = tagsPreview.get(existing.TagId);
          if (p) p.origin = "both";
          stats.Tag.skipped++;
          if (existing.Name !== row.Name) {
            conflicts.push({
              category: "tag",
              label: "Étiquette",
              action: `Fusionnée dans « ${existing.Name} »`,
              detail: `Étiquette similaire regroupée (espaces/majuscules).`,
              sideA: existing.Name,
              sideB: row.Name,
            });
          }
        } else {
          db.run("INSERT INTO Tag (Type, Name) VALUES (?, ?)", [
            row.Type,
            row.Name,
          ]);
          const newId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
          const inserted = { TagId: newId, Type: row.Type, Name: row.Name };
          tagByKey.set(k, inserted);
          tagMapB.set(row.TagId, newId);
          tagsPreview.set(newId, {
            tagId: newId,
            type: row.Type,
            name: row.Name,
            origin: "B",
            count: 0,
          });
          stats.Tag.added++;
        }
      }

      // 5. UserMark & BlockRange
      const userMarkMapB = new Map();
      const umByGuid = new Map();
      for (const row of queryAll(db, "SELECT * FROM UserMark")) {
        umByGuid.set(row.UserMarkGuid, row);
      }

      // Index existing BlockRanges from A for semantic deduplication
      const brBySig = new Map();
      if (tableExists(db, "BlockRange")) {
        const existingBRs = queryAll(
          db,
          `SELECT br.*, um.LocationId, um.ColorIndex
           FROM BlockRange br
           JOIN UserMark um ON br.UserMarkId = um.UserMarkId`
        );
        for (const br of existingBRs) {
          const sig = blockRangeSignature(br.LocationId, br);
          if (!brBySig.has(sig)) {
            brBySig.set(sig, br);
          }
        }
      }

      const brBByUm = new Map();
      if (tableExists(dbB, "BlockRange")) {
        for (const br of queryAll(dbB, "SELECT * FROM BlockRange")) {
          if (!brBByUm.has(br.UserMarkId)) brBByUm.set(br.UserMarkId, []);
          brBByUm.get(br.UserMarkId).push(br);
        }
      }

      for (const um of queryAll(dbB, "SELECT * FROM UserMark")) {
        const newLocId = locMapB.get(um.LocationId);
        const brs = brBByUm.get(um.UserMarkId) || [];

        if (umByGuid.has(um.UserMarkGuid)) {
          const existing = umByGuid.get(um.UserMarkGuid);
          userMarkMapB.set(um.UserMarkId, existing.UserMarkId);
          stats.UserMark.skipped++;
          stats.BlockRange.skipped += brs.length;
          continue;
        }

        // Semantic check on BlockRanges
        if (opts.semanticHighlights && brs.length > 0) {
          const matches = brs.map((br) =>
            brBySig.get(blockRangeSignature(newLocId, br))
          );
          if (matches.every(Boolean)) {
            const firstMatch = matches[0];
            userMarkMapB.set(um.UserMarkId, firstMatch.UserMarkId);
            stats.UserMark.skipped++;
            stats.BlockRange.skipped += brs.length;
            const locObj = locByIdMerged.get(newLocId);
            conflicts.push({
              category: "highlight",
              label: "Surlignage",
              action: `Doublon évité (couleur de A conservée)`,
              detail: `${describeLocation(locObj)} — même passage déjà surligné.`,
              sideA: `Couleur ${COLOR_NAMES[firstMatch.ColorIndex] || firstMatch.ColorIndex} (${firstMatch.Identifier}:${firstMatch.StartToken ?? "∅"}-${firstMatch.EndToken ?? "∅"})`,
              sideB: `Couleur ${COLOR_NAMES[um.ColorIndex] || um.ColorIndex} (${brs[0].Identifier}:${brs[0].StartToken ?? "∅"}-${brs[0].EndToken ?? "∅"})`,
            });
            continue;
          }
        }

        // Insert new UserMark
        db.run(
          "INSERT INTO UserMark (ColorIndex, LocationId, StyleIndex, UserMarkGuid, Version) VALUES (?, ?, ?, ?, ?)",
          [um.ColorIndex, newLocId, um.StyleIndex, um.UserMarkGuid, um.Version]
        );
        const newUmId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
        umByGuid.set(um.UserMarkGuid, Object.assign({}, um, { UserMarkId: newUmId, LocationId: newLocId }));
        userMarkMapB.set(um.UserMarkId, newUmId);
        stats.UserMark.added++;

        // Insert its BlockRanges
        for (const br of brs) {
          const sig = blockRangeSignature(newLocId, br);
          if (opts.semanticHighlights && brBySig.has(sig)) {
            stats.BlockRange.skipped++;
            continue;
          }
          db.run(
            "INSERT INTO BlockRange (BlockType, Identifier, StartToken, EndToken, UserMarkId) VALUES (?, ?, ?, ?, ?)",
            [
              br.BlockType,
              br.Identifier,
              normalizeNull(br.StartToken),
              normalizeNull(br.EndToken),
              newUmId,
            ]
          );
          brBySig.set(sig, Object.assign({}, br, { LocationId: newLocId, ColorIndex: um.ColorIndex, UserMarkId: newUmId }));
          stats.BlockRange.added++;
        }
      }

      // 6. Note
      const noteMapB = new Map();
      const noteByGuid = new Map();
      const noteBySem = new Map();
      const noteOriginById = new Map();

      for (const n of queryAll(db, "SELECT * FROM Note")) {
        noteByGuid.set(n.Guid, n);
        noteOriginById.set(n.NoteId, "A");
        const sk = noteSemanticKey(
          n.Title,
          n.Content,
          n.LocationId,
          n.BlockType,
          n.BlockIdentifier
        );
        if (sk && !noteBySem.has(sk)) {
          noteBySem.set(sk, n);
        }
      }

      for (const n of queryAll(dbB, "SELECT * FROM Note")) {
        const newLocId = n.LocationId != null ? locMapB.get(n.LocationId) : null;
        const newUmId = n.UserMarkId != null ? userMarkMapB.get(n.UserMarkId) : null;

        if (noteByGuid.has(n.Guid)) {
          const existing = noteByGuid.get(n.Guid);
          noteMapB.set(n.NoteId, existing.NoteId);
          stats.Note.skipped++;

          const sameContent =
            (existing.Title || "") === (n.Title || "") &&
            (existing.Content || "") === (n.Content || "") &&
            (existing.LocationId || null) === (newLocId || null) &&
            (existing.BlockType || 0) === (n.BlockType || 0) &&
            (existing.BlockIdentifier || null) === (n.BlockIdentifier || null);

          if (!sameContent) {
            let pickB = false;
            if (opts.noteConflict === "B") pickB = true;
            else if (opts.noteConflict === "newest") {
              pickB = String(n.LastModified || "") > String(existing.LastModified || "");
            }
            if (pickB) {
              db.run(
                `UPDATE Note SET UserMarkId=?, LocationId=?, Title=?, Content=?, LastModified=?, BlockType=?, BlockIdentifier=? WHERE NoteId=?`,
                [
                  newUmId,
                  newLocId,
                  normalizeNull(n.Title),
                  normalizeNull(n.Content),
                  n.LastModified,
                  n.BlockType == null ? 0 : n.BlockType,
                  normalizeNull(n.BlockIdentifier),
                  existing.NoteId,
                ]
              );
              noteOriginById.set(existing.NoteId, "B");
            }
            conflicts.push({
              category: "note",
              label: "Note (même GUID)",
              action: pickB ? "Version de B conservée" : "Version de A conservée",
              detail: `GUID ${n.Guid.slice(0, 8)}… modifié dans les deux sauvegardes.`,
              sideA: `${existing.Title || "(sans titre)"} — ${(existing.Content || "").slice(0, 120)}`,
              sideB: `${n.Title || "(sans titre)"} — ${(n.Content || "").slice(0, 120)}`,
            });
          }
          continue;
        }

        const sk = noteSemanticKey(
          n.Title,
          n.Content,
          newLocId,
          n.BlockType,
          n.BlockIdentifier
        );
        if (opts.semanticNotes && sk && noteBySem.has(sk)) {
          const existing = noteBySem.get(sk);
          noteMapB.set(n.NoteId, existing.NoteId);
          stats.Note.skipped++;
          const locObj = newLocId != null ? locByIdMerged.get(newLocId) : null;
          conflicts.push({
            category: "note",
            label: "Note (doublon sémantique)",
            action: "Doublon évité (note de A conservée)",
            detail: `${describeLocation(locObj)} — contenu et titre identiques malgré un GUID différent.`,
            sideA: `${existing.Title || "(sans titre)"} — ${(existing.Content || "").slice(0, 120)}`,
            sideB: `${n.Title || "(sans titre)"} — ${(n.Content || "").slice(0, 120)}`,
          });
          continue;
        }

        db.run(
          `INSERT INTO Note (Guid, UserMarkId, LocationId, Title, Content, LastModified, Created, BlockType, BlockIdentifier)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            n.Guid,
            newUmId,
            newLocId,
            normalizeNull(n.Title),
            normalizeNull(n.Content),
            n.LastModified,
            n.Created,
            n.BlockType == null ? 0 : n.BlockType,
            normalizeNull(n.BlockIdentifier),
          ]
        );
        const newNoteId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
        const inserted = Object.assign({}, n, {
          NoteId: newNoteId,
          LocationId: newLocId,
          UserMarkId: newUmId,
        });
        noteByGuid.set(n.Guid, inserted);
        if (sk) noteBySem.set(sk, inserted);
        noteMapB.set(n.NoteId, newNoteId);
        noteOriginById.set(newNoteId, "B");
        stats.Note.added++;
      }

      // 7. Bookmark
      if (tableExists(db, "Bookmark") && tableExists(dbB, "Bookmark")) {
        const occupiedByPub = new Map(); // pubLocId -> Map(slot -> bookmarkRow)
        const exactBookmarkSet = new Set();

        function bmExactKey(pubId, locId, b) {
          return JSON.stringify([
            pubId,
            locId,
            b.BlockType || 0,
            b.BlockIdentifier == null ? null : b.BlockIdentifier,
            b.Title || "",
          ]);
        }

        for (const b of queryAll(db, "SELECT * FROM Bookmark")) {
          if (!occupiedByPub.has(b.PublicationLocationId)) {
            occupiedByPub.set(b.PublicationLocationId, new Map());
          }
          occupiedByPub.get(b.PublicationLocationId).set(b.Slot, b);
          exactBookmarkSet.add(bmExactKey(b.PublicationLocationId, b.LocationId, b));
        }

        for (const b of queryAll(dbB, "SELECT * FROM Bookmark")) {
          const newLocId = locMapB.get(b.LocationId);
          const newPubId = locMapB.get(b.PublicationLocationId);
          const ek = bmExactKey(newPubId, newLocId, b);

          if (exactBookmarkSet.has(ek)) {
            stats.Bookmark.skipped++;
            continue;
          }

          if (!occupiedByPub.has(newPubId)) {
            occupiedByPub.set(newPubId, new Map());
          }
          const slots = occupiedByPub.get(newPubId);
          const pubObj = locByIdMerged.get(newPubId);

          if (!slots.has(b.Slot)) {
            db.run(
              `INSERT INTO Bookmark (LocationId, PublicationLocationId, Slot, Title, Snippet, BlockType, BlockIdentifier)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
              [
                newLocId,
                newPubId,
                b.Slot,
                b.Title,
                normalizeNull(b.Snippet),
                b.BlockType == null ? 0 : b.BlockType,
                normalizeNull(b.BlockIdentifier),
              ]
            );
            const newId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
            slots.set(b.Slot, Object.assign({}, b, { BookmarkId: newId }));
            exactBookmarkSet.add(ek);
            stats.Bookmark.added++;
          } else {
            const existing = slots.get(b.Slot);
            if (opts.bookmarkConflict === "B") {
              db.run(
                `UPDATE Bookmark SET LocationId=?, Title=?, Snippet=?, BlockType=?, BlockIdentifier=? WHERE BookmarkId=?`,
                [
                  newLocId,
                  b.Title,
                  normalizeNull(b.Snippet),
                  b.BlockType == null ? 0 : b.BlockType,
                  normalizeNull(b.BlockIdentifier),
                  existing.BookmarkId,
                ]
              );
              slots.set(b.Slot, Object.assign({}, b, { BookmarkId: existing.BookmarkId }));
              stats.Bookmark.skipped++;
              conflicts.push({
                category: "bookmark",
                label: "Marque-page (slot)",
                action: `Slot ${b.Slot} remplacé par B`,
                detail: `${describeLocation(pubObj)} — collision sur le slot ${b.Slot}.`,
                sideA: `${existing.Title}${existing.Snippet ? " : " + existing.Snippet.slice(0, 90) : ""}`,
                sideB: `${b.Title}${b.Snippet ? " : " + b.Snippet.slice(0, 90) : ""}`,
              });
            } else if (opts.bookmarkConflict === "shift") {
              let freeSlot = -1;
              for (let s = 0; s < 10; s++) {
                if (!slots.has(s)) {
                  freeSlot = s;
                  break;
                }
              }
              if (freeSlot !== -1) {
                db.run(
                  `INSERT INTO Bookmark (LocationId, PublicationLocationId, Slot, Title, Snippet, BlockType, BlockIdentifier)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`,
                  [
                    newLocId,
                    newPubId,
                    freeSlot,
                    b.Title,
                    normalizeNull(b.Snippet),
                    b.BlockType == null ? 0 : b.BlockType,
                    normalizeNull(b.BlockIdentifier),
                  ]
                );
                const newId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
                slots.set(freeSlot, Object.assign({}, b, { BookmarkId: newId, Slot: freeSlot }));
                exactBookmarkSet.add(ek);
                stats.Bookmark.added++;
                conflicts.push({
                  category: "bookmark",
                  label: "Marque-page (slot)",
                  action: `B déplacé du slot ${b.Slot} vers le slot ${freeSlot}`,
                  detail: `${describeLocation(pubObj)} — collision évitée sans perte.`,
                  sideA: `Slot ${b.Slot} : ${existing.Title}`,
                  sideB: `Slot ${freeSlot} : ${b.Title}`,
                });
              } else {
                stats.Bookmark.skipped++;
                conflicts.push({
                  category: "bookmark",
                  label: "Marque-page (slots pleins)",
                  action: "A conservé (10/10 slots occupés)",
                  detail: `${describeLocation(pubObj)} — aucun slot libre disponible (0–9).`,
                  sideA: `Slot ${b.Slot} : ${existing.Title}`,
                  sideB: `${b.Title}`,
                });
              }
            } else {
              stats.Bookmark.skipped++;
              conflicts.push({
                category: "bookmark",
                label: "Marque-page (slot)",
                action: `A conservé sur le slot ${b.Slot}`,
                detail: `${describeLocation(pubObj)} — collision sur le slot ${b.Slot}.`,
                sideA: `${existing.Title}${existing.Snippet ? " : " + existing.Snippet.slice(0, 90) : ""}`,
                sideB: `${b.Title}${b.Snippet ? " : " + b.Snippet.slice(0, 90) : ""}`,
              });
            }
          }
        }
      }

      // 8. InputField
      if (tableExists(db, "InputField") && tableExists(dbB, "InputField")) {
        const inputByKey = new Map();
        for (const r of queryAll(db, "SELECT * FROM InputField")) {
          inputByKey.set(`${r.LocationId}::${r.TextTag}`, r.Value);
        }
        for (const r of queryAll(dbB, "SELECT * FROM InputField")) {
          const newLocId = locMapB.get(r.LocationId);
          const k = `${newLocId}::${r.TextTag}`;
          if (!inputByKey.has(k)) {
            db.run(
              "INSERT INTO InputField (LocationId, TextTag, Value) VALUES (?, ?, ?)",
              [newLocId, r.TextTag, r.Value]
            );
            inputByKey.set(k, r.Value);
            stats.InputField.added++;
          } else {
            const valA = inputByKey.get(k);
            if (valA === r.Value) {
              stats.InputField.skipped++;
            } else {
              let pickB = false;
              if (opts.inputFieldConflict === "B") pickB = true;
              else if (opts.inputFieldConflict === "preferNonEmptyA") {
                pickB = !String(valA || "").trim() && !!String(r.Value || "").trim();
              }
              if (pickB) {
                db.run(
                  "UPDATE InputField SET Value = ? WHERE LocationId = ? AND TextTag = ?",
                  [r.Value, newLocId, r.TextTag]
                );
                inputByKey.set(k, r.Value);
              }
              stats.InputField.skipped++;
              const locObj = locByIdMerged.get(newLocId);
              conflicts.push({
                category: "inputfield",
                label: "Champ de saisie",
                action: pickB ? "Valeur de B conservée" : "Valeur de A conservée",
                detail: `${describeLocation(locObj)} · champ ${r.TextTag}`,
                sideA: valA ? valA : "(vide)",
                sideB: r.Value ? r.Value : "(vide)",
              });
            }
          }
        }
      }

      // 9. PlaylistItem & child tables
      const playlistMapB = new Map();
      if (tableExists(db, "PlaylistItem") && tableExists(dbB, "PlaylistItem")) {
        const plByKey = new Map();
        const plSig = (p, accId, thumb) =>
          JSON.stringify([
            p.Label,
            p.StartTrimOffsetTicks == null ? null : p.StartTrimOffsetTicks,
            p.EndTrimOffsetTicks == null ? null : p.EndTrimOffsetTicks,
            accId,
            p.EndAction,
            thumb == null ? null : thumb,
          ]);

        for (const p of queryAll(db, "SELECT * FROM PlaylistItem")) {
          plByKey.set(plSig(p, p.Accuracy, p.ThumbnailFilePath), p.PlaylistItemId);
        }

        for (const p of queryAll(dbB, "SELECT * FROM PlaylistItem")) {
          const newAcc = accMapB.has(p.Accuracy) ? accMapB.get(p.Accuracy) : p.Accuracy;
          const newThumb =
            p.ThumbnailFilePath != null
              ? mediaFilePathMapB.get(p.ThumbnailFilePath) || p.ThumbnailFilePath
              : null;
          const sig = plSig(p, newAcc, newThumb);
          if (plByKey.has(sig)) {
            playlistMapB.set(p.PlaylistItemId, plByKey.get(sig));
            stats.PlaylistItem.skipped++;
          } else {
            db.run(
              `INSERT INTO PlaylistItem (Label, StartTrimOffsetTicks, EndTrimOffsetTicks, Accuracy, EndAction, ThumbnailFilePath)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [
                p.Label,
                normalizeNull(p.StartTrimOffsetTicks),
                normalizeNull(p.EndTrimOffsetTicks),
                newAcc,
                p.EndAction,
                newThumb,
              ]
            );
            const newId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
            plByKey.set(sig, newId);
            playlistMapB.set(p.PlaylistItemId, newId);
            stats.PlaylistItem.added++;

            // PlaylistItemIndependentMediaMap
            if (tableExists(db, "PlaylistItemIndependentMediaMap") && tableExists(dbB, "PlaylistItemIndependentMediaMap")) {
              for (const m of queryAll(
                dbB,
                "SELECT * FROM PlaylistItemIndependentMediaMap WHERE PlaylistItemId=?",
                [p.PlaylistItemId]
              )) {
                const newMid = mediaMapB.get(m.IndependentMediaId);
                if (newMid != null) {
                  db.run(
                    "INSERT OR IGNORE INTO PlaylistItemIndependentMediaMap (PlaylistItemId, IndependentMediaId, DurationTicks) VALUES (?, ?, ?)",
                    [newId, newMid, m.DurationTicks]
                  );
                }
              }
            }
            // PlaylistItemLocationMap
            if (tableExists(db, "PlaylistItemLocationMap") && tableExists(dbB, "PlaylistItemLocationMap")) {
              for (const m of queryAll(
                dbB,
                "SELECT * FROM PlaylistItemLocationMap WHERE PlaylistItemId=?",
                [p.PlaylistItemId]
              )) {
                const newLid = locMapB.get(m.LocationId);
                if (newLid != null) {
                  db.run(
                    "INSERT OR IGNORE INTO PlaylistItemLocationMap (PlaylistItemId, LocationId, MajorMultimediaType, BaseDurationTicks) VALUES (?, ?, ?, ?)",
                    [newId, newLid, m.MajorMultimediaType, normalizeNull(m.BaseDurationTicks)]
                  );
                }
              }
            }
            // PlaylistItemMarker & maps
            if (tableExists(db, "PlaylistItemMarker") && tableExists(dbB, "PlaylistItemMarker")) {
              for (const mk of queryAll(
                dbB,
                "SELECT * FROM PlaylistItemMarker WHERE PlaylistItemId=?",
                [p.PlaylistItemId]
              )) {
                db.run(
                  "INSERT OR IGNORE INTO PlaylistItemMarker (PlaylistItemId, Label, StartTimeTicks, DurationTicks, EndTransitionDurationTicks) VALUES (?, ?, ?, ?, ?)",
                  [
                    newId,
                    mk.Label,
                    mk.StartTimeTicks,
                    mk.DurationTicks,
                    mk.EndTransitionDurationTicks,
                  ]
                );
                const newMkId = queryOne(db, "SELECT last_insert_rowid() AS id").id;
                if (tableExists(db, "PlaylistItemMarkerBibleVerseMap") && tableExists(dbB, "PlaylistItemMarkerBibleVerseMap")) {
                  for (const bv of queryAll(
                    dbB,
                    "SELECT * FROM PlaylistItemMarkerBibleVerseMap WHERE PlaylistItemMarkerId=?",
                    [mk.PlaylistItemMarkerId]
                  )) {
                    db.run(
                      "INSERT OR IGNORE INTO PlaylistItemMarkerBibleVerseMap (PlaylistItemMarkerId, VerseId) VALUES (?, ?)",
                      [newMkId, bv.VerseId]
                    );
                  }
                }
                if (tableExists(db, "PlaylistItemMarkerParagraphMap") && tableExists(dbB, "PlaylistItemMarkerParagraphMap")) {
                  for (const pm of queryAll(
                    dbB,
                    "SELECT * FROM PlaylistItemMarkerParagraphMap WHERE PlaylistItemMarkerId=?",
                    [mk.PlaylistItemMarkerId]
                  )) {
                    db.run(
                      "INSERT OR IGNORE INTO PlaylistItemMarkerParagraphMap (PlaylistItemMarkerId, MepsDocumentId, ParagraphIndex, MarkerIndexWithinParagraph) VALUES (?, ?, ?, ?)",
                      [newMkId, pm.MepsDocumentId, pm.ParagraphIndex, pm.MarkerIndexWithinParagraph]
                    );
                  }
                }
              }
            }
          }
        }
      }

      // 10. TagMap
      if (tableExists(db, "TagMap") && tableExists(dbB, "TagMap")) {
        const existingTagPairs = new Set();
        const nextPosByTag = new Map();

        for (const tm of queryAll(db, "SELECT * FROM TagMap")) {
          const tId = tm.TagId;
          const prev = nextPosByTag.has(tId) ? nextPosByTag.get(tId) : -1;
          if (tm.Position > prev) nextPosByTag.set(tId, tm.Position);
          if (tm.NoteId != null) existingTagPairs.add(`${tId}|N|${tm.NoteId}`);
          else if (tm.LocationId != null) existingTagPairs.add(`${tId}|L|${tm.LocationId}`);
          else if (tm.PlaylistItemId != null) existingTagPairs.add(`${tId}|P|${tm.PlaylistItemId}`);
        }

        for (const tm of queryAll(dbB, "SELECT * FROM TagMap ORDER BY TagId, Position ASC")) {
          const newTagId = tagMapB.get(tm.TagId);
          if (newTagId == null) {
            stats.TagMap.skipped++;
            continue;
          }

          let newNoteId = null;
          let newLocId = null;
          let newPlId = null;
          let pairKey = null;

          if (tm.NoteId != null) {
            newNoteId = noteMapB.get(tm.NoteId);
            if (newNoteId == null) {
              stats.TagMap.skipped++;
              continue;
            }
            pairKey = `${newTagId}|N|${newNoteId}`;
          } else if (tm.LocationId != null) {
            newLocId = locMapB.get(tm.LocationId);
            if (newLocId == null) {
              stats.TagMap.skipped++;
              continue;
            }
            pairKey = `${newTagId}|L|${newLocId}`;
          } else if (tm.PlaylistItemId != null) {
            newPlId = playlistMapB.get(tm.PlaylistItemId);
            if (newPlId == null) {
              stats.TagMap.skipped++;
              continue;
            }
            pairKey = `${newTagId}|P|${newPlId}`;
          } else {
            stats.TagMap.skipped++;
            continue;
          }

          if (existingTagPairs.has(pairKey)) {
            stats.TagMap.skipped++;
            continue;
          }

          const pos = (nextPosByTag.has(newTagId) ? nextPosByTag.get(newTagId) : -1) + 1;
          nextPosByTag.set(newTagId, pos);
          existingTagPairs.add(pairKey);

          db.run(
            "INSERT INTO TagMap (PlaylistItemId, LocationId, NoteId, TagId, Position) VALUES (?, ?, ?, ?, ?)",
            [newPlId, newLocId, newNoteId, newTagId, pos]
          );
          stats.TagMap.added++;
        }

        // Count final items per tag for preview
        for (const r of queryAll(
          db,
          "SELECT TagId, COUNT(*) AS cnt FROM TagMap GROUP BY TagId"
        )) {
          const p = tagsPreview.get(r.TagId);
          if (p) p.count = Number(r.cnt);
        }
      }

      // Update LastModified timestamp
      const nowIso = formatIsoUtc(new Date());
      if (tableExists(db, "LastModified")) {
        db.run("UPDATE LastModified SET LastModified = ?", [nowIso]);
      }

      // Commit transaction
      db.run("COMMIT");

      // Restore triggers
      for (const tr of updateTriggers) {
        db.run(tr.sql);
      }

      // Final counts & integrity check
      for (const [tbl] of trackedTables) {
        stats[tbl].final = countTable(db, tbl);
      }

      const integrityRow = queryOne(db, "PRAGMA integrity_check");
      const integrityOk =
        integrityRow && Object.values(integrityRow)[0] === "ok";
      if (!integrityOk) {
        throw new Error(
          `Échec de la vérification d'intégrité SQLite : ${JSON.stringify(integrityRow)}`
        );
      }

      // Build preview notes list
      const notesPreview = queryAll(
        db,
        `SELECT n.NoteId, n.Title, n.Content, n.LastModified, n.LocationId,
                l.Title AS LocationTitle, l.KeySymbol, l.BookNumber, l.ChapterNumber, l.DocumentId
         FROM Note n
         LEFT JOIN Location l ON n.LocationId = l.LocationId
         ORDER BY n.LastModified DESC`
      ).map((r) => ({
        noteId: r.NoteId,
        title: r.Title || "",
        content: r.Content || "",
        lastModified: r.LastModified || "",
        locationLabel: describeLocation({
          Title: r.LocationTitle,
          KeySymbol: r.KeySymbol,
          BookNumber: r.BookNumber,
          ChapterNumber: r.ChapterNumber,
          DocumentId: r.DocumentId,
        }),
        source: noteOriginById.get(r.NoteId) || "A",
      }));

      // Export SQLite database bytes
      const mergedDbBytes = db.export();
      const dbHash = await sha256Hex(mergedDbBytes);

      // Build clean .jwlibrary ZIP archive
      const outZip = new JSZipLib();
      outZip.file("userData.db", mergedDbBytes);

      // Copy default_thumbnail.png from A (or B)
      const thumbEntry =
        backupA.zip.file("default_thumbnail.png") ||
        backupB.zip.file("default_thumbnail.png");
      if (thumbEntry) {
        outZip.file(
          "default_thumbnail.png",
          await thumbEntry.async("uint8array")
        );
      }

      // Copy other media files from A
      for (const relPath of backupA.extraFiles) {
        if (relPath === "default_thumbnail.png") continue;
        const entry = backupA.zip.file(relPath);
        if (entry) {
          outZip.file(relPath, await entry.async("uint8array"));
        }
      }

      // Copy new media files from B
      for (const item of mediaFilesToCopyFromB) {
        const entry = backupB.zip.file(item.from);
        if (entry) {
          outZip.file(item.to, await entry.async("uint8array"));
        }
      }

      const outputName = String(opts.outputName || "UserdataBackup_Merged.jwlibrary").trim();
      const finalFileName = outputName.endsWith(".jwlibrary")
        ? outputName
        : `${outputName}.jwlibrary`;

      const schemaVersion = Math.max(
        Number(backupA.schemaVersion || 16),
        Number(backupB.schemaVersion || 16)
      );

      const manifest = {
        name: finalFileName,
        creationDate: formatDateOnly(new Date()),
        version: 1,
        type: 0,
        userDataBackup: {
          lastModifiedDate: nowIso,
          deviceName: "JW Library Merger",
          databaseName: "userData.db",
          hash: dbHash,
          schemaVersion,
        },
      };
      outZip.file("manifest.json", JSON.stringify(manifest));

      const outZipBytes = await outZip.generateAsync({
        type: "uint8array",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });

      return {
        fileName: finalFileName,
        zipBytes: outZipBytes,
        manifest,
        dbHash,
        integrityOk,
        stats: trackedTables.map(([key]) => stats[key]),
        statsMap: stats,
        conflicts,
        notesPreview,
        tagsPreview: Array.from(tagsPreview.values()).sort((a, b) =>
          a.name.localeCompare(b.name, "fr", { sensitivity: "base" })
        ),
      };
    } finally {
      db.close();
      dbB.close();
    }
  }

  return {
    inspectBackup,
    mergeBackups,
    sha256Hex,
  };
});
