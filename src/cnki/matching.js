"use strict";

const { cleanText, normalizeTitle } = require("../storage/project-store");

function extractYear(dateStr) {
  const m = cleanText(dateStr).match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : 0;
}

function getRowCnkiId(row) {
  if (!row) return "";
  const direct = cleanText(row.cnki_id || row.id);
  if (direct && direct.includes(":")) {
    const [db, fn] = direct.split(":", 2);
    if (db && fn) return `${db.toUpperCase()}:${fn}`;
  }
  const db = cleanText(row.database || row.cnki?.database).toUpperCase();
  const fn = cleanText(row.filename || row.cnki?.filename);
  if (db && fn) return `${db}:${fn}`;
  return "";
}

function authorList(obj) {
  if (!obj) return [];
  if (Array.isArray(obj.authors)) return obj.authors.map((a) => cleanText(a)).filter(Boolean);
  return cleanText(obj.author)
    .split(/[;；,，、]+/)
    .map((a) => cleanText(a))
    .filter(Boolean);
}

function authorsOverlap(target, row) {
  const ta = new Set(authorList(target).map((a) => normalizeTitle(a)).filter(Boolean));
  const ra = authorList(row).map((a) => normalizeTitle(a)).filter(Boolean);
  if (!ta.size || !ra.length) return null; // unknown
  return ra.some((a) => ta.has(a));
}

function yearMatches(target, row) {
  const ty = extractYear(target.date);
  const ry = extractYear(row.date);
  if (!ty || !ry) return null; // unknown
  return ty === ry;
}

function journalMatches(target, row) {
  const tj = normalizeTitle(target.journal || target.source);
  const rj = normalizeTitle(row.journal || row.source);
  if (!tj || !rj) return null;
  return tj === rj || tj.includes(rj) || rj.includes(tj);
}

function extractQueryCandidates(rawTitle) {
  const src = cleanText(rawTitle);
  const list = [src];
  const noTag = src.replace(/\[[^\]]*\].*$/u, "").trim();
  if (noTag) list.push(noTag);
  const noQuotes = noTag.replace(/[“”"'‘’《》]/gu, "").trim();
  if (noQuotes) list.push(noQuotes);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * Strictly match a target record against CNKI search result rows.
 * NEVER falls back to rows[0] on ambiguity!
 * Returns:
 *   - { matched: true, row, score, method }
 *   - { matched: false, reason: "ambiguous" | "not_found", candidates: [...] }
 */
function chooseConfidentRow(target, rows) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && cleanText(r.title)) : [];
  if (!list.length) {
    return { matched: false, reason: "not_found", candidates: [] };
  }

  // 1. Exact stable CNKI ID match (highest confidence)
  const targetId = getRowCnkiId(target);
  if (targetId) {
    const idHits = list.filter((r) => getRowCnkiId(r) === targetId);
    if (idHits.length === 1) {
      return { matched: true, row: idHits[0], score: 120, method: "cnki_id" };
    }
    if (idHits.length > 1) {
      return { matched: false, reason: "ambiguous", candidates: idHits.slice(0, 5) };
    }
  }

  // 2. Exact normalized title match
  const tNorm = normalizeTitle(target.title);
  if (tNorm) {
    const exactHits = list.filter((r) => normalizeTitle(r.title) === tNorm);
    if (exactHits.length === 1) {
      const aOk = authorsOverlap(target, exactHits[0]);
      const yOk = yearMatches(target, exactHits[0]);
      if (aOk === false && yOk === false) {
        return { matched: false, reason: "ambiguous", candidates: exactHits.slice(0, 5) };
      }
      return { matched: true, row: exactHits[0], score: 100, method: "exact_title" };
    }
    if (exactHits.length > 1) {
      // Disambiguate with author + year + journal
      const disambig = exactHits.filter((r) => {
        const aOk = authorsOverlap(target, r);
        const yOk = yearMatches(target, r);
        const jOk = journalMatches(target, r);
        return aOk !== false && yOk !== false && jOk !== false && (aOk === true || yOk === true || jOk === true);
      });
      if (disambig.length === 1) {
        return { matched: true, row: disambig[0], score: 95, method: "exact_title_disambiguated" };
      }
      return { matched: false, reason: "ambiguous", candidates: exactHits.slice(0, 5) };
    }
  }

  // 3. Conservative containment match (only when unique candidate AND no metadata conflict)
  if (tNorm && tNorm.length >= 6) {
    const containsHits = list.filter((r) => {
      const rNorm = normalizeTitle(r.title);
      if (!rNorm || rNorm.length < 6) return false;
      return rNorm.includes(tNorm) || tNorm.includes(rNorm);
    });
    if (containsHits.length === 1) {
      const row = containsHits[0];
      const aOk = authorsOverlap(target, row);
      const yOk = yearMatches(target, row);
      if (aOk !== false && yOk !== false && (aOk === true || yOk === true || list.length === 1)) {
        return { matched: true, row, score: 85, method: "containment_verified" };
      }
      return { matched: false, reason: "ambiguous", candidates: containsHits.slice(0, 5) };
    }
    if (containsHits.length > 1) {
      return { matched: false, reason: "ambiguous", candidates: containsHits.slice(0, 5) };
    }
  }

  // Never fall back to first row
  return {
    matched: false,
    reason: "ambiguous",
    candidates: list.slice(0, 5),
  };
}

module.exports = {
  normalizeTitle,
  getRowCnkiId,
  extractQueryCandidates,
  chooseConfidentRow,
};
