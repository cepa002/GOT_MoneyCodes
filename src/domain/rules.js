import { normalizeForCompare } from "../lib/normalize.js";

/**
 * Exact-match, case-sensitive IssuedBy autofill rules.
 * Format: IssuedBy -> { subfleet, billingId }
 */
export const ISSUED_BY_AUTOFILL = new Map([
  ["FLT_8265137KL", { subfleet: "7KL", billingId: "GOT" }],
  ["FLT_826513AFGMaint", { subfleet: "AFG", billingId: "GOT" }],
  ["FLT_826513Loads", { subfleet: "LoadS", billingId: "GOT" }],
  ["FLT_849299CBIacc", { subfleet: "CBI", billingId: "RS" }],
]);

export function getAutofillForIssuedBy(issuedBy) {
  if (!issuedBy) return null;
  return ISSUED_BY_AUTOFILL.get(issuedBy) ?? null;
}

/**
 * Applies rules to a row, without mutating it.
 *
 * @param {object} args
 * @param {Record<string, string>} args.row - current row values (canonical keys)
 * @returns {{
 *   nextRow: Record<string, string>,
 *   conflicts: {
 *     issuedToSubfleet?: boolean,
 *     autofillSubfleet?: boolean,
 *     autofillBillingId?: boolean,
 *   },
 *   meta: {
 *     isAutofillRow: boolean,
 *     expectedSubfleet?: string,
 *     expectedBillingId?: string,
 *   }
 * }}
 */
export function applyRulesToCanonicalRow({ row }) {
  const issuedBy = row.issuedBy ?? "";
  const issuedTo = row.issuedTo ?? "";
  const subfleet = row.subfleet ?? "";
  const billingId = row.billingId ?? "";

  const auto = getAutofillForIssuedBy(issuedBy);
  const conflicts = {};
  const nextRow = { ...row };

  if (auto) {
    const expectedSubfleet = auto.subfleet;
    const expectedBillingId = auto.billingId;

    if (!subfleet) {
      nextRow.subfleet = expectedSubfleet;
    } else if (subfleet !== expectedSubfleet) {
      conflicts.autofillSubfleet = true;
    }

    if (!billingId) {
      nextRow.billingId = expectedBillingId;
    } else if (billingId !== expectedBillingId) {
      conflicts.autofillBillingId = true;
    }

    return {
      nextRow,
      conflicts,
      meta: {
        isAutofillRow: true,
        expectedSubfleet,
        expectedBillingId,
      },
    };
  }

  const issuedToN = normalizeForCompare(issuedTo);
  const subfleetN = normalizeForCompare(subfleet);
  const oneMissing = Boolean(issuedToN) !== Boolean(subfleetN);
  const bothPresentButDifferent = issuedToN && subfleetN && issuedToN !== subfleetN;
  if (oneMissing || bothPresentButDifferent) conflicts.issuedToSubfleet = true;

  return {
    nextRow,
    conflicts,
    meta: { isAutofillRow: false },
  };
}

