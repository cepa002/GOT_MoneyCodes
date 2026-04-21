import Papa from "papaparse";

/**
 * @typedef {{ filename: string, text: string }} CsvFile
 */

export function parseCsvText(text) {
  const result = Papa.parse(text, {
    header: true,
    skipEmptyLines: true,
    dynamicTyping: false,
    transformHeader: (h) => (h ?? "").trim(),
  });

  if (result.errors?.length) {
    const first = result.errors[0];
    throw new Error(`CSV parse error: ${first.message}`);
  }

  const rows = /** @type {Array<Record<string,string>>} */ (result.data ?? []).map((r) => {
    const out = {};
    for (const [k, v] of Object.entries(r ?? {})) {
      out[k] = v == null ? "" : String(v);
    }
    return out;
  });

  const headers = /** @type {string[]} */ (result.meta?.fields ?? []);
  return { headers, rows };
}

export async function readFileAsText(file) {
  return await file.text();
}

/**
 * @param {File[]} files
 */
export async function loadCsvFiles(files) {
  const loaded = [];
  for (const file of files) {
    const text = await readFileAsText(file);
    loaded.push({ filename: file.name, text });
  }
  return loaded;
}

