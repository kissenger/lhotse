"""Chart frames and shared layers for the 15.5-second Reel "Was Britain's sea really warmer last year?".

The Reel opens on a real clip, which deepens to navy while this chart fades up through it: every year since
1982 already drawn, then this year's line drawing through the year, filled red where it sits
above the 1982-2011 average, over a soft shape of Britain and Ireland. Uses the data, font and
logo of the carousel (year_review.py); the carousel slides are untouched.

This script renders (on a machine with Liberation Sans, as for the carousel):
  chart/NNNN.png     the chart section, one PNG per video frame from the start of its fade
  layers/*.png       transparent layers laid over every frame, clip and chart alike, so the
                     question and the footer never move: question, question-cover, footer,
                     footer-line2, footer-line2-red
  timeline.json      the frame timings the compositor needs

year_review_reel_compose.py then joins the clip, the dissolve and these frames into the video.

    python tools/python/copernicus/year_review_reel.py --year 2026 --out /tmp/reel [--only 99,126,231]
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np
from matplotlib import pyplot as plt
from matplotlib.colors import to_rgb
from scipy.ndimage import binary_fill_holes, gaussian_filter, zoom

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
import year_review as yr  # noqa: E402

W, H = 1080, 1920
FPS = 30
TOTAL = int(15.5 * FPS)
# Instagram draws its own buttons over these margins: no words, logo or key chart parts there.
SAFE_TOP, SAFE_BOTTOM, SAFE_RIGHT = 250, H - 400, W - 120

# Colours.
BACKGROUND = "#1C3C58"
LAND = "#264E70"
TEXT = "#F6F1E6"
TEXT2 = "#C9D7E3"
FOOTER2 = "#DEE9F1"
FOOTER2_RED = "#FF6A58"
RED = "#FF5A4A"
OLD_LINE = "#A9C1D6"
AVERAGE = "#F6F1E6"
GRID_LINE = "#2B4D6C"
RULE = "#8FB0CC"

# Timeline, in video frames (30 fps).
FADE = int(0.3 * FPS)                       # words fade in and out over 0.3 s
# The dissolve: the clip deepens to navy from 3.0 to 4.0 s while the chart fades up through it
# from 3.3 to 4.2 s; the clip plays on underneath until 4.2 s.
DEEPEN = (int(3.0 * FPS), int(4.0 * FPS))
CHART_IN = (int(3.3 * FPS), int(4.2 * FPS))
CLIP_END = CHART_IN[1]
LAND_IN = (int(3.9 * FPS), int(4.7 * FPS))
DRAW_START, DRAW_END = int(3.9 * FPS), int(10.9 * FPS)
QUESTION = (-10 ** 6, int(5.5 * FPS) + FADE)  # fully shown until 5.5 s, then fades
SUBTITLE = (int(4.2 * FPS), QUESTION[1])
COUNTER = (QUESTION[1], int(11 * FPS))
RANK = (int(11 * FPS), 10 ** 6)
JULY = (int(7.7 * FPS), int(9.7 * FPS))
OLD_FADE_START = int(11 * FPS)
FOOTER_RED_START = int(13.5 * FPS)

# Layout, in pixels from the top left.
LEFT = 72
MAIN_TOP, MAIN_SIZE = 255, 79
MAIN_STEP = MAIN_SIZE * 1.16
SMALL_TOP, SMALL_SIZE = 450, 44
DATE_TOP = 332  # the date line sits about 20 px below "2026"
PLOT_LEFT, PLOT_TOP, PLOT_RIGHT, PLOT_BOTTOM = 150, 555, 940, 1250
CREDIT_TOP = 1325
RULE_Y, RULE_X = 1371, (80, 960)
LOGO_LEFT, LOGO_TOP, LOGO_SIZE = 80, 1387, 132
FOOTER_X, FOOTER1_TOP, FOOTER2_TOP = 236, 1400, 1462
LAND_TOP, LAND_BOTTOM, LAND_CENTRE_X = 235, 1525, 510
COVER_QUESTION_TOP = 300

QUESTION_LINES = ("Was Britain's sea really", "warmer last year?")
FOOTER_LINE2 = "Follow for monthly sea temp updates"
FOOTER2_SIZE = 40  # 44 px bold runs into the right margin with this wording


def smoothstep(t: float) -> float:
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


def window_alpha(frame: float, window: tuple[int, int]) -> float:
    """Shown across the window: fading in over its first FADE frames and out over its last."""
    start, end = window
    return min(smoothstep((frame - start) / FADE), smoothstep((end - frame) / FADE))


# --- Shared drawing ------------------------------------------------------------------------

def new_figure(transparent: bool = False) -> plt.Figure:
    plt.rcParams["font.family"] = ["Liberation Sans", "DejaVu Sans"]
    fig = plt.figure(figsize=(W / 100, H / 100), dpi=100)
    if transparent:
        fig.patch.set_alpha(0)
    else:
        fig.patch.set_facecolor(BACKGROUND)
    return fig


def px_text(fig: plt.Figure, x: float, y: float, s: str, size: float, color: str, weight: str = "normal",
            ha: str = "left", va: str = "top"):
    """Text placed in pixels from the top left; size in pixels."""
    return fig.text(x / W, 1 - y / H, s, fontsize=size * 0.72, color=color, fontweight=weight, ha=ha, va=va, zorder=20)


def px_axes(fig: plt.Figure, left: float, top: float, width: float, height: float, zorder: float = 0) -> plt.Axes:
    return fig.add_axes([left / W, 1 - (top + height) / H, width / W, height / H], zorder=zorder)


def draw_question(fig: plt.Figure, top: float = MAIN_TOP) -> list:
    return [px_text(fig, LEFT, top + i * MAIN_STEP, line, MAIN_SIZE, TEXT, "bold") for i, line in enumerate(QUESTION_LINES)]


def white_logo() -> np.ndarray:
    """The round logo's light parts in off-white, with its navy made transparent."""
    logo = yr.LOGO.astype(float)
    alpha = logo[..., 3] if logo.shape[2] == 4 else np.ones(logo.shape[:2])
    luminance = logo[..., :3] @ np.array([0.299, 0.587, 0.114])
    out = np.zeros(logo.shape[:2] + (4,))
    out[..., :3] = to_rgb(TEXT)
    out[..., 3] = np.clip((luminance - 0.3) / 0.5, 0, 1) * alpha
    return out


def draw_footer(fig: plt.Figure, part: str) -> None:
    """part: 'base' (rule, logo, site), 'line2' or 'line2-red'."""
    if part == "base":
        fig.lines.append(plt.Line2D([RULE_X[0] / W, RULE_X[1] / W], [1 - RULE_Y / H] * 2, color=RULE, linewidth=2 * 0.72,
                                    transform=fig.transFigure))
        if yr.LOGO is not None:
            ax = px_axes(fig, LOGO_LEFT, LOGO_TOP, LOGO_SIZE, LOGO_SIZE, zorder=5)
            ax.imshow(white_logo(), interpolation="antialiased")
            ax.axis("off")
        px_text(fig, FOOTER_X, FOOTER1_TOP, "snorkelology.co.uk", 50, TEXT, "bold")
        return
    elif part == "line2":
        text = px_text(fig, FOOTER_X, FOOTER2_TOP, FOOTER_LINE2, FOOTER2_SIZE, FOOTER2)
    else:
        text = px_text(fig, FOOTER_X, FOOTER2_TOP, FOOTER_LINE2, FOOTER2_SIZE, FOOTER2_RED, "bold")
    right = text.get_window_extent(fig.canvas.get_renderer()).x1
    if right > SAFE_RIGHT:
        raise ValueError(f"Footer line 2 runs into Instagram's right margin ({right:.0f} px)")


def draw_land(fig: plt.Figure):
    """A soft filled shape of Britain and Ireland: the land inside the analysis's coastal band (the outline
    on the carousel cover), so it has Ireland, Shetland, Orkney and the Western Isles."""
    band = yr.coastal_band()
    if band is None:
        return None
    land = binary_fill_holes(band) & ~band
    rows, cols = np.where(land)
    r0, r1, c0, c1 = rows.min(), rows.max() + 1, cols.min(), cols.max() + 1
    pad = 4
    sub = np.zeros((r1 - r0 + 2 * pad, c1 - c0 + 2 * pad))
    sub[pad:-pad, pad:-pad] = land[r0:r1, c0:c1]
    fine = gaussian_filter(zoom(sub, 4, order=1), 1.6)
    rgba = np.zeros(fine.shape + (4,))
    rgba[..., :3] = to_rgb(LAND)
    rgba[..., 3] = np.clip((fine - 0.35) / 0.3, 0, 1)
    row_px = (LAND_BOTTOM - LAND_TOP) / (r1 - r0)
    col_px = row_px * np.cos(np.deg2rad(55))  # a cell is 0.05 deg of longitude: shorter than one of latitude
    left = LAND_CENTRE_X - ((c1 - c0) / 2 + pad) * col_px
    ax = px_axes(fig, left, LAND_TOP - pad * row_px, sub.shape[1] * col_px, sub.shape[0] * row_px, zorder=0)
    ax.axis("off")
    # The band's rows run south to north; an image's run top to bottom.
    image = ax.imshow(rgba[::-1], extent=(0, 1, 0, 1), aspect="auto", interpolation="bilinear")
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    return image


# --- Facts ---------------------------------------------------------------------------------

def check_facts(r: yr.Review) -> None:
    """The Reel states these facts as fixed text in its caption and instructions: stop if the data says otherwise."""
    warmer = [int(y) for y in r.annual.sort_values(ascending=False).index[:r.year_rank - 1]]
    july = round(float(r.monthly.loc[r.year][7]), 1)
    found = {"last day": r.last_day.isoformat(), "rank": r.year_rank, "years": len(r.years), "first year": r.years[0],
             "warmer": warmer, "July": july}
    expected = {"last day": f"{r.year}-12-31", "rank": 2, "years": 45, "first year": 1982, "warmer": [2025], "July": 1.6}
    if found != expected:
        raise SystemExit(f"The data no longer matches the Reel's facts: found {found}, expected {expected}")


# --- The chart section ----------------------------------------------------------------------

class Chart:
    def __init__(self, review: yr.Review) -> None:
        r = self.r = review
        self.fig = fig = new_figure()
        self.land = draw_land(fig)

        ax = self.ax = px_axes(fig, PLOT_LEFT, PLOT_TOP, PLOT_RIGHT - PLOT_LEFT, PLOT_BOTTOM - PLOT_TOP, zorder=1)
        ax.patch.set_alpha(0)
        for spine in ax.spines.values():
            spine.set_visible(False)
        days = np.arange(365)
        self.past = [ax.plot(days, r.by_year[year].to_numpy(), color=OLD_LINE, linewidth=1.3, alpha=0.28, zorder=3)[0]
                     for year in r.history]
        ax.plot(days, r.mean, color=AVERAGE, linewidth=2.6, linestyle=(0, (5, 4)), alpha=0.9, zorder=4)
        self.fill = None
        self.glow = ax.plot([], [], color=RED, linewidth=13, alpha=0.2, solid_capstyle="round", zorder=5)[0]
        self.line = ax.plot([], [], color=RED, linewidth=4.5, solid_joinstyle="round", zorder=6)[0]
        self.head = ax.scatter([], [], s=260, color=RED, edgecolor=TEXT, linewidth=2.5, zorder=8, clip_on=False)

        # July's peak, with room above it for its label and below the data for the key.
        july = slice(yr.MONTH_STARTS[6], yr.MONTH_STARTS[7])
        self.peak_day = yr.MONTH_STARTS[6] + int(np.nanargmax(r.current[july]))
        peak = float(r.current[self.peak_day])
        values = np.concatenate([r.by_year[r.history].to_numpy().ravel(), r.current])
        ax.set_ylim(3.6, max(float(np.nanmax(values)) + 0.3, peak + 2.55))
        ticks = np.arange(5, 18, 2)
        ax.set_yticks(ticks, [f"{t:g}°" for t in ticks])
        yr.month_axis(ax, size=32)
        ax.tick_params(axis="both", which="both", length=0, labelsize=32 * 0.72, labelcolor=TEXT2)
        ax.grid(axis="x", which="major", color=GRID_LINE, linewidth=1)
        ax.grid(axis="y", color=GRID_LINE, linewidth=1)

        # The key, inside the plot's empty lower-right corner.
        key_right = PLOT_RIGHT - 8
        key_y = PLOT_BOTTOM - 26
        px_text(fig, key_right, key_y - 38, "Each faint line is a year since 1982", 28, TEXT2, ha="right", va="center")
        average_label = px_text(fig, key_right, key_y, "Average 1982–2011", 28, TEXT2, ha="right", va="center")
        x0 = average_label.get_window_extent(fig.canvas.get_renderer()).x0
        fig.lines.append(plt.Line2D([(x0 - 66) / W, (x0 - 12) / W], [1 - key_y / H] * 2, color=AVERAGE, linewidth=2.6,
                                    linestyle=(0, (5, 4)), alpha=0.9, transform=fig.transFigure))
        px_text(fig, LEFT, CREDIT_TOP, "Data: E.U. Copernicus Marine Service", 26, TEXT2)

        # July, labelled beside its peak, above the line and clear of the dot.
        july_anomaly = float(r.monthly.loc[r.year][7])
        label_x = self.peak_day - 7
        self.july_label = [
            ax.text(label_x, peak + 1.5, "July:", fontsize=40 * 0.72, color=RED, fontweight="bold", ha="right", va="bottom", zorder=9),
            ax.text(label_x, peak + 0.5, f"{july_anomaly:.1f}°C above average", fontsize=40 * 0.72, color=RED,
                    fontweight="bold", ha="right", va="bottom", zorder=9),
        ]

        # The words of the chart section (the question and footer are separate layers).
        self.subtitle = [px_text(fig, LEFT, SMALL_TOP, "Coastal waters of Britain and Ireland", SMALL_SIZE, TEXT2)]
        self.counter = [px_text(fig, LEFT, MAIN_TOP, str(r.year), MAIN_SIZE, RED, "bold"),
                        px_text(fig, LEFT, DATE_TOP, "", SMALL_SIZE, TEXT)]
        warmer = [int(y) for y in r.annual.sort_values(ascending=False).index[:r.year_rank - 1]]
        note = f"Only {warmer[0]} was warmer" if len(warmer) == 1 else f"{len(warmer)} years were warmer"
        self.rank = [px_text(fig, LEFT, MAIN_TOP, f"{r.year_rank}{yr.ordinal_suffix(r.year_rank)} warmest", MAIN_SIZE, TEXT, "bold"),
                     px_text(fig, LEFT, MAIN_TOP + MAIN_STEP, f"in {len(r.years)} years.", MAIN_SIZE, TEXT, "bold"),
                     px_text(fig, LEFT, SMALL_TOP, note, SMALL_SIZE, RED, "bold")]
        self.check_layout()

    def check_layout(self) -> None:
        renderer = self.fig.canvas.get_renderer()
        for artist in [*self.subtitle, *self.counter, *self.rank] + list(self.fig.texts):
            box = artist.get_window_extent(renderer)
            if artist.get_text() and (box.x1 > SAFE_RIGHT or H - box.y0 > SAFE_BOTTOM or H - box.y1 < SAFE_TOP):
                raise ValueError(f"{artist.get_text()!r} runs into an area Instagram covers")
        box = self.july_label[1].get_window_extent(renderer)
        (x0, y0), (x1, _) = self.ax.transData.inverted().transform([(box.x0, box.y0), (box.x1, box.y1)])
        if np.nanmax(self.r.current[max(int(x0), 0):int(np.ceil(x1)) + 1]) >= y0:
            raise ValueError("The July label covers the line")

    def position(self, frame: int) -> float:
        """How far through the year the line has drawn, in days: a steady speed from 1 January to 31 December."""
        return 364 * min(max((frame - DRAW_START) / (DRAW_END - DRAW_START), 0.0), 1.0)

    def draw(self, frame: int) -> None:
        r = self.r
        u = self.position(frame)
        whole = int(np.floor(u))
        head_y = float(np.interp(u, np.arange(365), r.current))
        drawing = frame > DRAW_START
        x = np.append(np.arange(whole + 1), u) if drawing else np.array([])
        y = np.append(r.current[: whole + 1], head_y) if drawing else np.array([])
        self.line.set_data(x, y)
        self.glow.set_data(x, y)
        if self.fill is not None:
            self.fill.remove()
            self.fill = None
        if drawing:
            mean = np.interp(x, np.arange(365), r.mean)
            self.fill = self.ax.fill_between(x, mean, y, where=y > mean, interpolate=True, color=RED, alpha=0.3,
                                             linewidth=0, zorder=4.5)
        self.head.set_offsets([[u, head_y]])

        if self.land is not None:
            self.land.set_alpha(smoothstep((frame - LAND_IN[0]) / (LAND_IN[1] - LAND_IN[0])))
        fade = smoothstep((frame - OLD_FADE_START) / 18)
        for line in self.past:
            line.set_alpha(0.28 - 0.14 * fade)

        day = date(2001, 1, 1) + timedelta(days=whole)
        self.counter[1].set_text(f"{day.day} {yr.MONTHS[day.month - 1]}   {r.current[whole]:.1f}°C")
        for artists, window in ((self.subtitle, SUBTITLE), (self.counter, COUNTER), (self.rank, RANK), (self.july_label, JULY)):
            a = window_alpha(frame, window)
            for artist in artists:
                artist.set_alpha(a)
                artist.set_visible(a > 0)

    def save(self, path: Path) -> None:
        self.fig.savefig(path, facecolor=self.fig.get_facecolor())


def save_layer(path: Path, draw) -> None:
    fig = new_figure(transparent=True)
    draw(fig)
    fig.savefig(path, transparent=True)
    plt.close(fig)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--year", type=int, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--series", type=Path, default=yr.plot.DAILY_SERIES_FILE)
    parser.add_argument("--only", help="comma-separated video frames to render, for checking")
    args = parser.parse_args()

    review = yr.Review(yr.plot.load_daily_series(args.series), args.year)
    check_facts(review)
    out = args.out
    (out / "chart").mkdir(parents=True, exist_ok=True)
    (out / "layers").mkdir(parents=True, exist_ok=True)

    save_layer(out / "layers" / "question.png", draw_question)
    save_layer(out / "layers" / "question-cover.png", lambda fig: draw_question(fig, COVER_QUESTION_TOP))
    for part in ("base", "line2", "line2-red"):
        save_layer(out / "layers" / f"footer{'' if part == 'base' else '-' + part}.png", lambda fig, p=part: draw_footer(fig, p))

    chart = Chart(review)
    frames = [int(f) for f in args.only.split(",")] if args.only else range(CHART_IN[0], TOTAL)
    for frame in frames:
        chart.draw(frame)
        chart.save(out / "chart" / f"{frame:04d}.png")
    (out / "timeline.json").write_text(json.dumps({
        "fps": FPS, "total": TOTAL, "width": W, "height": H, "fade": FADE,
        "deepen": DEEPEN, "chart_in": CHART_IN, "clip_end": CLIP_END,
        "question_end": QUESTION[1], "footer_red_start": FOOTER_RED_START,
        "background": BACKGROUND,
    }, indent=2))
    print(f"July label: frames {JULY[0]}-{JULY[1]}, from day {chart.position(JULY[0]):.0f} "
          f"(peak on day {chart.peak_day}); {len(frames)} chart frames and layers written to {out}")


if __name__ == "__main__":
    main()
