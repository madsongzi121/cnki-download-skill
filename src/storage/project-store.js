"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");

const SAFE_NAME_RE = /[^0-9A-Za-z\u4e00-\u9fff._-]+/g;

function cleanText(value) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return value.map((v) => cleanText(v)).filter(Boolean).join("; ");
  }
  return String(value).replace(/\s+/g, " ").trim();
}

function normalizeTitle(text) {
  return cleanText(text)
    .toLowerCase()
    .replace(/[“”"'‘’《》【】\[\](){}<>—–\-:：;；,.，。!?！？+·/\\|_\s]+/g, "");
}

function safeFilenamePart(text, maxLen = 60) {
  const cleaned = cleanText(text).replace(SAFE_NAME_RE, "_").replace(/^[._-]+|[._-]+$/g, "");
  const cut = (cleaned || "item").slice(0, maxLen).replace(/[._-]+$/g, "");
  return cut || "item";
}

function uniqueOrdered(list) {
  const out = [];
  const seen = new Set();
  for (const item of list || []) {
    const val = cleanText(item);
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function extractYear(dateStr) {
  const m = cleanText(dateStr).match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : 0;
}

function canonicalKey(entry) {
  const cnki = entry.cnki || {};
  const cnkiId = cleanText(entry.cnki_id || entry.id);
  if (cnkiId && cnkiId.includes(":")) {
    const [db, fn] = cnkiId.split(":", 2);
    if (db && fn) return `cnki::${db.toUpperCase()}:${fn}`;
  }
  const db = cleanText(cnki.database).toUpperCase();
  const fn = cleanText(cnki.filename);
  if (db && fn) return `cnki::${db}:${fn}`;

  const doi = cleanText(entry.doi).toLowerCase();
  if (doi) return `doi::${doi}`;

  const firstAuthor = Array.isArray(entry.authors) && entry.authors.length
    ? normalizeTitle(entry.authors[0])
    : normalizeTitle(cleanText(entry.author).split(/[;；,，、]+/)[0] || "");
  return `title::${normalizeTitle(entry.title)}|${firstAuthor}|${extractYear(entry.date)}`;
}

function normalizeEntry(raw = {}) {
  const cnkiObj = raw.cnki && typeof raw.cnki === "object" ? raw.cnki : {};
  let db = cleanText(cnkiObj.database || raw.database || raw.dbname).toUpperCase();
  let fn = cleanText(cnkiObj.filename || raw.filename);
  const rawId = cleanText(raw.cnki_id || raw.id);
  if (rawId.includes(":") && !(db && fn)) {
    const [pdb, pfn] = rawId.split(":", 2);
    db = db || cleanText(pdb).toUpperCase();
    fn = fn || cleanText(pfn);
  }
  const cnkiId = db && fn ? `${db}:${fn}` : rawId || null;

  const authors = Array.isArray(raw.authors)
    ? uniqueOrdered(raw.authors)
    : cleanText(raw.author)
      ? uniqueOrdered(cleanText(raw.author).split(/[;；,，、]+/))
      : [];
  const journal = cleanText(raw.journal || raw.source);
  const date = cleanText(raw.date || raw.year);
  const dataType = cleanText(raw.type || raw.dataType);
  const matchedRaw = Array.isArray(raw.matchedByKeywords)
    ? raw.matchedByKeywords
    : raw.matchedBy
      ? [raw.matchedBy]
      : [];

  return {
    cnki_id: cnkiId,
    id: cnkiId,
    title: cleanText(raw.title),
    author: authors.join("; ") || cleanText(raw.author),
    authors,
    journal,
    source: journal,
    date,
    type: dataType,
    dataType,
    doi: cleanText(raw.doi),
    abstract: cleanText(raw.abstract),
    keywords: Array.isArray(raw.keywords) ? uniqueOrdered(raw.keywords) : [],
    institutions: Array.isArray(raw.institutions) ? uniqueOrdered(raw.institutions) : [],
    fund: cleanText(raw.fund),
    volume: cleanText(raw.volume),
    issue: cleanText(raw.issue),
    pages: cleanText(raw.pages),
    cnki: { database: db, filename: fn },
    detailUrl: cleanText(raw.detailUrl),
    sourcePageUrl: cleanText(raw.sourcePageUrl),
    matchedByKeywords: uniqueOrdered(matchedRaw),
    importSource: cleanText(raw.importSource),
  };
}

function mergeCatalogEntries(existingCatalog, newEntries, meta = {}) {
  const base = existingCatalog && typeof existingCatalog === "object"
    ? existingCatalog
    : { schemaVersion: "1.0", requestedKeywords: [], keywordRuns: [], entries: [] };

  const byKey = new Map();
  const order = [];

  function upsert(rawEntry) {
    const entry = normalizeEntry(rawEntry);
    if (!entry.title) return false;
    const key = canonicalKey(entry);
    if (!byKey.has(key)) {
      byKey.set(key, entry);
      order.push(key);
      return true;
    }
    const prev = byKey.get(key);
    const merged = { ...prev };
    for (const field of [
      "cnki_id", "id", "title", "author", "journal", "source",
      "date", "type", "dataType", "doi", "fund", "volume", "issue",
      "pages", "detailUrl", "sourcePageUrl", "importSource",
    ]) {
      if (!cleanText(merged[field]) && cleanText(entry[field])) {
        merged[field] = entry[field];
      }
    }
    if (cleanText(entry.abstract).length > cleanText(merged.abstract).length) {
      merged.abstract = entry.abstract;
    }
    merged.authors = uniqueOrdered([...(merged.authors || []), ...(entry.authors || [])]);
    merged.keywords = uniqueOrdered([...(merged.keywords || []), ...(entry.keywords || [])]);
    merged.institutions = uniqueOrdered([...(merged.institutions || []), ...(entry.institutions || [])]);
    merged.matchedByKeywords = uniqueOrdered([
      ...(merged.matchedByKeywords || []),
      ...(entry.matchedByKeywords || []),
    ]);
    const db = cleanText(merged.cnki?.database || entry.cnki?.database).toUpperCase();
    const fn = cleanText(merged.cnki?.filename || entry.cnki?.filename);
    merged.cnki = { database: db, filename: fn };
    if (db && fn && !merged.cnki_id) {
      merged.cnki_id = `${db}:${fn}`;
      merged.id = merged.cnki_id;
    }
    byKey.set(key, merged);
    return false;
  }

  for (const e of base.entries || []) upsert(e);
  let addedCount = 0;
  for (const e of newEntries || []) {
    if (upsert(e)) addedCount += 1;
  }

  const reqKeywords = uniqueOrdered([
    ...(base.requestedKeywords || []),
    ...(meta.requestedKeywords || []),
  ]);
  const keywordRuns = [...(base.keywordRuns || [])];
  if (meta.keywordRun) {
    // Update existing run entry for same keyword if present, else append
    const idx = keywordRuns.findIndex((r) => r.keyword === meta.keywordRun.keyword);
    if (idx >= 0) {
      keywordRuns[idx] = { ...keywordRuns[idx], ...meta.keywordRun };
    } else {
      keywordRuns.push(meta.keywordRun);
    }
  }

  return {
    catalog: {
      schemaVersion: "1.0",
      requestedKeywords: reqKeywords,
      keywordRuns,
      entries: order.map((k) => byKey.get(k)),
    },
    addedCount,
  };
}

async function writeJsonAtomic(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}`,
  );
  await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2), "utf8");
  await fsp.rename(tmpPath, filePath);
}

async function readJsonIfExists(filePath, fallback = null) {
  try {
    const text = await fsp.readFile(filePath, "utf8");
    return JSON.parse(text);
  } catch (error) {
    if (error && error.code === "ENOENT") return fallback;
    throw error;
  }
}

class ProjectStore {
  constructor(projectsDir, projectId) {
    if (!projectId || !/^[0-9A-Za-z\u4e00-\u9fff._-]+$/.test(projectId)) {
      throw new Error(`Invalid project ID: "${projectId}". Use letters, digits, CJK, '.', '_', or '-'.`);
    }
    this.projectId = projectId;
    this.rootDir = path.join(projectsDir, projectId);
    this.paths = {
      project: path.join(this.rootDir, "project.json"),
      catalog: path.join(this.rootDir, "catalog.json"),
      queue: path.join(this.rootDir, "download_queue.json"),
      manifest: path.join(this.rootDir, "manifest.json"),
      notes: path.join(this.rootDir, "notes.json"),
      stateDir: path.join(this.rootDir, "state"),
      collectCheckpoint: path.join(this.rootDir, "state", "collect_checkpoint.json"),
      downloadCheckpoint: path.join(this.rootDir, "state", "download_checkpoint.json"),
      stagingDir: path.join(this.rootDir, "downloads_staging"),
      papersDir: path.join(this.rootDir, "papers"),
      rawOtherDir: path.join(this.rootDir, "raw_other"),
      quarantineDir: path.join(this.rootDir, "quarantine"),
      rankedDir: path.join(this.rootDir, "ranked"),
      extractedDir: path.join(this.rootDir, "extracted"),
      reviewDir: path.join(this.rootDir, "review"),
      reportsDir: path.join(this.rootDir, "reports"),
    };
  }

  exists() {
    return fs.existsSync(this.paths.project);
  }

  async ensureDirs() {
    const dirs = [
      this.rootDir,
      this.paths.stateDir,
      this.paths.stagingDir,
      this.paths.papersDir,
      this.paths.rawOtherDir,
      this.paths.quarantineDir,
      this.paths.rankedDir,
      this.paths.extractedDir,
      this.paths.reviewDir,
      this.paths.reportsDir,
    ];
    for (const d of dirs) {
      await fsp.mkdir(d, { recursive: true });
    }
  }

  async initProject({ topic = "", keywords = [], topicGroups = [] } = {}) {
    await this.ensureDirs();
    const existing = await readJsonIfExists(this.paths.project, null);
    const project = {
      schemaVersion: "1.0",
      projectId: this.projectId,
      topic: topic || (existing ? existing.topic : ""),
      keywords: keywords.length ? uniqueOrdered(keywords) : existing ? existing.keywords || [] : [],
      topicGroups: topicGroups.length ? topicGroups : existing ? existing.topicGroups || [] : [],
      createdAt: existing ? existing.createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await writeJsonAtomic(this.paths.project, project);
    if (!fs.existsSync(this.paths.catalog)) {
      await writeJsonAtomic(this.paths.catalog, {
        schemaVersion: "1.0",
        requestedKeywords: project.keywords,
        keywordRuns: [],
        entries: [],
      });
    }
    if (!fs.existsSync(this.paths.manifest)) {
      await writeJsonAtomic(this.paths.manifest, {
        schemaVersion: "1.0",
        updatedAt: new Date().toISOString(),
        items: {},
      });
    }
    return project;
  }

  async loadProject() {
    const proj = await readJsonIfExists(this.paths.project, null);
    if (!proj) throw new Error(`Project "${this.projectId}" not initialized. Run: cnki-research init ${this.projectId} --topic "..."`);
    return proj;
  }

  async loadCatalog() {
    const data = await readJsonIfExists(this.paths.catalog, {
      schemaVersion: "1.0",
      requestedKeywords: [],
      keywordRuns: [],
      entries: [],
    });
    if (Array.isArray(data)) {
      return { schemaVersion: "1.0", requestedKeywords: [], keywordRuns: [], entries: data };
    }
    return data;
  }

  async saveCatalog(catalog) {
    await writeJsonAtomic(this.paths.catalog, catalog);
  }

  async loadManifest() {
    return readJsonIfExists(this.paths.manifest, {
      schemaVersion: "1.0",
      updatedAt: new Date().toISOString(),
      items: {},
    });
  }

  async saveManifest(manifest) {
    manifest.updatedAt = new Date().toISOString();
    await writeJsonAtomic(this.paths.manifest, manifest);
  }

  async upsertManifestItem(itemKey, patch) {
    const manifest = await this.loadManifest();
    manifest.items = manifest.items || {};
    const prev = manifest.items[itemKey] || {};
    manifest.items[itemKey] = {
      ...prev,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    await this.saveManifest(manifest);
    return manifest.items[itemKey];
  }

  async loadCollectCheckpoint() {
    return readJsonIfExists(this.paths.collectCheckpoint, null);
  }

  async saveCollectCheckpoint(data) {
    await writeJsonAtomic(this.paths.collectCheckpoint, { ...data, savedAt: new Date().toISOString() });
  }

  async loadDownloadCheckpoint() {
    return readJsonIfExists(this.paths.downloadCheckpoint, null);
  }

  async saveDownloadCheckpoint(data) {
    await writeJsonAtomic(this.paths.downloadCheckpoint, { ...data, savedAt: new Date().toISOString() });
  }

  async loadQueue(customPath) {
    const target = customPath ? path.resolve(customPath) : this.paths.queue;
    const data = await readJsonIfExists(target, null);
    if (!data) throw new Error(`Download queue not found: ${target}. Run rank first.`);
    return Array.isArray(data) ? data : data.items || [];
  }

  async getStatus() {
    const project = await this.loadProject();
    const catalog = await this.loadCatalog();
    const manifest = await this.loadManifest();
    const collectCp = await this.loadCollectCheckpoint();
    const downloadCp = await this.loadDownloadCheckpoint();
    const items = Object.values(manifest.items || {});
    const countsByStatus = {};
    for (const it of items) {
      const s = it.status || "unknown";
      countsByStatus[s] = (countsByStatus[s] || 0) + 1;
    }
    const pdfCount = items.filter((it) => it.pdfPath && fs.existsSync(it.pdfPath)).length;
    const extractedCount = items.filter((it) => it.extractedMdPath && fs.existsSync(it.extractedMdPath)).length;
    const needsOcrCount = items.filter((it) => Boolean(it.needsOcr)).length;
    const notesData = await readJsonIfExists(this.paths.notes, null);
    const notesStats = notesData && notesData.stats ? notesData.stats : { total: 0, matched: 0, unmatched: 0, papersWithNotes: 0 };
    return {
      projectId: this.projectId,
      rootDir: this.rootDir,
      topic: project.topic,
      keywordsCount: (project.keywords || []).length,
      catalogCount: (catalog.entries || []).length,
      manifestCount: items.length,
      pdfCount,
      extractedCount,
      needsOcrCount,
      notesTotal: notesStats.total || 0,
      notesMatched: notesStats.matched || 0,
      notesUnmatched: notesStats.unmatched || 0,
      papersWithNotes: notesStats.papersWithNotes || 0,
      statusBreakdown: countsByStatus,
      collectCheckpoint: collectCp ? { status: collectCp.status, keywordIndex: collectCp.keywordIndex, nextPage: collectCp.nextPage } : null,
      downloadCheckpoint: downloadCp ? { status: downloadCp.status, nextIndex: downloadCp.nextIndex, total: downloadCp.total } : null,
    };
  }
}

module.exports = {
  ProjectStore,
  cleanText,
  normalizeTitle,
  safeFilenamePart,
  uniqueOrdered,
  canonicalKey,
  normalizeEntry,
  mergeCatalogEntries,
  writeJsonAtomic,
  readJsonIfExists,
};
