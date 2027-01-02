"""Monthly sea-temperature ranges near the coast, for the wetsuit finder article.

Reads the daily 0.05-degree Copernicus satellite sea-surface temperatures for Britain and Ireland
(cmems_obs-sst_atl_phy_my_l3s_P1D-m, downloaded by the animations project) and writes, for every sea
cell near the coast, the 10th, 50th and 90th percentile of the daily temperatures in each calendar
month over the last ten full years.

The satellite data has gaps under cloud, so a cell's month is kept only when it has at least
MIN_DAYS observations across the ten years; otherwise that month is null for the cell, and the
server looks a little further out for it.

    python tools/python/copernicus/wetsuit_finder_data.py \
        "D:/Files/Coding/Python/copernicus/animations/temps/_raw/cmems_obs-sst_atl_phy_my_l3s_P1D-m.nc"

Output (committed, as the history it summarises does not change):
    src/server-data/wetsuit-finder-sea-temperatures.json
"""

from __future__ import annotations

import argparse
import json
import warnings
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import xarray as xr
from scipy.ndimage import binary_dilation

REPO_ROOT = Path(__file__).resolve().parents[3]
OUTPUT = REPO_ROOT / "src" / "server-data" / "wetsuit-finder-sea-temperatures.json"
VARIABLE = "sea_surface_temperature"
FIRST_YEAR, LAST_YEAR = 2016, 2025
COAST_CELLS = 6        # keep sea cells within 6 cells (about 0.3 degrees, 20-30 km) of land
MIN_DAYS = 20          # observations needed across the ten years for a cell's month to count
PERCENTILES = (10, 50, 90)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="the cmems_obs-sst_atl_phy_my_l3s_P1D-m NetCDF file")
    parser.add_argument("--out", type=Path, default=OUTPUT)
    args = parser.parse_args()

    ds = xr.open_dataset(args.source)
    sst = ds[VARIABLE].sel(time=slice(f"{FIRST_YEAR}-01-01", f"{LAST_YEAR}-12-31"))
    years = sorted(set(sst["time"].dt.year.values.tolist()))
    if years[0] != FIRST_YEAR or years[-1] != LAST_YEAR:
        raise SystemExit(f"The file covers {years[0]}-{years[-1]}, not {FIRST_YEAR}-{LAST_YEAR}")
    lats = ds["latitude"].values
    lons = ds["longitude"].values
    offset = 273.15 if ds[VARIABLE].attrs.get("units", "K").lower().startswith("k") else 0.0

    stats = np.full((12, len(PERCENTILES), len(lats), len(lons)), np.nan, dtype=np.float32)
    counts = np.zeros((12, len(lats), len(lons)), dtype=np.int32)
    months = sst["time"].dt.month.values
    for month in range(1, 13):
        days = np.asarray(sst.isel(time=np.where(months == month)[0]).values, dtype=np.float32) - offset
        counts[month - 1] = np.isfinite(days).sum(axis=0)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)   # all-NaN land cells
            stats[month - 1] = np.nanpercentile(days, PERCENTILES, axis=0)
        print(f"Month {month:2d}: {days.shape[0]} days, median of cell medians {np.nanmedian(stats[month - 1, 1]):.1f} C")

    # Land is where the satellite never saw the sea; the coastal band is the sea next to it.
    land = counts.sum(axis=0) == 0
    coastal = binary_dilation(land, iterations=COAST_CELLS) & ~land
    enough = counts >= MIN_DAYS                                   # (12, lat, lon)
    keep = coastal & enough.any(axis=0)

    cells = np.argwhere(keep)
    values = []
    for i, j in cells:
        # Tenths of a degree, month by month: p10, p50, p90; null for a month with too few observations.
        row = []
        for m in range(12):
            row += [int(round(float(v) * 10)) for v in stats[m, :, i, j]] if enough[m, i, j] else [None] * len(PERCENTILES)
        values.append(row)
    full = int((coastal & enough.all(axis=0)).sum())
    output = {
        "schemaVersion": 1,
        "source": "E.U. Copernicus Marine Service, SST_ATL_PHY_L3S_MY_010_038 (doi:10.48670/moi-00311)",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "firstYear": FIRST_YEAR,
        "lastYear": LAST_YEAR,
        "percentiles": list(PERCENTILES),
        "grid": {
            "lat0": round(float(lats[0]), 5), "lon0": round(float(lons[0]), 5),
            "step": round(float(lats[1] - lats[0]), 5),
            "nLat": int(len(lats)), "nLon": int(len(lons)),
        },
        # Cell index = latIndex * nLon + lonIndex. Values: 12 months x 3 percentiles, in tenths of a
        # degree C, null where a month had fewer than minDays observations.
        "minDays": MIN_DAYS,
        "cells": [int(i * len(lons) + j) for i, j in cells],
        "values": values,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(output, separators=(",", ":")))
    print(f"{len(cells)} coastal cells ({full} with every month) of {int((~land).sum())} sea cells; wrote {args.out} "
          f"({args.out.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
