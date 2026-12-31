"""Nightly update of the coastal sea temperature series.

Sources, both on the same 0.05 degree grid and coastal mask:
  * REP: ESA SST CCI reprocessed L4 analysis (climate-quality, about 2-3 weeks behind).
  * NRT: Met Office OSTIA near-real-time L4 analysis (about 1 day behind).

The published series is REP up to its last day, then NRT shifted by a rolling
offset: the mean REP-NRT difference over the latest NRT_OFFSET_WINDOW_DAYS
days both cover. Recomputing it nightly keeps it tracking any seasonal bias.

Processed files (built from scratch by rebuild_series.py):
  _processed/rep_daily__degc.nc                       REP coastal means, 1982 onwards
  _processed/nrt_raw_daily__degc.nc                   raw NRT coastal means, recent days only
  _processed/uk_sst_daily_continuous_series__degc.nc  the combined series 02_create_linear_plot.py reads
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import NamedTuple

import copernicusmarine
import numpy as np
import pandas as pd
import xarray as xr
from dotenv import load_dotenv
from matplotlib.path import Path as MplPath
from scipy.ndimage import distance_transform_edt

from _log import info, pass_, warn

SERVER_DIR = Path(__file__).resolve().parent
RAW_DIR = SERVER_DIR / "_raw"
PROCESSED_DIR = SERVER_DIR / "_processed"
ASSETS_DIR = SERVER_DIR / "_assets"
RESULTS_DIR = SERVER_DIR / "_results"

DAILY_SERIES_FILE = PROCESSED_DIR / "uk_sst_daily_continuous_series__degc.nc"
REP_SERIES_FILE = PROCESSED_DIR / "rep_daily__degc.nc"
NRT_SERIES_FILE = PROCESSED_DIR / "nrt_raw_daily__degc.nc"
SUMMARY_FILE = RESULTS_DIR / "current-sea-temperature.json"
MASK_CACHE_FILE = ASSETS_DIR / "coastal_masks.npz"

REP_DATASET_ID = "ESACCI-GLO-SST-L4-REP-OBS-SST"
NRT_DATASET_ID = "METOFFICE-GLO-SST-L4-NRT-OBS-SST-V2"
SERIES_START = pd.Timestamp("1982-01-01")

DOWNLOAD_VARIABLE = "analysed_sst"
VARIABLE_CANDIDATES = ("analysed_sst", "sea_surface_temperature")

# 62.0N keeps the grid at 48.025..61.975N, the extent of the cached coastal mask.
MINIMUM_LONGITUDE = -12.0
MAXIMUM_LONGITUDE = 4.0
MINIMUM_LATITUDE = 48.0
MAXIMUM_LATITUDE = 62.0
COASTAL_DISTANCE_CELLS = 1
EXCLUDED_BOUNDARY_REGIONS = {"France", "Belgium"}
# No coast of Britain or Ireland lies east of 2.5E (East Anglia and Kent reach ~1.8E), but the
# boundary files include the Netherlands, so the cached mask held 58 cells of the Dutch coast
# (Zeeland, 51.2-51.9N). Every cell east of this longitude is dropped from the average.
MAX_COASTAL_LONGITUDE = 2.5

NRT_OFFSET_WINDOW_DAYS = 60
NRT_OFFSET_MIN_DAYS = 30
NRT_KEEP_DAYS = 400

REQUIRED_DIAGNOSTIC_KEYS = (
    "rep_dataset_id",
    "nrt_dataset_id",
    "last_rep_day_used",
    "last_nrt_day_used",
    "nrt_offset_degC",
)
OPTIONAL_DIAGNOSTIC_KEYS = (
    "nrt_offset_window_start",
    "nrt_offset_window_end",
    "nrt_offset_days",
    "rep_dataset_end",
)

# Set by main() for run_update_and_publish.py. A REP failure must be reported,
# but it should not block the NRT update.
LAST_REP_NEW_COUNT = 0
LAST_NRT_NEW_COUNT = 0
LAST_REP_ERROR: str | None = None
LAST_REP_DATASET_END: str | None = None


def _prepare_directories() -> None:
    for directory in (RAW_DIR, PROCESSED_DIR, ASSETS_DIR, RESULTS_DIR):
        directory.mkdir(parents=True, exist_ok=True)


def _env_float(name: str, fallback: float) -> float:
    value = os.getenv(name)
    return float(value) if value is not None else fallback


def _bounds() -> dict[str, float]:
    return {
        "minimum_longitude": _env_float("SST_MIN_LON", MINIMUM_LONGITUDE),
        "maximum_longitude": _env_float("SST_MAX_LON", MAXIMUM_LONGITUDE),
        "minimum_latitude": _env_float("SST_MIN_LAT", MINIMUM_LATITUDE),
        "maximum_latitude": _env_float("SST_MAX_LAT", MAXIMUM_LATITUDE),
    }


def _login() -> None:
    if not copernicusmarine.login(check_credentials_valid=True):
        copernicusmarine.login(
            username=os.getenv("USRNAME"),
            password=os.getenv("PASSWD"),
        )


# --- Coastal mask -----------------------------------------------------------

def _find_dim_name(data_array: xr.DataArray, key: str) -> str:
    for dim in data_array.dims:
        if key in dim.lower():
            return dim
    raise ValueError(f"Could not find '{key}' dimension in {data_array.dims}")


def _resolve_sst_variable(dataset: xr.Dataset) -> xr.DataArray:
    for name in VARIABLE_CANDIDATES:
        if name in dataset.data_vars:
            return dataset[name]
    available = ", ".join(dataset.data_vars)
    raise KeyError(f"No supported SST variable found. Available variables: {available}")


def _to_celsius(data_array: xr.DataArray) -> xr.DataArray:
    units = str(data_array.attrs.get("units", "")).strip().lower()
    if units in {"k", "kelvin"}:
        converted = data_array - np.float32(273.15)
        converted.attrs["units"] = "degC"
        return converted
    return data_array


def _resolve_boundaries_dir() -> Path:
    override = os.getenv("SST_BOUNDARIES_DIR")
    project_root = SERVER_DIR.parents[3]
    candidates = [Path(override).expanduser()] if override else []
    candidates.append(project_root / "_mapdata" / "boundaries")
    for candidate in candidates:
        if candidate.exists() and any(candidate.rglob("*.shp")):
            return candidate.resolve()
    searched = ", ".join(str(path) for path in candidates)
    raise FileNotFoundError(f"No boundary shapefiles found. Searched: {searched}")


def _load_boundary_polygons(boundaries_dir: Path) -> list[np.ndarray]:
    import shapefile

    polygons: list[np.ndarray] = []
    for shape_path in sorted(boundaries_dir.rglob("*.shp")):
        if any(part in EXCLUDED_BOUNDARY_REGIONS for part in shape_path.parts):
            continue
        reader = shapefile.Reader(str(shape_path))
        for shape in reader.shapes():
            points = np.asarray(shape.points, dtype=np.float64)
            if points.size == 0:
                continue
            parts = list(shape.parts) + [len(points)]
            for index in range(len(parts) - 1):
                polygon = points[parts[index]:parts[index + 1]]
                if polygon.shape[0] >= 3:
                    polygons.append(polygon)
    if not polygons:
        raise ValueError(f"No boundary polygons loaded from {boundaries_dir}")
    return polygons


def _grid_signature(data_array: xr.DataArray, distance_cells: int) -> str:
    lat_dim = _find_dim_name(data_array, "lat")
    lon_dim = _find_dim_name(data_array, "lon")
    digest = hashlib.sha1()
    digest.update(np.asarray(data_array[lat_dim].values, dtype=np.float64).tobytes())
    digest.update(np.asarray(data_array[lon_dim].values, dtype=np.float64).tobytes())
    digest.update(str(int(distance_cells)).encode("ascii"))
    return digest.hexdigest()[:16]


def _load_cached_mask(signature: str) -> np.ndarray | None:
    if not MASK_CACHE_FILE.exists():
        return None
    try:
        with np.load(MASK_CACHE_FILE, allow_pickle=False) as cache:
            key = f"mask_{signature}"
            return cache[key].astype(bool) if key in cache else None
    except (OSError, ValueError):
        return None


def _save_cached_mask(signature: str, mask: np.ndarray) -> None:
    payload: dict[str, np.ndarray] = {}
    if MASK_CACHE_FILE.exists():
        with np.load(MASK_CACHE_FILE, allow_pickle=False) as cache:
            payload.update({key: cache[key] for key in cache.files})
    payload[f"mask_{signature}"] = mask.astype(np.uint8)
    np.savez_compressed(MASK_CACHE_FILE, **payload)


def _build_coastal_mask(
    data_array: xr.DataArray,
    polygons: list[np.ndarray],
    distance_cells: int,
) -> np.ndarray:
    lat_dim = _find_dim_name(data_array, "lat")
    lon_dim = _find_dim_name(data_array, "lon")
    lats = np.asarray(data_array[lat_dim].values, dtype=np.float64)
    lons = np.asarray(data_array[lon_dim].values, dtype=np.float64)
    mesh_lons, mesh_lats = np.meshgrid(lons, lats)
    points = np.column_stack([mesh_lons.ravel(), mesh_lats.ravel()])

    land_flat = np.zeros(points.shape[0], dtype=bool)
    for polygon in polygons:
        land_flat |= MplPath(polygon).contains_points(points)
    land_mask = land_flat.reshape(mesh_lats.shape)
    ocean_mask = ~land_mask
    return ocean_mask & (distance_transform_edt(ocean_mask) <= float(distance_cells))


def _coastal_mask(data_array: xr.DataArray, distance_cells: int) -> xr.DataArray:
    lat_dim = _find_dim_name(data_array, "lat")
    lon_dim = _find_dim_name(data_array, "lon")
    signature = _grid_signature(data_array, distance_cells)
    mask = _load_cached_mask(signature)
    if mask is None:
        polygons = _load_boundary_polygons(_resolve_boundaries_dir())
        mask = _build_coastal_mask(data_array, polygons, distance_cells)
        _save_cached_mask(signature, mask)
        info(f"Cached coastal mask {signature} ({int(mask.sum())} cells)")

    expected_shape = (data_array.sizes[lat_dim], data_array.sizes[lon_dim])
    if mask.shape != expected_shape:
        raise ValueError(f"Cached mask shape {mask.shape} does not match grid {expected_shape}")
    lons = np.asarray(data_array[lon_dim].values, dtype=np.float64)
    mask = mask & (lons <= MAX_COASTAL_LONGITUDE)[None, :]
    return xr.DataArray(
        mask,
        dims=(lat_dim, lon_dim),
        coords={lat_dim: data_array[lat_dim], lon_dim: data_array[lon_dim]},
    )


def _area_mean_daily(data_array: xr.DataArray, mask: xr.DataArray) -> pd.Series:
    time_dim = _find_dim_name(data_array, "time")
    lat_dim = _find_dim_name(data_array, "lat")
    mask_values = np.asarray(mask.values, dtype=bool)
    latitudes = np.asarray(data_array[lat_dim].values, dtype=np.float32)
    weights = np.cos(np.deg2rad(latitudes)).astype(np.float32)[:, None] * mask_values
    values = np.full(data_array.sizes[time_dim], np.nan, dtype=np.float64)

    for time_index in range(data_array.sizes[time_dim]):
        daily_grid = np.asarray(data_array.isel({time_dim: time_index}).values, dtype=np.float32)
        valid = np.isfinite(daily_grid) & mask_values
        if np.any(valid):
            values[time_index] = float(
                np.sum(daily_grid[valid] * weights[valid], dtype=np.float64)
                / np.sum(weights[valid], dtype=np.float64)
            )

    series = pd.Series(values, index=pd.to_datetime(data_array[time_dim].values).normalize())
    return series.groupby(level=0).mean().dropna()


# --- Downloads --------------------------------------------------------------

def dataset_time_end(dataset_id: str) -> pd.Timestamp:
    """Last day of DOWNLOAD_VARIABLE in the catalogue, across every version and service."""
    description = copernicusmarine.describe(dataset_id=dataset_id, disable_progress_bar=True)
    latest_ms: float | None = None
    for product in description.products:
        for dataset in product.datasets:
            if dataset.dataset_id != dataset_id:
                continue
            for version in dataset.versions:
                for part in version.parts:
                    for service in part.services:
                        for variable in service.variables:
                            if variable.short_name != DOWNLOAD_VARIABLE:
                                continue
                            for coordinate in variable.coordinates:
                                value = coordinate.maximum_value
                                if coordinate.coordinate_id == "time" and isinstance(value, (int, float)):
                                    latest_ms = value if latest_ms is None else max(latest_ms, value)
    if latest_ms is None:
        raise RuntimeError(f"Copernicus catalogue gives no time coverage for {dataset_id}")
    return pd.Timestamp(latest_ms, unit="ms").normalize()


def fetch_coastal_means(
    label: str,
    dataset_id: str,
    first_day: pd.Timestamp,
    last_day: pd.Timestamp,
) -> pd.Series:
    """Daily coastal-mean SST (degC) for first_day..last_day inclusive."""
    first_day, last_day = first_day.normalize(), last_day.normalize()
    if first_day > last_day:
        return pd.Series(dtype=np.float64)

    bounds = _bounds()
    output_file = RAW_DIR / f"{label.lower()}_increment.nc"
    output_file.unlink(missing_ok=True)
    try:
        try:
            copernicusmarine.subset(
                dataset_id=dataset_id,
                variables=[DOWNLOAD_VARIABLE],
                minimum_longitude=bounds["minimum_longitude"],
                maximum_longitude=bounds["maximum_longitude"],
                minimum_latitude=bounds["minimum_latitude"],
                maximum_latitude=bounds["maximum_latitude"],
                start_datetime=first_day.strftime("%Y-%m-%dT00:00:00"),
                end_datetime=last_day.strftime("%Y-%m-%dT23:59:59"),
                output_filename=output_file.name,
                output_directory=str(RAW_DIR),
                disable_progress_bar=True,
            )
        except Exception as exc:
            raise RuntimeError(
                f"Copernicus subset failed for {label} ({dataset_id}) from {first_day.date()} to {last_day.date()}"
            ) from exc

        if not output_file.exists():
            raise RuntimeError(f"Copernicus subset for {label} produced no file")
        try:
            with xr.open_dataset(output_file, decode_times=True) as dataset:
                data_array = _to_celsius(_resolve_sst_variable(dataset))
                mask = _coastal_mask(data_array, COASTAL_DISTANCE_CELLS)
                daily = _area_mean_daily(data_array, mask)
        except Exception as exc:
            raise RuntimeError(f"Could not process the downloaded {label} file {output_file.name}") from exc
    finally:
        output_file.unlink(missing_ok=True)

    daily = daily[(daily.index >= first_day) & (daily.index <= last_day)]
    if not daily.empty and daily.index.min() > first_day:
        raise RuntimeError(
            f"Copernicus subset for {label} started at {daily.index.min().date()}, not {first_day.date()}"
        )
    return daily


# --- Series files -----------------------------------------------------------

def load_series(path: Path) -> pd.Series:
    with xr.open_dataarray(path) as data_array:
        series = data_array.load().to_series().astype(np.float64)
    series.index = pd.to_datetime(series.index).normalize()
    return series.sort_index()


def save_series(path: Path, series: pd.Series, name: str) -> None:
    data_array = xr.DataArray(
        series.to_numpy(dtype=np.float32),
        dims=("time",),
        coords={"time": series.index},
        name=name,
        attrs={"units": "degC"},
    )
    temporary_file = path.with_name(f"{path.stem}.tmp.nc")
    temporary_file.unlink(missing_ok=True)
    data_array.to_netcdf(
        temporary_file,
        encoding={name: {"dtype": "float32", "zlib": True, "complevel": 4, "shuffle": True}},
    )
    temporary_file.replace(path)


def _append(existing: pd.Series, new: pd.Series) -> pd.Series:
    if new.empty:
        return existing
    return pd.concat([existing.drop(new.index, errors="ignore"), new]).sort_index()


# --- Stitching --------------------------------------------------------------

class Offset(NamedTuple):
    value: float
    window_start: pd.Timestamp | None
    window_end: pd.Timestamp | None
    days: int


def nrt_offset(rep: pd.Series, nrt: pd.Series, previous: float | None) -> Offset:
    """Mean REP-NRT difference over the latest days both cover."""
    both = pd.concat({"rep": rep, "nrt": nrt}, axis=1, join="inner").dropna()
    window = both.iloc[-NRT_OFFSET_WINDOW_DAYS:]
    if len(window) < NRT_OFFSET_MIN_DAYS:
        if previous is None:
            raise RuntimeError(
                f"Only {len(window)} days of REP/NRT overlap and no previous offset to fall back on"
            )
        warn(
            f"Only {len(window)} days of REP/NRT overlap (minimum {NRT_OFFSET_MIN_DAYS}); "
            f"keeping the previous NRT offset {previous:+.3f} degC"
        )
        return Offset(previous, None, None, len(window))
    difference = window["rep"] - window["nrt"]
    return Offset(float(difference.mean()), window.index.min(), window.index.max(), len(window))


def combine(rep: pd.Series, nrt: pd.Series, offset: float) -> pd.Series:
    """REP to its last day, then offset-corrected NRT; short gaps interpolated with a warning."""
    rep_end = rep.index.max()
    combined = pd.concat([rep, nrt[nrt.index > rep_end] + offset]).sort_index()
    full = combined.reindex(pd.date_range(combined.index.min(), combined.index.max(), freq="D"))
    missing = full.index[full.isna()]
    if len(missing):
        listed = ", ".join(day.strftime("%Y-%m-%d") for day in missing[:5])
        warn(f"{len(missing)} missing day(s) in the SST series, interpolated: {listed}{'...' if len(missing) > 5 else ''}")
        full = full.interpolate(method="time", limit_area="inside")
    return full


def build_diagnostics(rep: pd.Series, nrt: pd.Series, offset: Offset, rep_dataset_end: pd.Timestamp | None) -> dict[str, object]:
    diagnostics: dict[str, object] = {
        "rep_dataset_id": REP_DATASET_ID,
        "nrt_dataset_id": NRT_DATASET_ID,
        "last_rep_day_used": rep.index.max().strftime("%Y-%m-%d"),
        "last_nrt_day_used": nrt.index.max().strftime("%Y-%m-%d"),
        "nrt_offset_degC": round(offset.value, 4),
        "nrt_offset_days": offset.days,
    }
    if offset.window_start is not None and offset.window_end is not None:
        diagnostics["nrt_offset_window_start"] = offset.window_start.strftime("%Y-%m-%d")
        diagnostics["nrt_offset_window_end"] = offset.window_end.strftime("%Y-%m-%d")
    if rep_dataset_end is not None:
        diagnostics["rep_dataset_end"] = rep_dataset_end.strftime("%Y-%m-%d")
    return diagnostics


def load_diagnostics() -> dict[str, object]:
    try:
        payload = json.loads(SUMMARY_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"Could not read diagnostics from {SUMMARY_FILE}") from exc
    diagnostics = payload.get("stitchDiagnostics")
    if not isinstance(diagnostics, dict):
        raise ValueError(f"Summary file {SUMMARY_FILE} does not contain stitchDiagnostics")
    return diagnostics


def save_diagnostics(diagnostics: dict[str, object]) -> None:
    missing = [key for key in REQUIRED_DIAGNOSTIC_KEYS if diagnostics.get(key) is None]
    if missing:
        raise ValueError(f"Diagnostics are missing required fields: {', '.join(missing)}")
    kept = {key: diagnostics[key] for key in (*REQUIRED_DIAGNOSTIC_KEYS, *OPTIONAL_DIAGNOSTIC_KEYS) if key in diagnostics}

    payload: dict[str, object] = {}
    if SUMMARY_FILE.exists():
        try:
            payload = json.loads(SUMMARY_FILE.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ValueError(f"Could not read summary JSON from {SUMMARY_FILE}") from exc
    payload["stitchDiagnostics"] = kept
    temporary_file = SUMMARY_FILE.with_suffix(f"{SUMMARY_FILE.suffix}.tmp")
    temporary_file.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    temporary_file.replace(SUMMARY_FILE)


def _check_built_from_current_sources(diagnostics: dict[str, object]) -> None:
    built = (diagnostics.get("rep_dataset_id"), diagnostics.get("nrt_dataset_id"))
    if built != (REP_DATASET_ID, NRT_DATASET_ID) or not REP_SERIES_FILE.exists() or not NRT_SERIES_FILE.exists():
        raise RuntimeError(
            f"The processed series was not built from {REP_DATASET_ID} + {NRT_DATASET_ID} "
            f"(diagnostics say {built[0]} + {built[1]}). Run rebuild_series.py first."
        )


# --- Nightly update ---------------------------------------------------------

def _fetch_rep_update(last_rep_day: pd.Timestamp) -> tuple[pd.Series, pd.Timestamp | None, str | None]:
    """New REP days, the catalogue end, and an error message instead of raising."""
    try:
        dataset_end = dataset_time_end(REP_DATASET_ID)
        if dataset_end <= last_rep_day:
            info(f"No new reprocessed (REP) data: the dataset still ends {dataset_end.date()}")
            return pd.Series(dtype=np.float64), dataset_end, None
        first_day = last_rep_day + pd.Timedelta(days=1)
        info(f"Reprocessed (REP) data extends to {dataset_end.date()}; fetching from {first_day.date()}")
        return fetch_coastal_means("REP", REP_DATASET_ID, first_day, dataset_end), dataset_end, None
    except Exception as exc:
        cause = f"{exc} ({exc.__cause__})" if exc.__cause__ else str(exc)
        warn(f"Reprocessed (REP) update failed: {cause}")
        return pd.Series(dtype=np.float64), None, cause


def main() -> bool:
    global LAST_REP_NEW_COUNT, LAST_NRT_NEW_COUNT, LAST_REP_ERROR, LAST_REP_DATASET_END
    LAST_REP_NEW_COUNT = LAST_NRT_NEW_COUNT = 0
    LAST_REP_ERROR = LAST_REP_DATASET_END = None

    load_dotenv()
    _prepare_directories()
    diagnostics = load_diagnostics()
    _check_built_from_current_sources(diagnostics)

    rep = load_series(REP_SERIES_FILE)
    nrt = load_series(NRT_SERIES_FILE)
    _login()

    rep_new, rep_dataset_end, LAST_REP_ERROR = _fetch_rep_update(rep.index.max())
    if rep_dataset_end is not None:
        LAST_REP_DATASET_END = rep_dataset_end.strftime("%Y-%m-%d")

    # NRT failures are fatal: without NRT there is nothing new to publish.
    nrt_dataset_end = dataset_time_end(NRT_DATASET_ID)
    nrt_new = fetch_coastal_means(
        "NRT", NRT_DATASET_ID, nrt.index.max() + pd.Timedelta(days=1), nrt_dataset_end
    )

    LAST_REP_NEW_COUNT = int(rep_new.size)
    LAST_NRT_NEW_COUNT = int(nrt_new.size)
    if rep_new.empty and nrt_new.empty:
        if LAST_REP_DATASET_END is not None:
            diagnostics["rep_dataset_end"] = LAST_REP_DATASET_END
        save_diagnostics(diagnostics)
        pass_("No new REP or NRT daily data is available.")
        return False

    rep = _append(rep, rep_new)
    nrt = _append(nrt, nrt_new)
    nrt = nrt[nrt.index > nrt.index.max() - pd.Timedelta(days=NRT_KEEP_DAYS)]

    previous_offset = diagnostics.get("nrt_offset_degC")
    offset = nrt_offset(rep, nrt, float(previous_offset) if previous_offset is not None else None)
    combined = combine(rep, nrt, offset.value)

    save_series(REP_SERIES_FILE, rep, "rep_coastal_mean_degC")
    save_series(NRT_SERIES_FILE, nrt, "nrt_raw_coastal_mean_degC")
    save_series(DAILY_SERIES_FILE, combined, "uk_sst_daily_mean_continuous_degC")
    save_diagnostics(build_diagnostics(rep, nrt, offset, rep_dataset_end))

    pass_("Incremental daily SST update complete")
    info(f"REP days added: {LAST_REP_NEW_COUNT} (REP now ends {rep.index.max().date()})")
    info(f"NRT days added: {LAST_NRT_NEW_COUNT} (NRT now ends {nrt.index.max().date()})")
    window = f"{offset.window_start.date()}..{offset.window_end.date()}" if offset.window_start is not None else "previous"
    info(f"NRT offset {offset.value:+.3f} degC over {offset.days} days ({window})")
    return True


if __name__ == "__main__":
    main()
