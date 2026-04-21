import { applyRulesToCanonicalRow } from "./rules.js";

/**
 * @typedef {{
 *   id: string,
 *   sourceFile: string,
 *   sourceRowIndex: number,
 *   raw: Record<string, string>,
 *   canonical: Record<string, string>,
 * }} AppRow
 */

/**
 * @param {object} args
 * @param {string[]} args.allHeaders
 * @param {Record<string,string>} args.mapping - canonicalKey -> rawHeaderName (or empty)
 * @param {{filename: string, rows: Array<Record<string,string>>}[]} args.sources
 * @returns {{ rows: AppRow[], allHeaders: string[] }}
 */
export function buildAppRows({ allHeaders, mapping, sources }) {
  /** @type {AppRow[]} */
  const rows = [];
  let idSeq = 1;

  for (const src of sources) {
    src.rows.forEach((rawRow, idx) => {
      /** @type {Record<string, string>} */
      const raw = {};
      for (const h of allHeaders) raw[h] = rawRow[h] ?? "";

      /** @type {Record<string, string>} */
      const canonical = {};
      for (const [ck, rawHeader] of Object.entries(mapping)) {
        if (rawHeader) canonical[ck] = raw[rawHeader] ?? "";
        else canonical[ck] = "";
      }

      const { nextRow } = applyRulesToCanonicalRow({ row: canonical });

      rows.push({
        id: String(idSeq++),
        sourceFile: src.filename,
        sourceRowIndex: idx + 1,
        raw,
        canonical: nextRow,
      });
    });
  }

  return { rows, allHeaders };
}

/**
 * Update one canonical cell and keep raw in sync where possible.
 *
 * @param {object} args
 * @param {AppRow} args.row
 * @param {Record<string,string>} args.mapping
 * @param {string} args.canonicalKey
 * @param {string} args.value
 * @param {string[]} args.allHeaders
 * @returns {AppRow}
 */
export function updateCanonicalCell({ row, mapping, canonicalKey, value, allHeaders }) {
  const rawHeader = mapping[canonicalKey] ?? "";
  const nextCanonical = { ...row.canonical, [canonicalKey]: value };
  const { nextRow } = applyRulesToCanonicalRow({ row: nextCanonical });

  // Keep raw synced if we have a mapped column; otherwise keep raw as-is.
  let nextRaw = row.raw;
  if (rawHeader) {
    nextRaw = { ...row.raw, [rawHeader]: nextRow[canonicalKey] ?? "" };
  } else {
    // If there is no mapped header but the field exists in headers (e.g., user forgot mapping),
    // we still keep canonical consistent. Export step can add missing columns.
    nextRaw = row.raw;
  }

  // If rules auto-filled other canonical fields, sync them to raw too when mapped.
  for (const [ck, v] of Object.entries(nextRow)) {
    const rh = mapping[ck];
    if (rh) {
      nextRaw = nextRaw === row.raw ? { ...nextRaw } : nextRaw;
      nextRaw[rh] = v ?? "";
    }
  }

  // Ensure raw has all headers.
  if (Object.keys(nextRaw).length !== allHeaders.length) {
    const fixed = {};
    for (const h of allHeaders) fixed[h] = nextRaw[h] ?? "";
    nextRaw = fixed;
  }

  return { ...row, raw: nextRaw, canonical: nextRow };
}

