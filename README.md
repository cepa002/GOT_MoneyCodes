# Truck CSV Manager (local-first)

Small browser app to:
- Import CSV files (drag & drop)
- Map CSV headers to canonical fields (`Issued By`, `Issued To`, `Subfleet`, `BillingID`)
- Apply rules:
  - **Autofill** `Subfleet` + `BillingID` for specific `Issued By` values
  - For all other rows, **flag conflict** when `Issued To` != `Subfleet` (normalized compare)
- Review conflicts first / conflicts only
- Inline edit cells
- Export cleaned CSV

## Rules (current)

Autofill is an **exact match, case-sensitive** lookup on `Issued By`:

- `FLT_8265137KL` -> `Subfleet=7KL`, `BillingID=GOT`
- `FLT_826513AFGMaint` -> `Subfleet=AFG`, `BillingID=GOT`
- `FLT_826513Loads` -> `Subfleet=LoadS`, `BillingID=GOT`
- `FLT_849299CBIacc` -> `Subfleet=CBI`, `BillingID=RS`

Autofill behavior:
- If the cell is empty → fill it
- If non-empty but different → mark conflict (no overwrite)

## Run locally (no npm needed)

From the project folder:

```bash
python3 -m http.server 5173
```

Then open `http://localhost:5173` in your browser.

If you see “Address already in use”, pick another port, e.g.:

```bash
python3 -m http.server 8080
```

## Deploy to GitHub Pages (simple static hosting)

This is a static app (no build step). You can:
- Push these files to a GitHub repo
- Enable GitHub Pages on the `main` branch root

## Notes

- Column mapping is saved in your browser `localStorage` (per device/browser).
- If you don’t map a column, export will still include conventional `Subfleet` / `BillingID` columns.
- “Export per subfleet” triggers multiple downloads; your browser may ask you to allow multiple files.
- If your browser still caps multiple downloads (often ~10), use “Export subfleets ZIP” which downloads one zip containing all `Subfleet_MoneyCodes.csv` files.

