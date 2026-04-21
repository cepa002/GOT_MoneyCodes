export const CANONICAL_FIELDS = [
  { key: "issuedBy", label: "Issued By" },
  { key: "issuedTo", label: "Issued To" },
  { key: "subfleet", label: "Subfleet" },
  { key: "billingId", label: "BillingID" },
];

export function defaultMapping() {
  /** @type {Record<string, string>} */
  const m = {};
  for (const f of CANONICAL_FIELDS) m[f.key] = "";
  return m;
}

export function guessMappingFromHeaders(headers) {
  const lower = headers.map((h) => [h, h.trim().toLowerCase()]);
  const mapping = defaultMapping();

  for (const [raw, h] of lower) {
    if (!mapping.issuedBy && (h === "issued by" || h === "issuedby")) mapping.issuedBy = raw;
    if (!mapping.issuedTo && (h === "issued to" || h === "issuedto")) mapping.issuedTo = raw;
    if (!mapping.subfleet && h === "subfleet") mapping.subfleet = raw;
    if (!mapping.billingId && (h === "billingid" || h === "billing id")) mapping.billingId = raw;
  }

  return mapping;
}

