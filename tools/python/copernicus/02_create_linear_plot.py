"""Render the published sea-temperature outputs from the combined daily series.

Writes, in _results/:
  current-sea-temperature.json   summary for the site banner (schema unchanged)
  sst-chart-data.json            everything the site's live chart draws
  uk_sst_daily_linear_historical_vs_current.png
                                 the same chart as a square image, for social
                                 previews and browsers without JavaScript

Every word on the chart comes from fixed text or a fixed rule applied to the
data (see tiles()); nothing is generated. build_chart_data() is shared with
year_review.py.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import xarray as xr
from matplotlib import pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.patches import FancyBboxPatch, Patch

from _log import pass_

SERVER_DIR = Path(__file__).resolve().parent
PROCESSED_DIR = SERVER_DIR / "_processed"
RESULTS_DIR = SERVER_DIR / "_results"
ASSETS_DIR = SERVER_DIR / "_assets"
LOGO_PATH = ASSETS_DIR / "snround.png"

DAILY_SERIES_FILE = PROCESSED_DIR / "uk_sst_daily_continuous_series__degc.nc"
OUTPUT_PNG = RESULTS_DIR / "uk_sst_daily_linear_historical_vs_current.png"
OUTPUT_JSON = RESULTS_DIR / "current-sea-temperature.json"
CHART_DATA_JSON = RESULTS_DIR / "sst-chart-data.json"

BASELINE_YEARS = 30
# Daily baseline after the marine heatwave definition (Hobday et al., 2016, Prog. Oceanogr.
# 141:227-238): each calendar day pools the days within +/-5 of it across the baseline years,
# and the resulting curves get a 31-day moving average that wraps round the year end.
# The 2.5-97.5% range pools each day's difference from the smoothed average rather than the
# raw temperature, so the seasonal rise and fall within the window does not widen it; 95%
# of baseline days then fall inside it, as intended (raw pooling left only ~3.7% outside).
CLIMATOLOGY_WINDOW_DAYS = 11
CLIMATOLOGY_SMOOTHING_DAYS = 31
CLIMATOLOGY_METHOD = (
    "Mean: 11-day pooled window, 31-day moving average (Hobday et al., 2016). "
    "95% range: 2.5th-97.5th percentiles of pooled departures from that mean, 31-day moving average."
)
TITLE = "Britain and Ireland coastal sea temperature"
SOURCES = [
    {"name": "ESA SST CCI reprocessed analysis", "doi": "https://doi.org/10.48670/moi-00169"},
    {"name": "OSTIA near-real-time analysis", "doi": "https://doi.org/10.48670/moi-00165"},
]
# The image cannot carry links, so it gives the credit the Copernicus licence asks for; the
# site's live chart links each dataset.
REFERENCE_TEXT = (
    "Source: E.U. Copernicus Marine Service Information (ESA SST CCI reprocessed and OSTIA near-real-time analyses)"
)
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July",
               "August", "September", "October", "November", "December"]
MONTH_STARTS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365]

NAVY = "#1D3D59"
INK = "#17212b"
INK_SECONDARY = "#55636f"
GRID = "#e6ecf1"
TILE = "#f4f8fb"
CURRENT = "#c8322f"
COOL_TEXT = "#2370cd"
PREVIOUS = "#a3afba"
BAND = "#cfe3f3"


# --- Data --------------------------------------------------------------------

def _round(values: pd.Series | np.ndarray) -> list[float | None]:
    return [None if not np.isfinite(v) else round(float(v), 2) for v in np.asarray(values, dtype=np.float64)]


def ordinal(number: int) -> str:
    if 10 <= number % 100 <= 20:
        suffix = "th"
    else:
        suffix = {1: "st", 2: "nd", 3: "rd"}.get(number % 10, "th")
    return f"{number}{suffix}"


def _moving_average_circular(values: np.ndarray, window: int) -> np.ndarray:
    half = window // 2
    padded = np.concatenate([values[-half:], values, values[:half]])
    return np.convolve(padded, np.ones(window) / window, mode="valid")


def smoothed_climatology(baseline: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Mean, 2.5% and 97.5% curves from a 365 x years array (see CLIMATOLOGY_METHOD)."""
    half = CLIMATOLOGY_WINDOW_DAYS // 2
    windows = [[(day + offset) % 365 for offset in range(-half, half + 1)] for day in range(365)]
    smooth = lambda curve: _moving_average_circular(curve, CLIMATOLOGY_SMOOTHING_DAYS)

    mean = smooth(np.array([np.nanmean(baseline[rows]) for rows in windows]))
    departures = baseline - mean[:, None]
    low, high = np.empty(365), np.empty(365)
    for day, rows in enumerate(windows):
        pooled = departures[rows].ravel()
        low[day], high[day] = np.quantile(pooled[np.isfinite(pooled)], [0.025, 0.975])
    return mean, mean + smooth(low), mean + smooth(high)


def build_chart_data(daily_series: pd.Series, baseline_years: int = BASELINE_YEARS) -> dict[str, object]:
    """Day-of-year climatology, the current and previous years, and headline facts.

    Days are indexed 0..364 on a non-leap calendar; 29 February is left out.
    """
    series = daily_series.dropna().astype(np.float64)
    series.index = pd.to_datetime(series.index).normalize()
    frame = pd.DataFrame({"t": series.values}, index=series.index)
    frame["year"] = frame.index.year
    frame["md"] = frame.index.strftime("%m-%d")
    frame = frame[frame["md"] != "02-29"]

    month_days = pd.date_range("2001-01-01", "2001-12-31", freq="D").strftime("%m-%d")
    by_year = frame.pivot_table(index="md", columns="year", values="t").reindex(month_days)

    current_year = int(by_year.columns.max())
    history = [int(year) for year in by_year.columns if int(year) != current_year]
    if not history:
        raise ValueError("Need at least one complete year before the current one.")
    baseline = history[:baseline_years]
    mean_curve, low_curve, high_curve = smoothed_climatology(by_year[baseline].to_numpy())
    mean = pd.Series(mean_curve, index=month_days)
    low = pd.Series(low_curve, index=month_days)
    high = pd.Series(high_curve, index=month_days)
    current = by_year[current_year]
    previous = by_year[history[-1]]

    last_day = frame.index.max()
    last_md = last_day.strftime("%m-%d")
    temperature = float(current[last_md])
    baseline_temperature = float(mean[last_md])
    on_this_date = by_year.loc[last_md].dropna()
    rank_warmest = int((on_this_date > temperature).sum()) + 1

    prior_max = by_year[history].max(axis=1)
    prior_min = by_year[history].min(axis=1)
    deviation_by_day = current - mean
    observed = current.notna()

    month_index = np.array([int(md[:2]) for md in month_days])
    monthly = []
    for month in range(1, 13):
        in_month = month_index == month
        current_mean = current[in_month].mean()
        normal_mean = mean[in_month].mean()
        monthly.append({
            "month": month,
            "current": None if not np.isfinite(current_mean) else round(float(current_mean), 2),
            "normal": round(float(normal_mean), 2),
            "deviation": None if not np.isfinite(current_mean) else round(float(current_mean - normal_mean), 2),
        })

    return {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "observationDate": last_day.date().isoformat(),
        "currentYear": current_year,
        "previousYear": history[-1],
        "firstYear": history[0],
        "baselineStartYear": baseline[0],
        "baselineEndYear": baseline[-1],
        "temperatureC": round(temperature, 2),
        "baselineTemperatureC": round(baseline_temperature, 2),
        "deviationC": round(temperature - baseline_temperature, 2),
        "rankWarmest": rank_warmest,
        "yearsOnRecord": int(on_this_date.size),
        "recordWarmDays": int((current > prior_max).sum()),
        "recordColdDays": int((current < prior_min).sum()),
        "daysAboveNormal": int((deviation_by_day[observed] > 0).sum()),
        "daysWithData": int(observed.sum()),
        "currentYearMeanDeviationC": round(float(deviation_by_day[observed].mean()), 2),
        "climatologyMethod": CLIMATOLOGY_METHOD,
        "days": {
            "mean": _round(mean),
            "low": _round(low),
            "high": _round(high),
            "current": _round(current),
            "previous": _round(previous),
        },
        "monthly": monthly,
        "sources": SOURCES,
    }


def rank_text(data: dict[str, object]) -> str:
    """'Warmest', '3rd warmest', '5th coldest' or 'Coldest': the nearer end of the ranking."""
    rank, years = int(data["rankWarmest"]), int(data["yearsOnRecord"])
    if rank <= (years + 1) // 2:
        return "Warmest" if rank == 1 else f"{ordinal(rank)} warmest"
    from_coldest = years - rank + 1
    return "Coldest" if from_coldest == 1 else f"{ordinal(from_coldest)} coldest"


def tiles(data: dict[str, object]) -> list[tuple[str, str, str]]:
    """(value, two-line label, value colour) for the three figures above the chart."""
    day = datetime.fromisoformat(str(data["observationDate"]))
    short_date = f"{day.day} {MONTHS[day.month - 1]} {day.year}"
    long_date = f"{day.day} {MONTH_NAMES[day.month - 1]}"
    baseline = f"{data['baselineStartYear']}–{data['baselineEndYear']}"
    deviation = float(data["deviationC"])
    if abs(deviation) < 0.05:
        deviation_value, relation, colour = "0.0°C", "Same as", INK
    else:
        deviation_value = f"{deviation:+.1f}°C"
        relation, colour = ("Above", CURRENT) if deviation > 0 else ("Below", COOL_TEXT)
    return [
        (f"{float(data['temperatureC']):.1f}°C",
         f"{short_date}\nAverage for the date: {float(data['baselineTemperatureC']):.1f}°C", INK),
        (deviation_value, f"{relation} the {baseline} average\nfor {long_date}", colour),
        (rank_text(data), f"of {data['yearsOnRecord']} years on record for\n{long_date} ({data['firstYear']}–{data['currentYear']})", INK),
    ]


# --- PNG ----------------------------------------------------------------------

def _line(ax: plt.Axes, values: list[float | None], **style: object) -> None:
    y = np.array([np.nan if v is None else v for v in values], dtype=np.float64)
    ax.plot(np.arange(365), y, **style)


def render_png(data: dict[str, object], output_png: Path) -> None:
    """A square chart; the logo sits inside the plot so a crop cannot remove it."""
    plt.rcParams["font.family"] = ["Liberation Sans", "DejaVu Sans"]
    days = data["days"]
    current = days["current"]
    last_index = max(i for i, v in enumerate(current) if v is not None)
    observation = datetime.fromisoformat(str(data["observationDate"]))

    fig = plt.figure(figsize=(12, 12), dpi=150)
    fig.patch.set_facecolor("white")
    fig.text(0.05, 0.955, TITLE, fontsize=26, fontweight="bold", color=NAVY, va="center")
    fig.text(0.05, 0.922, f"Daily average of the coastal waters, {data['currentYear']} against "
             f"{data['baselineStartYear']}–{data['baselineEndYear']}. Data to {observation.day} "
             f"{MONTH_NAMES[observation.month - 1]} {observation.year}.", fontsize=13, color=INK_SECONDARY, va="center")

    tile_w, gap, left, bottom, height = 0.287, 0.0165, 0.05, 0.775, 0.115
    for index, (value, label, colour) in enumerate(tiles(data)):
        x = left + index * (tile_w + gap)
        fig.patches.append(FancyBboxPatch((x, bottom), tile_w, height, boxstyle="round,pad=0,rounding_size=0.012",
                                          transform=fig.transFigure, facecolor=TILE, edgecolor="none"))
        fig.text(x + 0.018, bottom + 0.077, value, fontsize=30, fontweight="bold", color=colour, va="center")
        fig.text(x + 0.018, bottom + 0.028, label, fontsize=11.5, color=INK_SECONDARY, va="center", linespacing=1.45)

    ax = fig.add_axes([0.085, 0.14, 0.88, 0.6])
    x = np.arange(365)
    low = np.array([np.nan if v is None else v for v in days["low"]])
    high = np.array([np.nan if v is None else v for v in days["high"]])
    ax.fill_between(x, low, high, color=BAND, linewidth=0, zorder=1)
    _line(ax, days["mean"], color=NAVY, linewidth=1.5, linestyle=(0, (5, 4)), zorder=2)
    _line(ax, days["previous"], color=PREVIOUS, linewidth=1.5, zorder=3)
    _line(ax, current, color=CURRENT, linewidth=2.6, solid_joinstyle="round", zorder=4)
    # The latest value is in the tiles; the dot marks it (and is the only mark on 1 January).
    ax.scatter([last_index], [float(current[last_index])], s=70, color=CURRENT, edgecolor="white",
               linewidth=2, zorder=5, clip_on=False)

    finite = [v for key in ("low", "high", "current", "previous") for v in days[key] if v is not None]
    y_min, y_max = np.floor(min(finite)) - 0.5, np.ceil(max(finite)) + 0.5
    ax.set_ylim(y_min, y_max)
    ax.set_xlim(0, 364)
    ticks = np.arange(np.ceil(y_min), np.floor(y_max) + 1, 2 if y_max - y_min > 8 else 1)
    ax.set_yticks(ticks, [f"{t:g}°C" for t in ticks])
    ax.set_xticks(MONTH_STARTS[:12], [])
    ax.set_xticks([(a + b) / 2 for a, b in zip(MONTH_STARTS[:-1], MONTH_STARTS[1:])], MONTHS, minor=True)
    ax.tick_params(axis="x", which="both", length=0, labelsize=12, labelcolor=INK_SECONDARY, pad=8)
    ax.tick_params(axis="y", length=0, labelsize=12, labelcolor=INK_SECONDARY)
    ax.grid(axis="y", color=GRID, linewidth=1)
    ax.grid(axis="x", which="major", color=GRID, linewidth=1)
    ax.set_axisbelow(True)
    for spine in ax.spines.values():
        spine.set_visible(True)
        spine.set_color(GRID)
        spine.set_linewidth(1)

    # Logo in the plot's top-left corner, above the winter minimum of every year.
    if LOGO_PATH.exists():
        logo_ax = ax.inset_axes([0.015, 0.69, 0.2, 0.29], zorder=6)
        logo_ax.imshow(plt.imread(str(LOGO_PATH)))
        logo_ax.axis("off")

    handles = [
        Line2D([], [], color=CURRENT, linewidth=2.6, label=str(data["currentYear"])),
        Line2D([], [], color=PREVIOUS, linewidth=1.5, label=str(data["previousYear"])),
        Line2D([], [], color=NAVY, linewidth=1.5, linestyle=(0, (5, 4)),
               label=f"{data['baselineStartYear']}–{data['baselineEndYear']} average"),
        Patch(facecolor=BAND, edgecolor="none", label="Normal range: 95% of days, 1982–2011"),
    ]
    fig.legend(handles=handles, loc="lower left", bbox_to_anchor=(0.075, 0.07), ncol=len(handles), frameon=False,
               fontsize=12, labelcolor=INK_SECONDARY, handlelength=2.2, columnspacing=1.8)
    fig.text(0.05, 0.045, "Coastal waters of Britain and Ireland, area-weighted daily mean. Average and range smoothed "
             "(11-day window, 31-day moving average; Hobday et al., 2016).", fontsize=9.5, color=INK_SECONDARY, va="center")
    fig.text(0.05, 0.025, REFERENCE_TEXT, fontsize=9.5, color=INK_SECONDARY, va="center")

    output_png.parent.mkdir(parents=True, exist_ok=True)
    temporary = output_png.with_name(f"{output_png.stem}.tmp{output_png.suffix}")
    fig.savefig(temporary, facecolor="white")
    plt.close(fig)
    temporary.replace(output_png)


# --- Outputs ------------------------------------------------------------------

def _write_json_atomic(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(f"{path.suffix}.tmp")
    temporary.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def _write_temperature_summary(data: dict[str, object]) -> None:
    if not OUTPUT_JSON.exists():
        raise FileNotFoundError(f"Missing combined summary JSON: {OUTPUT_JSON}. Run 01_update_processed.py first.")
    existing = json.loads(OUTPUT_JSON.read_text(encoding="utf-8"))
    stitch_diagnostics = existing.get("stitchDiagnostics")
    if not isinstance(stitch_diagnostics, dict):
        raise ValueError(f"Combined summary JSON does not contain stitchDiagnostics: {OUTPUT_JSON}")
    _write_json_atomic(OUTPUT_JSON, {
        "schemaVersion": 1,
        "observationDate": data["observationDate"],
        "generatedAt": data["generatedAt"],
        "temperatureC": data["temperatureC"],
        "baselineTemperatureC": data["baselineTemperatureC"],
        "deviationC": data["deviationC"],
        "baselineStartYear": data["baselineStartYear"],
        "baselineEndYear": data["baselineEndYear"],
        "stitchDiagnostics": stitch_diagnostics,
    })


def load_daily_series(path: Path = DAILY_SERIES_FILE) -> pd.Series:
    if not path.exists():
        raise FileNotFoundError(f"Missing processed daily series: {path}. Run 01_update_processed.py first.")
    with xr.open_dataarray(path) as data_array:
        series = data_array.load().to_series()
    series.index = pd.to_datetime(series.index)
    return series


def main() -> None:
    data = build_chart_data(load_daily_series())
    render_png(data, OUTPUT_PNG)
    _write_json_atomic(CHART_DATA_JSON, data)
    _write_temperature_summary(data)
    pass_(f"Daily linear plot: {OUTPUT_PNG}")
    pass_(f"Chart data: {CHART_DATA_JSON}")
    pass_(f"Current temperature summary: {OUTPUT_JSON}")


if __name__ == "__main__":
    main()
