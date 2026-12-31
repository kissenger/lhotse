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
SUMMARY_FILE = RESULTS_DIR / "current-sea-temperature.json"
MASK_CACHE_FILE = ASSETS_DIR / "coastal_masks.npz"
LEGACY_MASK_CACHE_FILE = PROCESSED_DIR / "coastal_masks.npz"
LOCAL_SEED_DIR = SERVER_DIR.parent / "_processed"
LAST_MY_NEW_COUNT = 0
LAST_NRT_NEW_COUNT = 0
# Set by main() for the wrapper: an MY failure must not be silent, but it
# should not block the NRT update either.
LAST_MY_ERROR: str | None = None
LAST_MY_DATASET_END: str | None = None

MY_DATASET_ID = "cmems-IFREMER-ATL-SST-L4-REP-OBS_FULL_TIME_SERIE"
NRT_DATASET_ID = "IFREMER-ATL-SST-L4-NRT-OBS_FULL_TIME_SERIE"

DOWNLOAD_VARIABLE = "analysed_sst"
VARIABLE_CANDIDATES = ("analysed_sst", "sea_surface_temperature")

MINIMUM_LONGITUDE = -12.0
MAXIMUM_LONGITUDE = 4.0
MINIMUM_LATITUDE = 48.0
MAXIMUM_LATITUDE = 62.5
MY_COASTAL_DISTANCE_CELLS = 1
NRT_COASTAL_DISTANCE_CELLS = 2
EXCLUDED_BOUNDARY_REGIONS = {"France", "Belgium"}
REQUIRED_DIAGNOSTIC_KEYS = (
    "last_my_day_used",
    "last_nrt_day_used",
    "nrt_to_my_correction_slope",
    "nrt_to_my_correction_intercept_degC",
)
OPTIONAL_DIAGNOSTIC_KEYS = (
    "nrt_to_my_correction_fitted_through",
    "nrt_to_my_correction_fit_days",
    "my_dataset_end",
)

# Refit the NRT->MY correction only on a long overlap (at least half a year,
# so the fit sees a good part of the seasonal cycle), and reject implausible
# coefficients rather than corrupt the series with them.
MIN_REFIT_OVERLAP_DAYS = 180
REFIT_SLOPE_RANGE = (0.9, 1.1)
REFIT_MAX_ABS_INTERCEPT_DEGC = 1.5


def _prepare_directories() -> None:
    for directory in (RAW_DIR, PROCESSED_DIR, ASSETS_DIR, RESULTS_DIR):
        directory.mkdir(parents=True, exist_ok=True)


def _mask_cache_candidates() -> tuple[Path, ...]:
    if MASK_CACHE_FILE.exists():
        return (MASK_CACHE_FILE, LEGACY_MASK_CACHE_FILE)
    return (LEGACY_MASK_CACHE_FILE, MASK_CACHE_FILE)


def _bootstrap_processed_outputs() -> None:
    if DAILY_SERIES_FILE.exists() and SUMMARY_FILE.exists():
        _compress_daily_if_needed()
        diagnostics = _minimal_diagnostics(_load_diagnostics())
        _save_diagnostics_atomic(diagnostics)
        return

    seed_daily = LOCAL_SEED_DIR / DAILY_SERIES_FILE.name
    if seed_daily.exists() and SUMMARY_FILE.exists():
        with xr.open_dataarray(seed_daily) as seed_file:
            _save_daily_atomic(seed_file.load())
        diagnostics = _load_diagnostics()
        _save_diagnostics_atomic(_minimal_diagnostics(diagnostics))
        pass_(f"Seeded server processed data from {LOCAL_SEED_DIR}")
        return

    raise FileNotFoundError(
        "Server processing requires an initial compact daily series and combined summary JSON. "
        f"Place {DAILY_SERIES_FILE.name} in {PROCESSED_DIR} and {SUMMARY_FILE.name} in {RESULTS_DIR}."
    )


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
    key = f"mask_{signature}"
    for cache_file in _mask_cache_candidates():
        if not cache_file.exists():
            continue
        try:
            with np.load(cache_file, allow_pickle=False) as cache:
                if key in cache:
                    return cache[key].astype(bool)
        except (OSError, ValueError):
            continue
    return None


def _save_cached_mask(signature: str, mask: np.ndarray) -> None:
    payload: dict[str, np.ndarray] = {}
    for cache_file in _mask_cache_candidates():
        if not cache_file.exists():
            continue
        try:
            with np.load(cache_file, allow_pickle=False) as cache:
                payload.update({key: cache[key] for key in cache.files})
        except (OSError, ValueError):
            continue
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
    return xr.DataArray(
        mask,
        dims=(lat_dim, lon_dim),
        coords={lat_dim: data_array[lat_dim], lon_dim: data_array[lon_dim]},
    )


def _area_mean_daily(data_array: xr.DataArray, mask: xr.DataArray) -> xr.DataArray:
    time_dim = _find_dim_name(data_array, "time")
    lat_dim = _find_dim_name(data_array, "lat")
    mask_values = np.asarray(mask.values, dtype=bool)
    latitudes = np.asarray(data_array[lat_dim].values, dtype=np.float32)
    weights = np.cos(np.deg2rad(latitudes)).astype(np.float32)[:, None] * mask_values
    values = np.full(data_array.sizes[time_dim], np.nan, dtype=np.float32)

    for time_index in range(data_array.sizes[time_dim]):
        daily_grid = np.asarray(data_array.isel({time_dim: time_index}).values, dtype=np.float32)
        valid = np.isfinite(daily_grid) & mask_values
        if np.any(valid):
            values[time_index] = float(
                np.sum(daily_grid[valid] * weights[valid], dtype=np.float64)
                / np.sum(weights[valid], dtype=np.float64)
            )

    series = xr.DataArray(
        values,
        dims=(time_dim,),
        coords={time_dim: data_array[time_dim]},
        name="coastal_mean_degC",
    )
    daily = series.resample({time_dim: "D"}).mean(skipna=True)
    if time_dim != "time":
        daily = daily.rename({time_dim: "time"})
    return daily.load()


def _get_series_end_date(default_fallback: pd.Timestamp) -> pd.Timestamp:
    if not DAILY_SERIES_FILE.exists():
        return default_fallback
    try:
        with xr.open_dataarray(DAILY_SERIES_FILE) as series:
            times = pd.to_datetime(series["time"].values)
            if times.size > 0:
                return pd.Timestamp(times.max()).normalize()
    except Exception:
        pass
    return default_fallback


def _dataset_time_end(dataset_id: str) -> pd.Timestamp:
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


def _download_source(
    label: str,
    dataset_id: str,
    start_day: pd.Timestamp,
    end_day: pd.Timestamp,
    bounds: dict[str, float],
) -> Path | None:
    output_file = RAW_DIR / f"{label.lower()}_increment.nc"
    output_file.unlink(missing_ok=True)
    request_start = start_day.normalize() + pd.Timedelta(days=1)
    request_end = end_day.normalize()

    if request_start > request_end:
        return None

    try:
        copernicusmarine.subset(
            dataset_id=dataset_id,
            variables=[DOWNLOAD_VARIABLE],
            minimum_longitude=bounds["minimum_longitude"],
            maximum_longitude=bounds["maximum_longitude"],
            minimum_latitude=bounds["minimum_latitude"],
            maximum_latitude=bounds["maximum_latitude"],
            start_datetime=request_start.strftime("%Y-%m-%dT00:00:00"),
            end_datetime=request_end.strftime("%Y-%m-%dT23:59:59"),
            output_filename=output_file.name,
            output_directory=str(RAW_DIR),
        )
    except Exception as exc:
        raise RuntimeError(
            f"Copernicus subset failed for {label} ({dataset_id}) "
            f"from {request_start.date()} to {request_end.date()}"
        ) from exc

    if not output_file.exists():
        return None

    try:
        with xr.open_dataset(output_file, decode_times=True) as dataset:
            time_dim = _find_dim_name(_resolve_sst_variable(dataset), "time")
            times = pd.to_datetime(dataset[time_dim].values)
            if times.size == 0:
                output_file.unlink(missing_ok=True)
                return None
            actual_start = pd.Timestamp(times.min()).normalize()
    except Exception as exc:
        output_file.unlink(missing_ok=True)
        raise RuntimeError(f"Could not read the downloaded {label} file {output_file.name}") from exc

    if actual_start > request_start:
        raise RuntimeError(
            f"Copernicus subset for {label} start date mismatch. "
            f"Requested start {request_start.date()}, but file started at {actual_start.date()}."
        )

    return output_file


def _fetch_new_daily_values(
    label: str,
    dataset_id: str,
    last_known_day: pd.Timestamp,
    distance_cells: int,
    end_day: pd.Timestamp,
    bounds: dict[str, float],
) -> xr.DataArray:
    raw_file = RAW_DIR / f"{label.lower()}_increment.nc"
    try:
        raw_file_path = _download_source(label, dataset_id, last_known_day, end_day, bounds)
        if raw_file_path is None or not raw_file_path.exists():
            return xr.DataArray([], dims=("time",), coords={"time": []})

        with xr.open_dataset(raw_file_path, decode_times=True) as dataset:
            data_array = _to_celsius(_resolve_sst_variable(dataset))
            mask = _coastal_mask(data_array, distance_cells)
            daily = _area_mean_daily(data_array, mask)

        last_known_dt = pd.Timestamp(last_known_day).normalize()
        new_daily = daily.where(
            daily["time"].dt.floor("D") > np.datetime64(last_known_dt), drop=True
        )

        return new_daily
    finally:
        raw_file.unlink(missing_ok=True)


def _load_diagnostics() -> dict[str, object]:
    try:
        payload = json.loads(SUMMARY_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"Could not read diagnostics from {SUMMARY_FILE}") from exc

    stitch_diagnostics = payload.get("stitchDiagnostics")
    if not isinstance(stitch_diagnostics, dict):
        raise ValueError(f"Summary file {SUMMARY_FILE} does not contain stitchDiagnostics")
    return stitch_diagnostics


def _minimal_diagnostics(diagnostics: dict[str, object]) -> dict[str, object]:
    missing = [key for key in REQUIRED_DIAGNOSTIC_KEYS if diagnostics.get(key) is None]
    if missing:
        raise ValueError(f"Diagnostics are missing required fields: {', '.join(missing)}")
    kept = {key: diagnostics[key] for key in REQUIRED_DIAGNOSTIC_KEYS}
    kept.update({key: diagnostics[key] for key in OPTIONAL_DIAGNOSTIC_KEYS if diagnostics.get(key) is not None})
    return kept


def _diagnostic_day(diagnostics: dict[str, object], key: str) -> pd.Timestamp:
    value = diagnostics.get(key)
    parsed = pd.to_datetime(value, errors="coerce")
    if pd.isna(parsed):
        raise ValueError(f"Diagnostics field '{key}' is missing or invalid")
    return pd.Timestamp(parsed).normalize()


class MergeResult(NamedTuple):
    series: xr.DataArray
    last_my_day: pd.Timestamp
    last_nrt_day: pd.Timestamp | None
    my_added: int
    nrt_added: int
    slope: float
    intercept: float
    refit_days: int | None = None


def _refit_correction(
    stored_nrt: pd.Series,
    my_values: pd.Series,
    slope: float,
    intercept: float,
) -> tuple[float, float, int | None]:
    """Refit the NRT->MY correction on days that now have both.

    stored_nrt holds NRT values already corrected with (slope, intercept), so
    the raw NRT values are recovered by inverting that correction. Returns the
    coefficients to use from now on, and the overlap length if they changed.
    """
    paired = pd.concat({"stored": stored_nrt, "my": my_values}, axis=1, join="inner").dropna()
    days = len(paired)
    if days == 0:
        return slope, intercept, None

    residual_old = paired["my"] - paired["stored"]
    info(
        f"NRT vs reprocessed over {days} overlapping days with the current correction: "
        f"mean {residual_old.mean():+.3f} degC, RMS {np.sqrt((residual_old ** 2).mean()):.3f} degC"
    )
    if days < MIN_REFIT_OVERLAP_DAYS:
        info(f"Keeping the NRT correction: {days} days is under the {MIN_REFIT_OVERLAP_DAYS}-day minimum for a refit")
        return slope, intercept, None

    raw = (paired["stored"] - intercept) / slope
    new_slope, new_intercept = (float(c) for c in np.polyfit(raw, paired["my"], 1))
    if not (
        REFIT_SLOPE_RANGE[0] <= new_slope <= REFIT_SLOPE_RANGE[1]
        and abs(new_intercept) <= REFIT_MAX_ABS_INTERCEPT_DEGC
    ):
        warn(
            f"Rejected NRT correction refit (slope {new_slope:.4f}, intercept {new_intercept:+.4f} degC) "
            f"as implausible; keeping slope {slope:.4f}, intercept {intercept:+.4f} degC"
        )
        return slope, intercept, None

    residual_new = paired["my"] - (raw * new_slope + new_intercept)
    pass_(
        f"Refitted NRT correction on {days} days: slope {slope:.4f} -> {new_slope:.4f}, "
        f"intercept {intercept:+.4f} -> {new_intercept:+.4f} degC, "
        f"RMS {np.sqrt((residual_old ** 2).mean()):.3f} -> {np.sqrt((residual_new ** 2).mean()):.3f} degC"
    )
    return new_slope, new_intercept, days


def _merge_updates(
    existing: xr.DataArray,
    my_new: xr.DataArray,
    nrt_new: xr.DataArray,
    last_my_day: pd.Timestamp,
    slope: float,
    intercept: float,
) -> MergeResult:
    values = existing.to_series().astype(np.float64)
    updated_last_my = last_my_day
    my_added_count = 0
    nrt_added_count = 0
    refit_days: int | None = None

    if my_new.sizes.get("time", 0):
        # Days after last_my_day hold bias-corrected NRT values; reprocessed (MY)
        # data supersedes them, so overwrite rather than skip existing dates.
        my_values = my_new.to_series().dropna()
        my_new_values = my_values[my_values.index > last_my_day]
        if not my_new_values.empty:
            new_slope, new_intercept, refit_days = _refit_correction(
                values[values.index > last_my_day], my_new_values, slope, intercept
            )
            values = pd.concat([values.drop(my_new_values.index, errors="ignore"), my_new_values])
            updated_last_my = max(updated_last_my, pd.Timestamp(my_new_values.index.max()).normalize())
            my_added_count = int(my_new_values.size)

            if refit_days is not None:
                # Re-correct the NRT days still in use with the new coefficients.
                still_nrt = values.index > updated_last_my
                values[still_nrt] = ((values[still_nrt] - intercept) / slope) * new_slope + new_intercept
                slope, intercept = new_slope, new_intercept

    last_nrt_used: pd.Timestamp | None = None
    if nrt_new.sizes.get("time", 0):
        corrected = (nrt_new.to_series().dropna() * slope) + intercept
        corrected = corrected[corrected.index > updated_last_my]
        nrt_new_values = corrected[~corrected.index.isin(values.index)]
        if not nrt_new_values.empty:
            values = pd.concat([values.drop(nrt_new_values.index, errors="ignore"), nrt_new_values])
            last_nrt_used = pd.Timestamp(nrt_new_values.index.max()).normalize()
            nrt_added_count = int(nrt_new_values.size)

    values = values.sort_index()
    full_index = pd.date_range(values.index.min(), values.index.max(), freq="D")
    reindexed = values.reindex(full_index)

    gap_series = reindexed.isna().astype(int)
    if not gap_series.empty and gap_series.sum() > 0:
        max_gap = gap_series.groupby((gap_series != gap_series.shift()).cumsum()).sum().max()
        missing_dates = reindexed[reindexed.isna()].index
        missing_str = ", ".join(d.strftime("%Y-%m-%d") for d in missing_dates[:5])
        warn(
            f"Detected a {max_gap}-day gap in SST time series. "
            f"Missing dates include: {missing_str}..."
        )

    values = reindexed.interpolate(method="time", limit_area="inside")
    updated = xr.DataArray(
        values.to_numpy(dtype=np.float32),
        dims=("time",),
        coords={"time": values.index},
        name="uk_sst_daily_mean_continuous_degC",
        attrs={"units": "degC"},
    )
    return MergeResult(
        series=updated,
        last_my_day=updated_last_my,
        last_nrt_day=last_nrt_used,
        my_added=my_added_count,
        nrt_added=nrt_added_count,
        slope=slope,
        intercept=intercept,
        refit_days=refit_days,
    )


def _save_daily_atomic(daily: xr.DataArray) -> None:
    temporary_file = DAILY_SERIES_FILE.with_name(f"{DAILY_SERIES_FILE.stem}.tmp.nc")
    temporary_file.unlink(missing_ok=True)
    daily.to_netcdf(
        temporary_file,
        encoding={
            daily.name: {
                "dtype": "float32",
                "zlib": True,
                "complevel": 4,
                "shuffle": True,
            }
        },
    )
    temporary_file.replace(DAILY_SERIES_FILE)


def _compress_daily_if_needed() -> None:
    with xr.open_dataarray(DAILY_SERIES_FILE) as daily_file:
        encoding = daily_file.encoding
        is_compressed = bool(encoding.get("zlib")) or encoding.get("compression") in {
            "gzip",
            "zlib",
        }
        if is_compressed:
            return
        daily = daily_file.load()
    _save_daily_atomic(daily)
    pass_(f"Compressed existing server NetCDF: {DAILY_SERIES_FILE}")


def _save_diagnostics_atomic(diagnostics: dict[str, object]) -> None:
    if SUMMARY_FILE.exists():
        try:
            payload = json.loads(SUMMARY_FILE.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ValueError(f"Could not read summary JSON from {SUMMARY_FILE}") from exc
    else:
        payload = {}

    payload["stitchDiagnostics"] = diagnostics
    temporary_file = SUMMARY_FILE.with_suffix(f"{SUMMARY_FILE.suffix}.tmp")
    temporary_file.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    temporary_file.replace(SUMMARY_FILE)


def _fetch_my_update(
    last_my_day: pd.Timestamp,
    end_day: pd.Timestamp,
    bounds: dict[str, float],
) -> tuple[xr.DataArray, pd.Timestamp | None, str | None]:
    """Fetch reprocessed days after last_my_day, if the catalogue has any.

    Returns (new values, dataset end, error). Errors are returned rather than
    raised so the NRT update still runs; main() reports them to the wrapper.
    """
    empty = xr.DataArray([], dims=("time",), coords={"time": []})
    try:
        dataset_end = _dataset_time_end(MY_DATASET_ID)
        if dataset_end <= last_my_day:
            info(f"No new reprocessed (MY) data: the dataset still ends {dataset_end.date()}")
            return empty, dataset_end, None
        info(f"Reprocessed (MY) data now extends to {dataset_end.date()}; fetching from {(last_my_day + pd.Timedelta(days=1)).date()}")
        my_new = _fetch_new_daily_values(
            "MY",
            MY_DATASET_ID,
            last_my_day,
            MY_COASTAL_DISTANCE_CELLS,
            min(end_day, dataset_end),
            bounds,
        )
        return my_new, dataset_end, None
    except Exception as exc:
        cause = f"{exc} ({exc.__cause__})" if exc.__cause__ else str(exc)
        warn(f"Reprocessed (MY) update failed: {cause}")
        return empty, None, cause


def main() -> bool:
    global LAST_MY_NEW_COUNT, LAST_NRT_NEW_COUNT, LAST_MY_ERROR, LAST_MY_DATASET_END
    LAST_MY_NEW_COUNT = LAST_NRT_NEW_COUNT = 0
    LAST_MY_ERROR = LAST_MY_DATASET_END = None

    load_dotenv()
    _prepare_directories()
    _bootstrap_processed_outputs()

    diagnostics = _load_diagnostics()
    last_my_day = _diagnostic_day(diagnostics, "last_my_day_used")
    end_day = pd.Timestamp.now(tz="UTC").tz_localize(None).normalize()
    bounds = _bounds()

    series_end_day = _get_series_end_date(default_fallback=last_my_day)

    _login()
    my_new, my_dataset_end, LAST_MY_ERROR = _fetch_my_update(last_my_day, end_day, bounds)
    if my_dataset_end is not None:
        LAST_MY_DATASET_END = my_dataset_end.strftime("%Y-%m-%d")
        diagnostics["my_dataset_end"] = LAST_MY_DATASET_END

    nrt_start_day = max(last_my_day, series_end_day - pd.Timedelta(days=1))
    nrt_new = _fetch_new_daily_values(
        "NRT",
        NRT_DATASET_ID,
        nrt_start_day,
        NRT_COASTAL_DISTANCE_CELLS,
        end_day,
        bounds,
    )

    my_fetched_count = int(my_new.sizes.get("time", 0))
    nrt_fetched_count = int(nrt_new.sizes.get("time", 0))
    if my_fetched_count == 0 and nrt_fetched_count == 0:
        _save_diagnostics_atomic(_minimal_diagnostics(diagnostics))
        pass_("No new MY or NRT daily data is available.")
        return False

    with xr.open_dataarray(DAILY_SERIES_FILE) as existing_file:
        existing = existing_file.load()

    slope = float(diagnostics.get("nrt_to_my_correction_slope", 1.0))
    intercept = float(diagnostics.get("nrt_to_my_correction_intercept_degC", 0.0))
    result = _merge_updates(
        existing,
        my_new,
        nrt_new,
        last_my_day,
        slope,
        intercept,
    )
    LAST_MY_NEW_COUNT = result.my_added
    LAST_NRT_NEW_COUNT = result.nrt_added
    _save_daily_atomic(result.series)

    diagnostics["last_my_day_used"] = result.last_my_day.strftime("%Y-%m-%d")
    if result.last_nrt_day is not None:
        diagnostics["last_nrt_day_used"] = result.last_nrt_day.strftime("%Y-%m-%d")
    if result.refit_days is not None:
        diagnostics["nrt_to_my_correction_slope"] = result.slope
        diagnostics["nrt_to_my_correction_intercept_degC"] = result.intercept
        diagnostics["nrt_to_my_correction_fitted_through"] = result.last_my_day.strftime("%Y-%m-%d")
        diagnostics["nrt_to_my_correction_fit_days"] = result.refit_days
    _save_diagnostics_atomic(_minimal_diagnostics(diagnostics))

    pass_("Incremental daily SST update complete")
    info(f"MY days added: {result.my_added}")
    info(f"NRT days added: {result.nrt_added}")
    info(f"Series end: {pd.Timestamp(result.series['time'].values[-1]).strftime('%Y-%m-%d')}")
    info(f"Processed series: {DAILY_SERIES_FILE}")
    return True


if __name__ == "__main__":
    main()