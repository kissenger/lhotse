"""Instagram "year in review" slides and animations from the daily coastal series.

Renders 1080x1350 (4:5) slides for a carousel post:
  01-cover, 02-seasonal, 03-daily-departure, 04-stripes, 05-heatmap
and, with --frames, PNG frame sequences that animate every slide (see
year_review_animations.py; encode them with the ffmpeg command printed at the end).

    python tools/python/copernicus/year_review.py --year 2026 --out /tmp/review [--frames]

Defaults to the processed series this pipeline maintains; --series takes another.
"""

from __future__ import annotations

import argparse
import importlib.util
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
from matplotlib import pyplot as plt
from matplotlib.patches import FancyBboxPatch, Polygon, Rectangle
from scipy.ndimage import gaussian_filter, zoom

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
_spec = importlib.util.spec_from_file_location("sst_plot", SCRIPT_DIR / "02_create_linear_plot.py")
plot = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = plot
_spec.loader.exec_module(plot)

W, H = 1080, 1350
FPS = 30
NAVY, INK, INK2, GRID, TILE = plot.NAVY, plot.INK, plot.INK_SECONDARY, plot.GRID, plot.TILE
CURRENT, PREVIOUS, BAND = plot.CURRENT, plot.PREVIOUS, plot.BAND
COOL = ["#0f4a96", "#2370cd", "#6aabf1", "#b6d5f8"]
NEUTRAL = "#e9ecef"
WARM = ["#f9c9bf", "#f08a78", "#d6403a", "#9e1f22"]
MONTHS = plot.MONTHS
MONTH_STARTS = plot.MONTH_STARTS
LOGO = plt.imread(str(plot.LOGO_PATH)) if plot.LOGO_PATH.exists() else None


def ordinal_suffix(n: int) -> str:
    return "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")


def anomaly_colour(value: float | None, edges: tuple[float, float, float, float]) -> str:
    if value is None or not np.isfinite(value):
        return "#ffffff"
    magnitude = abs(value)
    if magnitude < edges[0]:
        return NEUTRAL
    step = 0 if magnitude < edges[1] else 1 if magnitude < edges[2] else 2 if magnitude < edges[3] else 3
    return WARM[step] if value > 0 else COOL[3 - step]


# --- Data -----------------------------------------------------------------------

class Review:
    def __init__(self, series: pd.Series, year: int) -> None:
        series = series.dropna()
        series.index = pd.to_datetime(series.index).normalize()
        series = series[series.index.year <= year]
        self.year = year
        self.chart = plot.build_chart_data(series)
        if self.chart["currentYear"] != year:
            raise ValueError(f"The series ends in {self.chart['currentYear']}, not {year}")
        days = self.chart["days"]
        self.mean = np.array(days["mean"], dtype=float)
        self.low = np.array(days["low"], dtype=float)
        self.high = np.array(days["high"], dtype=float)
        to_array = lambda values: np.array([np.nan if v is None else v for v in values], dtype=float)
        self.current = to_array(days["current"])
        self.previous = to_array(days["previous"])
        self.anomaly = self.current - self.mean
        self.last_index = int(np.nanargmax(np.where(np.isfinite(self.current), np.arange(365), -1)))
        self.last_day = date.fromisoformat(str(self.chart["observationDate"]))

        frame = series.to_frame("t")
        frame = frame[frame.index.strftime("%m-%d") != "02-29"]
        frame["md"] = frame.index.strftime("%m-%d")
        month_days = pd.date_range("2001-01-01", "2001-12-31").strftime("%m-%d")
        mean_by_md = pd.Series(self.mean, index=month_days)
        frame["a"] = frame["t"] - frame["md"].map(mean_by_md)
        by_year = frame.pivot_table(index="md", columns=frame.index.year, values="t").reindex(month_days)
        history = [y for y in by_year.columns if y != year]
        self.by_year = by_year
        self.history = history
        # Unrounded on both sides, as build_chart_data counts them (self.current is rounded to 0.01).
        self.record = by_year[year].to_numpy() > by_year[history].max(axis=1).to_numpy()
        self.years = list(range(int(frame.index.year.min()), year + 1))
        self.annual = frame.groupby(frame.index.year)["a"].mean().reindex(self.years)
        self.monthly = frame.groupby([frame.index.year, frame.index.month])["a"].mean().unstack().reindex(self.years)
        ranked = self.annual.sort_values(ascending=False)
        self.year_rank = int(list(ranked.index).index(year)) + 1
        slope = np.polyfit(self.years, self.annual.to_numpy(), 1)[0]
        self.trend_per_decade = float(slope * 10)

    @property
    def to_date(self) -> str:
        return f"to {self.last_day.day} {MONTHS[self.last_day.month - 1]}"


# --- Drawing helpers ----------------------------------------------------------------

def new_figure(background: str = "white") -> plt.Figure:
    plt.rcParams["font.family"] = ["Liberation Sans", "DejaVu Sans"]
    fig = plt.figure(figsize=(W / 100, H / 100), dpi=100)
    fig.patch.set_facecolor(background)
    return fig


def text(fig: plt.Figure, x: float, y: float, s: str, size: float, color: str = INK, weight: str = "normal",
         ha: str = "left", va: str = "top", **kw: object):
    """Text placed in pixels from the top left; size in pixels."""
    return fig.text(x / W, 1 - y / H, s, fontsize=size * 0.72, color=color, fontweight=weight, ha=ha, va=va, **kw)


def axes(fig: plt.Figure, left: float, top: float, width: float, height: float) -> plt.Axes:
    ax = fig.add_axes([left / W, 1 - (top + height) / H, width / W, height / H])
    for spine in ax.spines.values():
        spine.set_visible(False)
    ax.tick_params(length=0, labelsize=20 * 0.72, labelcolor=INK2)
    return ax


def header(fig: plt.Figure, review: Review, title: str, subtitle: str, dark: bool = False) -> None:
    text(fig, 72, 64, f"BRITISH AND IRISH SEA TEMPERATURE TRENDS {review.year}", 22, "#c9d7e3" if dark else INK2, "bold")
    text(fig, 72, 110, title, 54, "white" if dark else NAVY, "bold", linespacing=1.15)
    if subtitle:
        text(fig, 72, 250, subtitle, 28, "#dbe5ee" if dark else INK2, linespacing=1.35)


def footer(fig: plt.Figure, page: int, pages: int, dark: bool = False) -> None:
    colour = "#c9d7e3" if dark else INK2
    logo_size, logo_top = 116, 1208
    if LOGO is not None:
        logo_ax = fig.add_axes([72 / W, 1 - (logo_top + logo_size) / H, logo_size / W, logo_size / H])
        logo_ax.imshow(LOGO)
        logo_ax.axis("off")
    text_x = 72 + logo_size + 24
    text(fig, text_x, 1236, "snorkelology.co.uk", 28, "white" if dark else NAVY, "bold")
    text(fig, text_x, 1276, "Data: E.U. Copernicus Marine Service", 19, colour)
    text(fig, W - 72, 1266, f"{page}/{pages}", 22, colour, ha="right", va="center")


def month_axis(ax: plt.Axes, size: float = 20) -> None:
    ax.set_xlim(0, 364)
    ax.set_xticks(MONTH_STARTS[:12], [])
    ax.set_xticks([(a + b) / 2 for a, b in zip(MONTH_STARTS[:-1], MONTH_STARTS[1:])], [m[0] for m in MONTHS], minor=True)
    ax.tick_params(axis="x", which="both", length=0, labelsize=size * 0.72, labelcolor=INK2, pad=10)
    ax.grid(axis="x", which="major", color=GRID, linewidth=1)
    ax.grid(axis="y", color=GRID, linewidth=1)
    ax.set_axisbelow(True)


def save(fig: plt.Figure, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, facecolor=fig.get_facecolor())


# --- Slides -------------------------------------------------------------------------

PAGES = 5


# The analysis's own coastal mask: the 0.05 degree cells (48.025-61.975N, 11.975W-3.975E) whose average
# the slides report, so the outline on the cover is exactly the water being measured.
COASTAL_MASK_KEY = "mask_90acfb5a108e5f6d"
MAX_COASTAL_LONGITUDE = 2.5
# A degree of longitude is cos(latitude) as long as a degree of latitude; 55N is mid-way up the map.
MAP_ASPECT = 1 / np.cos(np.deg2rad(55))


def coastal_band() -> np.ndarray | None:
    """The coastal cells, south to north, with the longitude cut the analysis applies."""
    path = plot.ASSETS_DIR / "coastal_masks.npz"
    if not path.exists():
        return None
    with np.load(path) as masks:
        if COASTAL_MASK_KEY not in masks:
            return None
        mask = masks[COASTAL_MASK_KEY].astype(bool)
    lons = -11.975 + 0.05 * np.arange(mask.shape[1])
    return mask & (lons <= MAX_COASTAL_LONGITUDE)[None, :]


def smooth_coastline(fig: plt.Figure, left: float, top: float, width: float, height: float, colour: str):
    """The coastal band as a smooth filled outline (upsampled and blurred, not 0.05 degree blocks)."""
    band = coastal_band()
    if band is None:
        return None
    rows, cols = np.where(band)
    sub = band[max(rows.min() - 3, 0):rows.max() + 4, max(cols.min() - 3, 0):cols.max() + 4].astype(float)
    fine = gaussian_filter(zoom(sub, 4, order=1), 1.6)
    ax = axes(fig, left, top, width, height)
    ax.patch.set_alpha(0)
    outline = ax.contourf(fine, levels=[0.32, 10], colors=[colour])
    ax.set_aspect(MAP_ASPECT)
    ax.set_xticks([])
    ax.set_yticks([])
    return outline


class Cover:
    """Slide 1: a question, the headline number, and the warming stripes with the coastline over them.

    Built once and shared by the static slide and its animation (year_review_animations.CoverStripes),
    so the animation ends exactly on the PNG.
    """
    BAND_TOP, BAND_HEIGHT = 580, 380

    def __init__(self, review: Review) -> None:
        r = review
        self.fig = new_figure(NAVY)
        text(self.fig, 72, 64, f"BRITISH AND IRISH SEA TEMPERATURE TRENDS {r.year}", 22, "#c9d7e3", "bold")
        text(self.fig, 72, 112, "How warm were our", 66, "white", "bold")
        text(self.fig, 72, 190, f"seas in {r.year}?", 66, "white", "bold")
        # The year's rank among the annual averages the stripes show, e.g. "2nd warmest year in 45 years".
        rank = r.year_rank
        warmer = [int(y) for y in r.annual.sort_values(ascending=False).index[:rank - 1]]
        renderer = self.fig.canvas.get_renderer()
        self.rank = rank
        self.number = text(self.fig, 66, 300, str(rank), 250, WARM[1], "bold")
        self.suffix = text(self.fig, self.suffix_x(), 330, ordinal_suffix(rank), 100, WARM[1], "bold")
        words_x = self.suffix.get_window_extent(renderer).x1 + 48
        self.stat_lines = [text(self.fig, words_x, 350, "warmest year", 40, "white", "bold"),
                           text(self.fig, words_x, 402, f"in {len(r.years)} years of records", 40, "white")]
        if not warmer:
            note = "the warmest on record"
        elif len(warmer) == 1:
            note = f"only {warmer[0]} was warmer"
        elif len(warmer) <= 3:
            note = f"only {', '.join(map(str, warmer[:-1]))} and {warmer[-1]} were warmer"
        else:
            note = f"{len(warmer)} years were warmer"
        self.stat_lines.append(text(self.fig, words_x, 466, note, 32, WARM[1]))
        # The years marked under the stripes: this one and any warmer.
        marked = set(warmer) | {r.year}

        band = axes(self.fig, 0, self.BAND_TOP, W, self.BAND_HEIGHT)
        band.set_facecolor(NAVY)  # while the cover animates, stripes appear straight onto the page
        self.colours = [anomaly_colour(v, Stripes.EDGES) for v in r.annual.to_numpy()]
        band.set_xlim(0, len(self.colours))
        band.set_ylim(0, 1)
        band.set_xticks([])
        band.set_yticks([])
        self.stripes = [band.add_patch(Rectangle((i, 0), 1.02, 1, facecolor=c, linewidth=0))
                        for i, c in enumerate(self.colours)]
        self.outline = smooth_coastline(self.fig, 780, self.BAND_TOP + 20, 260, self.BAND_HEIGHT - 40, "white")
        bottom = self.BAND_TOP + self.BAND_HEIGHT
        # The first year anchors the scale; the marked years (this one and any warmer) get a white marker
        # under their stripes and one label, to the left of the markers.
        stripe_w = W / len(self.colours)
        self.first_label = text(self.fig, 72, bottom + 16, str(r.years[0]), 24, "#c9d7e3")
        self.marked_indices = [r.years.index(y) for y in sorted(marked)]
        centres = [(i + 0.5) * stripe_w for i in self.marked_indices]
        self.marker_tip = bottom + 10
        self.markers = []
        for cx in centres:
            marker = Polygon(self.marker_points(cx, 1.0), closed=True, transform=self.fig.transFigure,
                             facecolor="white", edgecolor="none")
            self.fig.patches.append(marker)
            self.markers.append((marker, cx))
        years = [str(y) for y in sorted(marked)]
        label = years[0] if len(years) == 1 else f"{', '.join(years[:-1])} and {years[-1]}"
        self.marked_label = text(self.fig, min(centres) - 18, bottom + 17, label, 24, "white", "bold", ha="right", va="center")
        text(self.fig, W - 72, 1094, f"Swipe for {PAGES - 1} charts →", 44, WARM[1], "bold", ha="right", va="center")
        footer(self.fig, 1, PAGES, dark=True)

    def suffix_x(self) -> float:
        """Where the ordinal suffix starts: just right of the number as it currently reads."""
        return self.number.get_window_extent(self.fig.canvas.get_renderer()).x1 + 4

    def marker_points(self, cx: float, scale: float) -> list[tuple[float, float]]:
        """A marker triangle under a stripe, pointing up at it, grown from its tip by scale."""
        half, height = 8 * scale, 14 * scale
        tip = self.marker_tip
        return [((cx - half) / W, 1 - (tip + height) / H), ((cx + half) / W, 1 - (tip + height) / H), (cx / W, 1 - tip / H)]


def slide_cover(review: Review, out: Path) -> None:
    cover = Cover(review)
    save(cover.fig, out / "01-cover.png")
    plt.close(cover.fig)


class Seasonal:
    def __init__(self, review: Review) -> None:
        self.review = review
        self.fig = new_figure()
        r = review
        header(self.fig, r, "Above normal\nalmost all year", f"Daily coastal sea temperature in {r.year}, against\nthe 1982–2011 average and its normal range")
        ax = axes(self.fig, 120, 380, 888, 700)
        x = np.arange(365)
        ax.fill_between(x, r.low, r.high, color=BAND, linewidth=0)
        ax.plot(x, r.mean, color=NAVY, linewidth=2, linestyle=(0, (5, 4)))
        ax.plot(x, r.previous, color=PREVIOUS, linewidth=2)
        self.line, = ax.plot([], [], color=CURRENT, linewidth=4, solid_joinstyle="round")
        self.dot = ax.scatter([], [], s=160, color=CURRENT, edgecolor="white", linewidth=3, zorder=5, clip_on=False)
        finite = np.concatenate([r.low, r.high, r.current[np.isfinite(r.current)], r.previous[np.isfinite(r.previous)]])
        lo, hi = np.floor(np.nanmin(finite)) - 0.5, np.ceil(np.nanmax(finite)) + 0.5
        ax.set_ylim(lo, hi)
        ticks = np.arange(np.ceil(lo), np.floor(hi) + 1, 2)
        ax.set_yticks(ticks, [f"{t:g}°" for t in ticks])
        month_axis(ax)
        self.ax = ax
        legend = [(CURRENT, str(r.year), "-", 4), (PREVIOUS, str(r.year - 1), "-", 2), (NAVY, "1982–2011 average", "--", 2)]
        lx = 120
        for colour, label, style, width in legend:
            self.fig.lines.append(plt.Line2D([lx / W, (lx + 40) / W], [1 - 1140 / H] * 2, color=colour, linewidth=width,
                                             linestyle=style, transform=self.fig.transFigure))
            text(self.fig, lx + 52, 1140, label, 22, INK2, va="center")
            lx += 52 + len(label) * 12 + 48
        self.fig.patches.append(Rectangle((lx / W, 1 - 1150 / H), 40 / W, 20 / H, transform=self.fig.transFigure, facecolor=BAND))
        text(self.fig, lx + 52, 1140, "Normal range", 22, INK2, va="center")
        self.counter = text(self.fig, 1008, 400, "", 30, INK, "bold", ha="right")
        footer(self.fig, 2, PAGES)

    def draw(self, upto: int) -> None:
        r = self.review
        x = np.arange(upto + 1)
        self.line.set_data(x, r.current[: upto + 1])
        value = r.current[upto]
        if np.isfinite(value):
            self.dot.set_offsets([[upto, value]])
            day = date(2001, 1, 1) + timedelta(days=upto)
            self.counter.set_text(f"{day.day} {MONTHS[day.month - 1]}  {value:.1f}°C")

    def frames(self) -> int:
        return self.review.last_index + 1


class Departure:
    def __init__(self, review: Review) -> None:
        self.review = review
        r = review
        self.fig = new_figure()
        above, n = r.chart["daysAboveNormal"], r.chart["daysWithData"]
        header(self.fig, r, f"{above} of {n} days\nwarmer than normal", "Each bar is one day: how far the sea sat above\nor below its 1982–2011 average")
        ax = axes(self.fig, 120, 430, 888, 560)
        values = np.nan_to_num(r.anomaly, nan=0.0)
        colours = [WARM[2] if v >= 0 else COOL[1] for v in values]
        self.bars = ax.bar(np.arange(365), np.zeros(365), width=0.8, color=colours, linewidth=0)
        self.values = values
        top = max(2.0, float(np.nanmax(r.anomaly)) + 0.3)
        bottom = min(-0.5, float(np.nanmin(r.anomaly)) - 0.2)
        ax.set_ylim(bottom, top)
        ticks = [t for t in np.arange(-1.0, top, 0.5) if bottom <= t <= top]
        ax.set_yticks(ticks, [f"{t:+.1f}°" if t else "0°" for t in ticks])
        ax.axhline(0, color="#9aa6b1", linewidth=1.2)
        month_axis(ax)
        rec_ax = axes(self.fig, 120, 395, 888, 22)
        rec_ax.set_xlim(0, 364)
        rec_ax.set_ylim(0, 1)
        rec_ax.set_xticks([])
        rec_ax.set_yticks([])
        self.records = rec_ax.bar(np.arange(365), np.zeros(365), width=0.8, color="#7a1517", linewidth=0, bottom=0)
        text(self.fig, 120, 372, f"Record warm for the date ({int(r.record.sum())} days)", 20, INK2, va="bottom")
        self.chips = []
        width = 888 / 12
        for m in range(12):
            x0 = 120 + m * width
            patch = FancyBboxPatch(((x0 + 4) / W, 1 - 1062 / H), (width - 8) / W, 10 / H, boxstyle="round,pad=0,rounding_size=0.004",
                                   transform=self.fig.transFigure, facecolor="#f1f3f5", edgecolor="none")
            self.fig.patches.append(patch)
            value = r.monthly.loc[r.year].get(m + 1, np.nan)
            text(self.fig, x0 + 4, 1072, MONTHS[m], 18, INK2)
            label = text(self.fig, x0 + 4, 1098, "", 24, INK, "bold")
            self.chips.append((patch, label, value))
        self.counter = text(self.fig, 1008, 445, "", 28, INK, "bold", ha="right")
        footer(self.fig, 3, PAGES)

    def draw(self, upto: int) -> None:
        r = self.review
        for i in range(365):
            self.bars[i].set_height(self.values[i] if i <= upto else 0)
            self.records[i].set_height(1 if (i <= upto and r.record[i]) else 0)
        for m, (patch, label, value) in enumerate(self.chips):
            if MONTH_STARTS[m + 1] - 1 <= upto or (upto >= r.last_index and np.isfinite(value)):
                patch.set_facecolor(anomaly_colour(value, (0.15, 0.5, 1.0, 1.5)))
                label.set_text(f"{value:+.1f}°")
        day = date(2001, 1, 1) + timedelta(days=min(upto, r.last_index))
        self.counter.set_text(f"{day.day} {MONTHS[day.month - 1]}")

    def frames(self) -> int:
        return self.review.last_index + 1


class Stripes:
    EDGES = (0.07, 0.2, 0.4, 0.6)

    def __init__(self, review: Review) -> None:
        self.review = review
        r = review
        self.fig = new_figure()
        header(self.fig, r, f"{len(r.years)} years in\none strip", f"Each stripe is a year, coloured by its average\ndifference from 1982–2011 ({r.year} {r.to_date})")
        n = len(r.years)
        stripe_ax = axes(self.fig, 72, 380, 936, 330)
        stripe_ax.set_xlim(0, n)
        stripe_ax.set_ylim(0, 1)
        stripe_ax.set_xticks([])
        stripe_ax.set_yticks([])
        self.stripes = [stripe_ax.add_patch(Rectangle((i, 0), 1.02, 1, facecolor="white", linewidth=0)) for i in range(n)]
        text(self.fig, 72, 724, str(r.years[0]), 22, INK2)
        text(self.fig, 1008, 724, str(r.year), 22, INK2, ha="right")
        ax = axes(self.fig, 120, 800, 888, 330)
        values = r.annual.to_numpy()
        self.values = values
        self.bars = ax.bar(np.arange(n), np.zeros(n), width=0.72,
                           color=[anomaly_colour(v, self.EDGES) if abs(v) >= self.EDGES[0] else "#c3cbd2" for v in values], linewidth=0)
        ax.set_xlim(-0.6, n - 0.4)
        ax.set_ylim(min(-0.5, np.nanmin(values) - 0.1), max(1.0, np.nanmax(values) + 0.2))
        ticks = [-0.4, 0, 0.4, 0.8]
        ax.set_yticks(ticks, [f"{t:+.1f}°" if t else "0°" for t in ticks])
        ax.set_xticks([])
        ax.axhline(0, color="#9aa6b1", linewidth=1.2)
        ax.grid(axis="y", color=GRID, linewidth=1)
        ax.set_axisbelow(True)
        self.trend = ax.plot([], [], color=INK, linewidth=2, linestyle=(0, (5, 4)))[0]
        self.trend_label = text(self.fig, 120, 812, "", 22, INK)
        # Above the chart, so it stays clear of the tallest (latest) bars.
        self.counter = text(self.fig, 1008, 762, "", 28, INK, "bold", ha="right")
        self.ax = ax
        footer(self.fig, 4, PAGES)

    def draw(self, upto: int) -> None:
        r = self.review
        for i, stripe in enumerate(self.stripes):
            stripe.set_facecolor(anomaly_colour(self.values[i], self.EDGES) if i <= upto else "white")
            self.bars[i].set_height(self.values[i] if i <= upto else 0)
        if upto >= len(self.values) - 1:
            years = np.arange(len(self.values))
            slope, intercept = np.polyfit(years, self.values, 1)
            self.trend.set_data([0, years[-1]], [intercept, intercept + slope * years[-1]])
            self.trend_label.set_text(f"Trend {r.trend_per_decade:+.2f}°C per decade")
        self.counter.set_text(f"{r.years[upto]}  {self.values[upto]:+.2f}°")

    def frames(self) -> int:
        return len(self.review.years)


class Heatmap:
    EDGES = (0.15, 0.5, 1.0, 1.5)

    def __init__(self, review: Review) -> None:
        self.review = review
        r = review
        self.fig = new_figure()
        header(self.fig, r, "Warm months have\nbecome the norm", "Each square is one month, coloured by its\ndifference from the 1982–2011 average")
        n = len(r.years)
        ax = axes(self.fig, 150, 364, 858, 786)
        ax.set_xlim(0, 12)
        ax.set_ylim(n, 0)
        ax.set_xticks(np.arange(12) + 0.5, [m[0] for m in MONTHS])
        ax.xaxis.tick_top()
        labelled = [y for y in r.years if (y % 5 == 0 and r.year - y > 2) or y == r.year]
        ax.set_yticks([r.years.index(y) + 0.5 for y in labelled], [str(y) for y in labelled])
        ax.tick_params(labelsize=18 * 0.72)
        self.cells = {}
        for i, year in enumerate(r.years):
            for m in range(12):
                self.cells[(i, m)] = ax.add_patch(Rectangle((m + 0.06, i + 0.08), 0.88, 0.84, facecolor="white", linewidth=0))
        self.ax = ax
        key = [COOL[0], COOL[1], COOL[2], COOL[3], NEUTRAL, WARM[0], WARM[1], WARM[2], WARM[3]]
        text(self.fig, 150, 1178, "Colder", 20, INK2, va="center")
        for k, colour in enumerate(key):
            self.fig.patches.append(Rectangle(((236 + k * 46) / W, 1 - 1190 / H), 40 / W, 24 / H,
                                              transform=self.fig.transFigure, facecolor=colour, linewidth=0))
        text(self.fig, 236 + 9 * 46 + 8, 1178, "Warmer than 1982–2011", 20, INK2, va="center")
        footer(self.fig, 5, PAGES)

    def draw(self, upto: int) -> None:
        r = self.review
        for (i, m), cell in self.cells.items():
            value = r.monthly.iloc[i].get(m + 1, np.nan)
            cell.set_facecolor(anomaly_colour(value, self.EDGES) if i <= upto else "white")

    def frames(self) -> int:
        return len(self.review.years)


# --- Main -------------------------------------------------------------------------------

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--year", type=int, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--series", type=Path, default=plot.DAILY_SERIES_FILE)
    parser.add_argument("--frames", action="store_true", help="also render animation frames")
    args = parser.parse_args()

    review = Review(plot.load_daily_series(args.series), args.year)
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    slide_cover(review, out)
    animated = [("02-seasonal", Seasonal, 2), ("03-daily-departure", Departure, 3), ("04-stripes", Stripes, 1), ("05-heatmap", Heatmap, 1)]
    for name, cls, _ in animated:
        slide = cls(review)
        slide.draw(slide.frames() - 1)
        save(slide.fig, out / f"{name}.png")
        plt.close(slide.fig)
    print(f"Slides written to {out}")

    if args.frames:
        sys.modules.setdefault("year_review", sys.modules[__name__])
        import year_review_animations as animations
        for name, cls in animations.ANIMATIONS:
            animation = cls(review)
            count = animations.render(animation, out / "frames" / name)
            plt.close(animation.fig)
            print(f"{name}: {count} frames")
        print(f"Encode each with: ffmpeg -framerate {FPS} -i frames/<name>/%04d.png -c:v libx264 -pix_fmt yuv420p "
              f"-crf 18 -movflags +faststart <name>.mp4")

if __name__ == "__main__":
    main()
