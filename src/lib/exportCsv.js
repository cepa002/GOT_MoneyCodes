import Papa from "papaparse";

/**
 * @param {object} args
 * @param {Array<{ raw: Record<string,string> }>} args.rows
 * @param {string[]} args.headers
 */
export function exportRowsToCsv({ rows, headers }) {
  const data = rows.map((r) => {
    const out = {};
    for (const h of headers) out[h] = r.raw[h] ?? "";
    return out;
  });

  return Papa.unparse(data, { columns: headers });
}

export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob instanceof Blob ? blob : new Blob([blob]));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function downloadTextFile(filename, text, mimeType = "text/plain;charset=utf-8") {
  downloadBlob(filename, new Blob([text], { type: mimeType }));
}

