import pandas as pd
import numpy as np
import json
import re

SRC = '/mnt/user-data/uploads/For_AI_Dashboard_.xlsx'
GP_CORRECTION_FACTOR = 18.13 / 17.08  # derived previously from GP sheet vs raw GP AT Amount (approximate, reused per user instruction)

print("Loading Location Master...")
loc = pd.read_excel(SRC, sheet_name='Location Master')
loc.columns = [c.strip() for c in loc.columns]
loc_map = loc.set_index('Centre Name').to_dict('index')

print("Loading raw data sheets...")
raw_frames = []
for sn in ['Raw Data 24-25', 'Raw Data 2025-26', 'Rawdata 26-27']:
    df = pd.read_excel(SRC, sheet_name=sn)
    df.columns = [c.strip() for c in df.columns]
    # normalize TXN Month / TXNMonth
    if 'TXN Month' in df.columns and 'TXNMonth' not in df.columns:
        df = df.rename(columns={'TXN Month': 'TXNMonth'})
    keep = ['Branch ID','Branch City','TXNDate','Transaction Type','Status',
            'Item_Name','Business Unit','Category','Brand','Product Family',
            'GP AT Amount','Total']
    for k in keep:
        if k not in df.columns:
            df[k] = np.nan
    raw_frames.append(df[keep])
    print(f"  {sn}: {len(df)} rows")

raw = pd.concat(raw_frames, ignore_index=True)
print(f"Total raw rows: {len(raw)}")

# TXNDate arrives as native datetime in some sheets and as DD-MM-YYYY text strings in
# others (e.g. 'Raw Data 24-25') -- dayfirst=True parses both correctly without dropping rows.
raw['TXNDate'] = pd.to_datetime(raw['TXNDate'], dayfirst=True, errors='coerce')
n_before = len(raw)
raw = raw.dropna(subset=['TXNDate'])
print(f"Rows with valid TXNDate: {len(raw)} / {n_before}")
raw['Total'] = pd.to_numeric(raw['Total'], errors='coerce').fillna(0)
raw['GP AT Amount'] = pd.to_numeric(raw['GP AT Amount'], errors='coerce').fillna(0)
raw['GP Corrected'] = raw['GP AT Amount'] * GP_CORRECTION_FACTOR

raw['Period'] = raw['TXNDate'].dt.strftime('%Y-%m')
raw['Month'] = raw['TXNDate'].dt.strftime('%b %y')

def fy_of(dt):
    y = dt.year
    if dt.month >= 4:
        return f"FY{str(y)[2:]}-{str(y+1)[2:]}"
    else:
        return f"FY{str(y-1)[2:]}-{str(y)[2:]}"

def fq_of(dt):
    fy = fy_of(dt)
    m = dt.month
    if m in (4,5,6): q = 1
    elif m in (7,8,9): q = 2
    elif m in (10,11,12): q = 3
    else: q = 4
    return f"{fy} Q{q}"

raw['FY'] = raw['TXNDate'].apply(fy_of)
raw['FQ'] = raw['TXNDate'].apply(fq_of)

raw['ARM'] = raw['Branch ID'].map(lambda x: loc_map.get(x, {}).get('ARM', 'Unassigned'))
raw['State'] = raw['Branch ID'].map(lambda x: loc_map.get(x, {}).get('State', 'Unmapped'))
raw['LocationType'] = raw['Branch ID'].map(lambda x: loc_map.get(x, {}).get('Location Type', 'Unmapped'))

print("Loading CSAT...")
# Structure: row0 = ['Ship-To','Metrics', <month dates...>], data rows = [Centre, 'CSAT', v1, v2, ...]
csat = pd.read_excel(SRC, sheet_name='CSAT', header=0)
csat.columns = ['Centre', 'Metric'] + list(csat.columns[2:])
csat = csat.drop(columns=['Metric'])
print("CSAT columns:", csat.columns.tolist()[:5], '...', len(csat.columns))

def load_target_sheet(name):
    df = pd.read_excel(SRC, sheet_name=name, header=3)
    df.columns = [str(c).strip() for c in df.columns]
    id_col = df.columns[0]
    df = df.rename(columns={id_col: 'Centre'})
    df = df.dropna(subset=['Centre'])
    month_cols = [c for c in df.columns if c != 'Centre']
    long = df.melt(id_vars='Centre', value_vars=month_cols, var_name='MonthLabel', value_name='Target')
    long = long.dropna(subset=['Target'])
    def parse_month(lbl):
        try:
            if hasattr(lbl, 'strftime'):
                return lbl.strftime('%Y-%m')
            s = str(lbl).strip()
            dt = pd.to_datetime(s, format='%b %y', errors='coerce')
            if pd.isna(dt):
                dt = pd.to_datetime(s, errors='coerce')
            return dt.strftime('%Y-%m') if not pd.isna(dt) else None
        except Exception:
            return None
    long['Period'] = long['MonthLabel'].apply(parse_month)
    long = long.dropna(subset=['Period'])
    return long[['Centre','Period','Target']]

print("Loading Revenue Target / CSAT Target...")
rev_target = load_target_sheet('Revenue Target')
csat_target = load_target_sheet('CSAT Target')
print(f"Revenue Target rows: {len(rev_target)}, CSAT Target rows: {len(csat_target)}")

# ---------------- Aggregations ----------------

def agg_period(df, extra_group=None):
    grp = ['Period']
    if extra_group:
        grp = grp + extra_group
    g = df.groupby(grp).agg(Revenue=('Total','sum'), GP=('GP Corrected','sum')).reset_index()
    g['GP_pct'] = (g['GP'] / g['Revenue'] * 100).round(2)
    return g

daily = raw.groupby(raw['TXNDate'].dt.strftime('%Y-%m-%d')).agg(Revenue=('Total','sum'), GP=('GP Corrected','sum')).reset_index().rename(columns={'TXNDate':'Date'})
daily = daily.sort_values('Date')

monthly = agg_period(raw)
monthly = monthly.sort_values('Period')
monthly['FY'] = monthly['Period'].map(lambda p: raw.loc[raw['Period']==p,'FY'].iloc[0] if (raw['Period']==p).any() else None)
monthly['FQ'] = monthly['Period'].map(lambda p: raw.loc[raw['Period']==p,'FQ'].iloc[0] if (raw['Period']==p).any() else None)

by_centre = agg_period(raw, ['Branch ID','State','ARM','LocationType'])
# BU / Category kept at centre grain (not just global) so the client can re-derive any
# state/ARM/location-type/BU/category cut from one consistent source, joined via `centres`.
by_bu = agg_period(raw, ['Branch ID','Business Unit'])
by_category = agg_period(raw, ['Branch ID','Category'])
by_item = raw.groupby(['Period','Branch ID','Item_Name']).agg(Revenue=('Total','sum')).reset_index()

print("Building centre master list...")
centres = loc[['Centre Name','ARM','State','Location Type']].drop_duplicates().rename(columns={'Centre Name':'Centre','Location Type':'LocationType'})

print("Merging Revenue Target with actuals by centre...")
centre_rev_actual = by_centre.rename(columns={'Branch ID':'Centre'})[['Period','Centre','Revenue','GP','GP_pct']]
rev_ta = rev_target.merge(centre_rev_actual[['Period','Centre','Revenue']], on=['Period','Centre'], how='left')
rev_ta['Revenue'] = rev_ta['Revenue'].fillna(0)
rev_ta['Achievement_pct'] = np.where(rev_ta['Target']>0, (rev_ta['Revenue']/rev_ta['Target']*100).round(1), np.nan)

# CSAT actuals
csat_month_cols = [c for c in csat.columns[1:] if not str(c).lower().startswith('unnamed')]
csat_long = csat.melt(id_vars='Centre', value_vars=csat_month_cols, var_name='MonthLabel', value_name='CSAT')
csat_long = csat_long.dropna(subset=['CSAT','Centre'])
def parse_month2(lbl):
    try:
        if hasattr(lbl, 'strftime'):
            return lbl.strftime('%Y-%m')
        s = str(lbl).strip()
        dt = pd.to_datetime(s, format='%b %y', errors='coerce')
        if pd.isna(dt):
            dt = pd.to_datetime(s, errors='coerce')
        return dt.strftime('%Y-%m') if not pd.isna(dt) else None
    except Exception:
        return None
csat_long['Period'] = csat_long['MonthLabel'].apply(parse_month2)
csat_long = csat_long.dropna(subset=['Period'])
csat_long['CSAT'] = pd.to_numeric(csat_long['CSAT'], errors='coerce')
csat_long = csat_long.dropna(subset=['CSAT'])
# normalize to 0-100 scale if looks like 0-1
if csat_long['CSAT'].max() <= 1.5:
    csat_long['CSAT'] = csat_long['CSAT'] * 100

csat_ta = csat_target.merge(csat_long[['Period','Centre','CSAT']], on=['Period','Centre'], how='left')
csat_ta['Achievement_pct'] = np.where(csat_ta['Target']>0, (csat_ta['CSAT']/csat_ta['Target']*100).round(1), np.nan)

print("Writing outputs...")
out = {
    'meta': {
        'gp_correction_factor': round(GP_CORRECTION_FACTOR, 4),
        'gp_correction_note': 'Approximate factor reused from prior GP-sheet-derived correction (no GP actuals sheet in this file); flagged in UI.',
        'periods': sorted(monthly['Period'].unique().tolist()),
        'generated_note': 'Built from For_AI_Dashboard_.xlsx'
    },
    'centres': centres.to_dict('records'),
    'daily': daily.to_dict('records'),
    'monthly': monthly.to_dict('records'),
    'by_centre': by_centre.rename(columns={'Branch ID':'Centre'}).to_dict('records'),
    'by_bu': by_bu.rename(columns={'Branch ID':'Centre'}).to_dict('records'),
    'by_category': by_category.rename(columns={'Branch ID':'Centre'}).to_dict('records'),
    'by_item': by_item.rename(columns={'Branch ID':'Centre'}).to_dict('records'),
    'revenue_target_achievement': rev_ta.to_dict('records'),
    'csat_target_achievement': csat_ta.to_dict('records'),
    'csat_actual': csat_long.to_dict('records'),
}

def clean(o):
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, list):
        return [clean(v) for v in o]
    if isinstance(o, float) and (np.isnan(o) or np.isinf(o)):
        return None
    return o

out = clean(out)

with open('/home/claude/build/master_data.json', 'w') as f:
    json.dump(out, f, default=str)

print("Done. Sizes:")
for k, v in out.items():
    if isinstance(v, list):
        print(f"  {k}: {len(v)} rows")
import os
print("File size MB:", os.path.getsize('/home/claude/build/master_data.json')/1e6)
