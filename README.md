# Aptronix Command Center — WIP v2

## Files
- `index.html` — the dashboard (open directly, or host on GitHub Pages)
- `app.js` — all dashboard logic (filters, charts, all 15 sections)
- `build_master.py` — the ETL script that rebuilds index.html's embedded dataset from `For_AI_Dashboard_.xlsx`

## To refresh with new data
1. Update/replace `For_AI_Dashboard_.xlsx` (same sheet names: Revenue Target, GP Target, CSAT Target, CSAT, Raw Data 24-25, Raw Data 2025-26, Rawdata 26-27, Location Master).
2. Run: `python3 build_master.py` — writes `master_data.json`.
3. Re-inject into the HTML template (see the "template.html + master_data.json -> index.html" merge step) or ask Claude to do this step — it's a one-line JSON swap.

## Known caveats (flagged in the UI too)
- **GP figures are approximate.** This data export has no GP-actuals sheet (the one with "GP AT Amount + SVC Part Incentive"), so GP uses a reused correction factor (×1.0615) on raw GP AT Amount. Add that sheet back to get an exact figure.
- **License sales targets are not included yet** — no target sheet exists for License in the current master file. Add a "License Target" sheet (same layout as Revenue Target) to enable it.
- **CSAT Target** is only filled for 20/34 centres — the rest show "no target" in the Targets page.
- Custom date-range filter is exact-day for the top-level Revenue/GP KPI cards; all other breakdowns (state/ARM/BU/etc.) bucket at month granularity.

## Filters
Fiscal Year, Quarter, Month, custom date range, Location Type, State, ARM — all compound together and apply consistently across every one of the 15 sections (including Target vs Achievement). Reset Filters clears everything.
