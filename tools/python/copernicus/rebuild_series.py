"""Build the coastal sea temperature series from scratch (one-off, ~45 min on the Pi).

Downloads the reprocessed (REP) record a year at a time from 1982, then the
recent near-real-time (NRT) days, and writes the processed files and outputs
that run_update_and_publish.py maintains nightly afterwards.

Each finished year is cached in _raw/rebuild/, so an interrupted run resumes
where it stopped. Existing processed files and results are copied to
_processed/backup-<timestamp>/ before the new ones are written.

    python tools/python/copernicus/rebuild_series.py
"""

from __future__ import annotations

import importlib.util
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

import pandas as pd

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

from _log import info, pass_, warn  # noqa: E402

spec = importlib.util.spec_from_file_location("copernicus_update_processed", SCRIPT_DIR / "01_update_processed.py")
upd = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = upd
spec.loader.exec_module(upd)

CACHE_DIR = upd.RAW_DIR / "rebuild"
PLOT_SCRIPT = SCRIPT_DIR / "02_create_linear_plot.py"
FETCH_ATTEMPTS = 3
RETRY_WAIT_SECONDS = 60
# NRT history to download: enough before the REP end for a full offset window.
NRT_LEAD_DAYS = 120


def _fetch_with_retries(label: str, dataset_id: str, first: pd.Timestamp, last: pd.Timestamp) -> pd.Series:
    for attempt in range(1, FETCH_ATTEMPTS + 1):
        try:
            return upd.fetch_coastal_means(label, dataset_id, first, last)
        except Exception as exc:
            if attempt == FETCH_ATTEMPTS:
                raise
            warn(f"{label} {first.date()}..{last.date()} attempt {attempt} failed ({exc}); retrying in {RETRY_WAIT_SECONDS}s")
            time.sleep(RETRY_WAIT_SECONDS)
    raise AssertionError("unreachable")


def _rep_year(year: int, rep_end: pd.Timestamp) -> pd.Series:
    first = pd.Timestamp(f"{year}-01-01")
    last = min(pd.Timestamp(f"{year}-12-31"), rep_end)
    cache = CACHE_DIR / f"rep_{year}_{last.strftime('%m%d')}.csv"
    if cache.exists():
        series = pd.read_csv(cache, index_col=0, parse_dates=True).iloc[:, 0]
        series.index = series.index.normalize()
        return series
    started = time.monotonic()
    series = _fetch_with_retries("REP", upd.REP_DATASET_ID, first, last)
    expected = (last - first).days + 1
    if len(series) != expected:
        raise RuntimeError(f"REP {year}: got {len(series)} days, expected {expected}")
    series.rename("sst_degC").to_csv(cache)
    info(f"REP {year}: {len(series)} days, mean {series.mean():.2f} degC ({time.monotonic() - started:.0f}s)")
    return series


def _back_up_existing() -> None:
    existing = [
        path
        for path in (upd.DAILY_SERIES_FILE, upd.REP_SERIES_FILE, upd.NRT_SERIES_FILE, upd.SUMMARY_FILE,
                     upd.RESULTS_DIR / "uk_sst_daily_linear_historical_vs_current.png")
        if path.exists()
    ]
    if not existing:
        return
    backup = upd.PROCESSED_DIR / f"backup-{datetime.now().strftime('%Y%m%d-%H%M%S')}"
    backup.mkdir(parents=True)
    for path in existing:
        shutil.copy2(path, backup / path.name)
    info(f"Backed up {len(existing)} existing file(s) to {backup}")


def main() -> None:
    started = time.monotonic()
    upd._prepare_directories()
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    upd._login()

    rep_end = upd.dataset_time_end(upd.REP_DATASET_ID)
    nrt_end = upd.dataset_time_end(upd.NRT_DATASET_ID)
    info(f"Rebuilding from {upd.REP_DATASET_ID} (to {rep_end.date()}) + {upd.NRT_DATASET_ID} (to {nrt_end.date()})")

    years = range(upd.SERIES_START.year, rep_end.year + 1)
    rep = pd.concat([_rep_year(year, rep_end) for year in years]).sort_index()
    rep = rep[~rep.index.duplicated(keep="last")]
    expected = (rep_end - upd.SERIES_START).days + 1
    if len(rep) != expected or rep.isna().any():
        raise RuntimeError(f"REP record has {len(rep)} days ({int(rep.isna().sum())} empty), expected {expected}")
    pass_(f"REP record complete: {rep.index.min().date()}..{rep.index.max().date()}, {len(rep)} days")

    nrt_start = rep_end - pd.Timedelta(days=NRT_LEAD_DAYS)
    nrt = _fetch_with_retries("NRT", upd.NRT_DATASET_ID, nrt_start, nrt_end)
    pass_(f"NRT fetched: {nrt.index.min().date()}..{nrt.index.max().date()}, {len(nrt)} days")

    offset = upd.nrt_offset(rep, nrt, previous=None)
    combined = upd.combine(rep, nrt, offset.value)
    info(f"NRT offset {offset.value:+.3f} degC over {offset.days} days "
         f"({offset.window_start.date()}..{offset.window_end.date()})")

    _back_up_existing()
    upd.save_series(upd.REP_SERIES_FILE, rep, "rep_coastal_mean_degC")
    upd.save_series(upd.NRT_SERIES_FILE, nrt, "nrt_raw_coastal_mean_degC")
    upd.save_series(upd.DAILY_SERIES_FILE, combined, "uk_sst_daily_mean_continuous_degC")
    upd.SUMMARY_FILE.unlink(missing_ok=True)
    upd.save_diagnostics(upd.build_diagnostics(rep, nrt, offset, rep_end))

    info("Rendering plot and summary")
    subprocess.run([sys.executable, str(PLOT_SCRIPT)], cwd=SCRIPT_DIR, check=True)
    pass_(f"Rebuild complete in {(time.monotonic() - started) / 60:.1f} min; series ends {combined.index.max().date()}")


if __name__ == "__main__":
    main()
