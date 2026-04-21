import React, { useMemo, useRef, useState } from "react";
import { loadCsvFiles, parseCsvText } from "../lib/csv.js";
import { CANONICAL_FIELDS, defaultMapping, guessMappingFromHeaders } from "../domain/schema.js";
import { buildAppRows, updateCanonicalCell } from "../domain/model.js";
import { applyRulesToCanonicalRow } from "../domain/rules.js";
import { exportRowsToCsv, downloadBlob, downloadTextFile } from "../lib/exportCsv.js";
import JSZip from "jszip";

const LS_MAPPING_KEY = "truckCsvManager.mapping.v1";

function readMappingFromStorage() {
  try {
    const raw = localStorage.getItem(LS_MAPPING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveMappingToStorage(mapping) {
  localStorage.setItem(LS_MAPPING_KEY, JSON.stringify(mapping));
}

function unionHeaders(allHeaderLists) {
  const seen = new Set();
  const out = [];
  for (const list of allHeaderLists) {
    for (const h of list) {
      const key = String(h ?? "");
      if (!key) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

function countConflicts(row) {
  const { conflicts } = applyRulesToCanonicalRow({ row: row.canonical });
  return Object.values(conflicts).some(Boolean);
}

function normalizeText(v) {
  return String(v ?? "").trim().toLowerCase();
}

function safeFilenamePart(value) {
  const v = String(value ?? "").trim();
  if (!v) return "UNKNOWN";
  return v
    .replace(/[\/\\?%*:|"<>]/g, "-")
    .replace(/\s+/g, "_")
    .slice(0, 80);
}

function groupRowsBySubfleet(rows, effectiveCanonicalForRow) {
  /** @type {Map<string, { display: string, rows: any[] }>} */
  const groups = new Map();
  for (const r of rows) {
    const canonical = effectiveCanonicalForRow(r);
    const display = String(canonical.subfleet ?? "").trim() || "UNKNOWN";
    const arr = groups.get(display)?.rows ?? [];
    arr.push(r);
    groups.set(display, { display, rows: arr });
  }
  return groups;
}

function makeUniqueFilenamesForSubfleets(subfleets) {
  /** @type {Map<string, string>} */
  const out = new Map();
  /** @type {Record<string, number>} */
  const used = {};
  for (const sf of subfleets) {
    const base = safeFilenamePart(sf);
    const n = (used[base] ?? 0) + 1;
    used[base] = n;
    const suffix = n === 1 ? "" : `_${n}`;
    out.set(sf, `${base}${suffix}_MoneyCodes.csv`);
  }
  return out;
}

function parseAmountToNumber(value) {
  const s = String(value ?? "").trim();
  if (!s) return NaN;
  const cleaned = s.replace(/[^0-9.\-]/g, "");
  if (!cleaned) return NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

function guessAmountHeader(headers) {
  const lowered = headers.map((h) => [h, String(h ?? "").trim().toLowerCase()]);
  for (const [raw, h] of lowered) {
    if (h === "original amount" || h === "original_amount" || h === "originalamount") return raw;
  }
  for (const [raw, h] of lowered) {
    if (h === "amount") return raw;
  }
  return null;
}

function findHeaderCI(headers, wanted) {
  const w = String(wanted ?? "").trim().toLowerCase();
  for (const h of headers) {
    if (String(h ?? "").trim().toLowerCase() === w) return h;
  }
  return null;
}

function formatMoney(n) {
  if (!Number.isFinite(n)) return "";
  return n.toFixed(2);
}

export function App() {
  const fileInputRef = useRef(null);

  const [sources, setSources] = useState(
    /** @type {{ filename: string, headers: string[], rows: Array<Record<string,string>> }[]} */ ([])
  );
  const [allHeaders, setAllHeaders] = useState(/** @type {string[]} */ ([]));
  const [mapping, setMapping] = useState(() => {
    const stored = readMappingFromStorage();
    return stored ?? defaultMapping();
  });

  const [rows, setRows] = useState(/** @type {import("../domain/model.js").AppRow[]} */ ([]));
  const [draftByRowId, setDraftByRowId] = useState(/** @type {Record<string, Record<string,string>>} */ ({}));
  const [showConflictsOnly, setShowConflictsOnly] = useState(false);
  const [filters, setFilters] = useState({
    conflict: "ALL", // ALL | CONFLICT | OK | AUTOFILL | DRAFT
    issuedBy: "",
    issuedTo: "",
    subfleet: "",
    billingId: "",
  });

  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const hasData = rows.length > 0;

  function effectiveCanonicalForRow(row) {
    const draft = draftByRowId[row.id];
    if (!draft) return row.canonical;
    return { ...row.canonical, ...draft };
  }

  function committedCanonicalForRow(row) {
    return row.canonical;
  }

  function getRowStatus(row) {
    const draft = draftByRowId[row.id];
    const hasDraft = Boolean(draft && Object.keys(draft).length);
    if (hasDraft) return "DRAFT";
    const canonical = effectiveCanonicalForRow(row);
    const { conflicts, meta } = applyRulesToCanonicalRow({ row: canonical });
    const hasConflict = Object.values(conflicts).some(Boolean);
    if (hasConflict) return "CONFLICT";
    if (meta.isAutofillRow) return "AUTOFILL";
    return "OK";
  }

  function getCommittedStatus(row) {
    const canonical = committedCanonicalForRow(row);
    const { conflicts, meta } = applyRulesToCanonicalRow({ row: canonical });
    const hasConflict = Object.values(conflicts).some(Boolean);
    if (hasConflict) return "CONFLICT";
    if (meta.isAutofillRow) return "AUTOFILL";
    return "OK";
  }

  function isCommittedConflict(row) {
    return getCommittedStatus(row) === "CONFLICT";
  }

  const viewRows = useMemo(() => {
    const fIssuedBy = normalizeText(filters.issuedBy);
    const fIssuedTo = normalizeText(filters.issuedTo);
    const fSubfleet = normalizeText(filters.subfleet);
    const fBilling = normalizeText(filters.billingId);

    let r = rows.filter((row) => {
      const status = getRowStatus(row);
      if (showConflictsOnly && status !== "CONFLICT") return false;
      if (filters.conflict !== "ALL" && status !== filters.conflict) return false;

      const canonical = effectiveCanonicalForRow(row);
      if (fIssuedBy && !normalizeText(canonical.issuedBy).includes(fIssuedBy)) return false;
      if (fIssuedTo && !normalizeText(canonical.issuedTo).includes(fIssuedTo)) return false;
      if (fSubfleet && !normalizeText(canonical.subfleet).includes(fSubfleet)) return false;
      if (fBilling && !normalizeText(canonical.billingId).includes(fBilling)) return false;
      return true;
    });

    // Only sorting rule: committed CONFLICT rows at the top.
    // Everything else stays in stable source order (no other sorts).
    return [...r].sort((a, b) => {
      const d = Number(isCommittedConflict(b)) - Number(isCommittedConflict(a));
      if (d !== 0) return d;
      return (a.sourceRowIndex ?? 0) - (b.sourceRowIndex ?? 0);
    });
  }, [rows, draftByRowId, filters, showConflictsOnly]);

  const conflictCount = useMemo(
    () => rows.reduce((acc, r) => acc + (getRowStatus(r) === "CONFLICT" ? 1 : 0), 0),
    [rows, draftByRowId]
  );

  async function onFilesSelected(fileList) {
    setError("");
    setStatus("Loading files…");
    try {
      const files = Array.from(fileList ?? []).filter((f) => f && f.name.toLowerCase().endsWith(".csv"));
      if (!files.length) {
        setStatus("");
        return;
      }

      const loaded = await loadCsvFiles(files);
      const parsed = loaded.map((f) => {
        const p = parseCsvText(f.text);
        const amountHeader = guessAmountHeader(p.headers);
        const filteredRows = amountHeader
          ? p.rows.filter((r) => {
              const n = parseAmountToNumber(r[amountHeader]);
              return !(Number.isFinite(n) && n === 0);
            })
          : p.rows;
        return { filename: f.filename, headers: p.headers, rows: filteredRows };
      });

      const union = unionHeaders(parsed.map((p) => p.headers));
      setSources(parsed);
      setAllHeaders(union);

      // If mapping is empty, guess from current headers.
      const isEmptyMapping = Object.values(mapping).every((v) => !v);
      const nextMapping = isEmptyMapping ? guessMappingFromHeaders(union) : mapping;
      setMapping(nextMapping);
      saveMappingToStorage(nextMapping);

      const built = buildAppRows({
        allHeaders: union,
        mapping: nextMapping,
        sources: parsed.map((p) => ({ filename: p.filename, rows: p.rows })),
      });
      setRows(built.rows);
      setDraftByRowId({});
      setStatus(`Loaded ${parsed.length} file(s), ${built.rows.length} row(s).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("");
    }
  }

  function rebuildFromMapping(nextMapping) {
    setMapping(nextMapping);
    saveMappingToStorage(nextMapping);
    if (!sources.length) return;
    const built = buildAppRows({
      allHeaders,
      mapping: nextMapping,
      sources: sources.map((p) => ({ filename: p.filename, rows: p.rows })),
    });
    setRows(built.rows);
    setDraftByRowId({});
  }

  function onDraftChange(rowId, canonicalKey, value) {
    setDraftByRowId((prev) => {
      const current = prev[rowId] ?? {};
      return { ...prev, [rowId]: { ...current, [canonicalKey]: value } };
    });
  }

  function revertAllDrafts() {
    setDraftByRowId({});
  }

  function commitAll() {
    const allDrafts = draftByRowId;
    const ids = Object.keys(allDrafts);
    if (!ids.length) return;

    setRows((prev) =>
      prev.map((r) => {
        const draft = allDrafts[r.id];
        if (!draft) return r;
        let next = r;
        for (const [canonicalKey, value] of Object.entries(draft)) {
          next = updateCanonicalCell({ row: next, mapping, canonicalKey, value, allHeaders });
        }
        return next;
      })
    );
    setDraftByRowId({});
  }

  function ensureExportHasNeededColumns() {
    const needed = [];
    const billingHeader = mapping.billingId;
    const subfleetHeader = mapping.subfleet;

    if (!subfleetHeader) needed.push("Subfleet");
    if (!billingHeader) needed.push("BillingID");

    if (!needed.length) return allHeaders;

    const set = new Set(allHeaders);
    const next = [...allHeaders];
    for (const h of needed) {
      if (!set.has(h)) next.push(h);
    }
    return next;
  }

  function withMissingMappedColumnsAddedForExport(headers) {
    // If mapping doesn't point to a real header, we export into conventional header names.
    const subfleetHeader = mapping.subfleet || "Subfleet";
    const billingHeader = mapping.billingId || "BillingID";
    const issuedByHeader = mapping.issuedBy || "Issued By";
    const issuedToHeader = mapping.issuedTo || "Issued To";

    const set = new Set(headers);
    const next = [...headers];
    for (const h of [issuedByHeader, issuedToHeader, subfleetHeader, billingHeader]) {
      if (!set.has(h)) {
        set.add(h);
        next.push(h);
      }
    }
    return { headers: next, issuedByHeader, issuedToHeader, subfleetHeader, billingHeader };
  }

  function onExport() {
    const exportPayload = buildExportPayload(rows);
    const csv = exportRowsToCsv({ rows: exportPayload.exportRows, headers: exportPayload.headers });
    downloadTextFile(`truck-csv-cleaned-${new Date().toISOString().slice(0, 10)}.csv`, csv);
  }

  function buildExportPayload(
    inputRows,
    { includeTotalsRow, dropAmountUsedZeroRows } = { includeTotalsRow: false, dropAmountUsedZeroRows: true }
  ) {
    const baseHeaders = ensureExportHasNeededColumns();
    const { headers, issuedByHeader, issuedToHeader, subfleetHeader, billingHeader } =
      withMissingMappedColumnsAddedForExport(baseHeaders);

    const exportRows = inputRows.map((r) => {
      const canonical = effectiveCanonicalForRow(r);
      const raw = { ...r.raw };
      raw[issuedByHeader] = canonical.issuedBy ?? "";
      raw[issuedToHeader] = canonical.issuedTo ?? "";
      raw[subfleetHeader] = canonical.subfleet ?? "";
      raw[billingHeader] = canonical.billingId ?? "";
      return { raw };
    });

    // Export-time cleanup: remove rows where Amount Used == 0.
    // If the column doesn't exist, keep all rows.
    if (dropAmountUsedZeroRows) {
      const amountUsedHeader = findHeaderCI(headers, "Amount Used");
      if (amountUsedHeader) {
        for (let i = exportRows.length - 1; i >= 0; i--) {
          const n = parseAmountToNumber(exportRows[i].raw[amountUsedHeader]);
          if (Number.isFinite(n) && n === 0) exportRows.splice(i, 1);
        }
      }
    }

    if (includeTotalsRow) {
      const amountUsedHeader = findHeaderCI(headers, "Amount Used");
      const feeHeader = findHeaderCI(headers, "Fee");
      if (amountUsedHeader || feeHeader) {
        let amountUsedSum = 0;
        let feeSum = 0;

        for (const r of exportRows) {
          if (amountUsedHeader) {
            const n = parseAmountToNumber(r.raw[amountUsedHeader]);
            if (Number.isFinite(n)) amountUsedSum += n;
          }
          if (feeHeader) {
            const n = parseAmountToNumber(r.raw[feeHeader]);
            if (Number.isFinite(n)) feeSum += n;
          }
        }

        const totalRow = {};
        for (const h of headers) totalRow[h] = "";
        if (amountUsedHeader) totalRow[amountUsedHeader] = formatMoney(amountUsedSum);
        if (feeHeader) totalRow[feeHeader] = formatMoney(feeSum);

        exportRows.push({ raw: totalRow });
      }
    }

    return { headers, exportRows };
  }

  function onExportPerSubfleet() {
    const groups = groupRowsBySubfleet(rows, effectiveCanonicalForRow);
    const subfleets = [...groups.keys()].sort((a, b) => a.localeCompare(b));
    const filenames = makeUniqueFilenamesForSubfleets(subfleets);

    for (const subfleet of subfleets) {
      const subRows = groups.get(subfleet)?.rows ?? [];
      const exportPayload = buildExportPayload(subRows, { includeTotalsRow: true, dropAmountUsedZeroRows: true });
      const csv = exportRowsToCsv({ rows: exportPayload.exportRows, headers: exportPayload.headers });
      downloadTextFile(filenames.get(subfleet) ?? `${safeFilenamePart(subfleet)}_MoneyCodes.csv`, csv);
    }
  }

  async function onExportPerSubfleetZip() {
    const groups = groupRowsBySubfleet(rows, effectiveCanonicalForRow);
    const subfleets = [...groups.keys()].sort((a, b) => a.localeCompare(b));
    const filenames = makeUniqueFilenamesForSubfleets(subfleets);

    const zip = new JSZip();
    for (const subfleet of subfleets) {
      const subRows = groups.get(subfleet)?.rows ?? [];
      const exportPayload = buildExportPayload(subRows, { includeTotalsRow: true, dropAmountUsedZeroRows: true });
      const csv = exportRowsToCsv({ rows: exportPayload.exportRows, headers: exportPayload.headers });
      zip.file(filenames.get(subfleet) ?? `${safeFilenamePart(subfleet)}_MoneyCodes.csv`, csv);
    }

    const blob = await zip.generateAsync({ type: "blob" });
    const datePart = new Date().toISOString().slice(0, 10);
    downloadBlob(`Subfleets_MoneyCodes_${datePart}.zip`, blob);
  }

  function onReset() {
    setSources([]);
    setAllHeaders([]);
    setRows([]);
    setDraftByRowId({});
    setStatus("");
    setError("");
  }

  return (
    React.createElement("div", { className: "container" },
      React.createElement("div", { className: "header" },
        React.createElement("div", null,
          React.createElement("div", { className: "title" }, "Truck CSV Manager"),
          React.createElement(
            "div",
            { className: "subtitle" },
            "Autofill by Issued By + conflicts-to-top review + export"
          )
        ),
        React.createElement("div", { className: "row" },
          hasData &&
            React.createElement(
              "span",
              { className: `badge ${conflictCount ? "danger" : ""}` },
              React.createElement("span", { className: "mono" }, `${conflictCount}`),
              "conflict row(s)"
            ),
          React.createElement("button", { className: "danger", onClick: onReset, disabled: !sources.length }, "Reset")
        )
      ),

      React.createElement("div", { className: "panel", style: { marginBottom: 14 } },
        React.createElement("div", { className: "dropzone" },
          React.createElement("div", { className: "row" },
            React.createElement("div", { className: "grow" },
              React.createElement("div", { style: { fontWeight: 700, marginBottom: 6 } }, "Import CSV"),
              React.createElement(
                "div",
                { className: "muted" },
                "Drag & drop CSV files here, or pick files."
              )
            ),
            React.createElement("button", {
              className: "primary",
              onClick: () => fileInputRef.current?.click(),
            }, "Choose CSVs")
          ),
          React.createElement("input", {
            ref: fileInputRef,
            type: "file",
            accept: ".csv,text/csv",
            multiple: true,
            style: { display: "none" },
            onChange: (e) => onFilesSelected(e.target.files),
          }),
          React.createElement("div", { style: { height: 10 } }),
          React.createElement("div", {
            onDragOver: (e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            },
            onDrop: (e) => {
              e.preventDefault();
              onFilesSelected(e.dataTransfer.files);
            },
            className: "muted",
            style: { fontSize: 12 },
          }, sources.length ? `${sources.length} file(s) loaded.` : "Drop files anywhere in this box.")
        ),

        (status || error) &&
          React.createElement("div", { style: { marginTop: 12 } },
            status && React.createElement("div", { className: "muted" }, status),
            error && React.createElement("div", { className: "badge danger", style: { marginTop: 8 } }, error)
          )
      ),

      sources.length > 0 &&
        React.createElement("div", { className: "panel", style: { marginBottom: 14 } },
          React.createElement("div", { style: { fontWeight: 700, marginBottom: 12 } }, "Column mapping"),
          React.createElement("div", { className: "mappingGrid" },
            CANONICAL_FIELDS.map((f) =>
              React.createElement(React.Fragment, { key: f.key },
                React.createElement("div", { className: "muted" }, f.label),
                React.createElement(
                  "select",
                  {
                    value: mapping[f.key] ?? "",
                    onChange: (e) => {
                      const next = { ...mapping, [f.key]: e.target.value };
                      rebuildFromMapping(next);
                    },
                  },
                  React.createElement("option", { value: "" }, "(not mapped)"),
                  allHeaders.map((h) => React.createElement("option", { key: h, value: h }, h))
                )
              )
            )
          ),
          React.createElement("div", { style: { marginTop: 12 }, className: "row" },
            React.createElement("button", {
              onClick: () => rebuildFromMapping(guessMappingFromHeaders(allHeaders)),
            }, "Auto-detect"),
            React.createElement("button", {
              onClick: () => rebuildFromMapping(defaultMapping()),
            }, "Clear mapping"),
            React.createElement("span", { className: "muted", style: { fontSize: 12 } }, "Mapping is saved locally in your browser.")
          )
        ),

      hasData &&
        React.createElement("div", { className: "panel" },
          React.createElement("div", { className: "row", style: { justifyContent: "space-between", marginBottom: 12 } },
            React.createElement("div", null,
              React.createElement("div", { style: { fontWeight: 700 } }, "Review & edit"),
              React.createElement("div", { className: "muted", style: { fontSize: 12 } },
                "Autofill applies to specific Issued By rows. Other rows are checked: Issued To vs Subfleet."
              )
            ),
            React.createElement("div", { className: "row" },
              React.createElement("label", null,
                React.createElement("input", {
                  type: "checkbox",
                  checked: showConflictsOnly,
                  onChange: (e) => setShowConflictsOnly(e.target.checked),
                }),
                "Conflicts only"
              ),
              React.createElement("button", { className: "primary", onClick: onExport }, "Export CSV")
            )
          ),
          React.createElement("div", { className: "row", style: { marginBottom: 12 } },
            React.createElement(
              "span",
              { className: "muted", style: { fontSize: 12 } },
              "Tip: your browser may ask to allow multiple downloads."
            ),
            React.createElement("div", { className: "grow" }),
            React.createElement("button", { onClick: commitAll, disabled: Object.keys(draftByRowId).length === 0 }, "Commit all"),
            React.createElement("button", { onClick: revertAllDrafts, disabled: Object.keys(draftByRowId).length === 0 }, "Revert all"),
            React.createElement("button", { onClick: onExportPerSubfleet }, "Export per subfleet"),
            React.createElement("button", { onClick: onExportPerSubfleetZip }, "Export subfleets ZIP")
          ),

          React.createElement("div", { className: "tableWrap" },
            React.createElement("table", null,
              React.createElement("thead", null,
                React.createElement("tr", null,
                  React.createElement(
                    "th",
                    {
                      style: { cursor: "default" },
                    },
                    "Conflict"
                  ),
                  React.createElement("th", null, "Source"),
                  React.createElement("th", null, "Row"),
                  // No per-row commit/revert column (global actions only)
                  CANONICAL_FIELDS.map((f) => {
                    return React.createElement(
                      "th",
                      {
                        key: f.key,
                        style: { cursor: "default" },
                      },
                      f.label
                    );
                  })
                )
              ),
              React.createElement("thead", null,
                React.createElement("tr", { className: "filterRow" },
                  React.createElement(
                    "th",
                    null,
                    React.createElement(
                      "select",
                      {
                        value: filters.conflict,
                        onChange: (e) => setFilters((p) => ({ ...p, conflict: e.target.value })),
                      },
                      React.createElement("option", { value: "ALL" }, "All"),
                      React.createElement("option", { value: "CONFLICT" }, "Conflict"),
                      React.createElement("option", { value: "DRAFT" }, "Draft"),
                      React.createElement("option", { value: "AUTOFILL" }, "Autofill"),
                      React.createElement("option", { value: "OK" }, "OK")
                    )
                  ),
                  React.createElement(
                    "th",
                    null,
                    React.createElement(
                      "button",
                      {
                        className: "filterBtn",
                        onClick: () => {
                          setFilters({ conflict: "ALL", issuedBy: "", issuedTo: "", subfleet: "", billingId: "" });
                        },
                      },
                      "Clear"
                    )
                  ),
                  React.createElement("th", null),
                  CANONICAL_FIELDS.map((f) => {
                    const v =
                      f.key === "issuedBy"
                        ? filters.issuedBy
                        : f.key === "issuedTo"
                          ? filters.issuedTo
                          : f.key === "subfleet"
                            ? filters.subfleet
                            : f.key === "billingId"
                              ? filters.billingId
                              : null;
                    if (v == null) return React.createElement("th", { key: `f-${f.key}` }, null);
                    return React.createElement(
                      "th",
                      { key: `f-${f.key}` },
                      React.createElement("input", {
                        className: "filterInput",
                        value: v,
                        placeholder: "Filter…",
                        onChange: (e) => {
                          const val = e.target.value;
                          setFilters((p) => {
                            if (f.key === "issuedBy") return { ...p, issuedBy: val };
                            if (f.key === "issuedTo") return { ...p, issuedTo: val };
                            if (f.key === "subfleet") return { ...p, subfleet: val };
                            return { ...p, billingId: val };
                          });
                        },
                      })
                    );
                  })
                )
              ),
              React.createElement("tbody", null,
                viewRows.map((r) => {
                  const draft = draftByRowId[r.id] ?? null;
                  const hasDraft = Boolean(draft && Object.keys(draft).length);
                  const status = getRowStatus(r);
                  let badgeText = "OK";
                  let badgeClass = "badge";
                  if (status === "CONFLICT") {
                    badgeText = "CONFLICT";
                    badgeClass = "badge danger";
                  } else if (status === "AUTOFILL") {
                    badgeText = "AUTOFILL";
                    badgeClass = "badge ok";
                  }
                  if (hasDraft) {
                    badgeText = "DRAFT";
                    badgeClass = "badge warn";
                  }

                  return React.createElement("tr", { key: r.id },
                    React.createElement("td", null, React.createElement("span", { className: badgeClass }, badgeText)),
                    React.createElement("td", { className: "mono muted" }, r.sourceFile),
                    React.createElement("td", { className: "mono muted" }, String(r.sourceRowIndex)),
                    CANONICAL_FIELDS.map((f) =>
                      React.createElement("td", { key: f.key },
                        React.createElement("input", {
                          className: "cellInput",
                          value: (draft && draft[f.key] != null) ? draft[f.key] : (r.canonical[f.key] ?? ""),
                          onChange: (e) => onDraftChange(r.id, f.key, e.target.value),
                        })
                      )
                    )
                  );
                })
              )
            )
          )
        )
    )
  );
}

