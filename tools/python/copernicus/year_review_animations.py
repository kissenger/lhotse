"""Animated versions of the year-in-review slides, rendered frame by frame.

Each animation tells its slide's story as a change of state rather than a
plain left-to-right reveal:
  01-cover            the year stripes flicker in at random, left to right, with the
                      coastline; the marked years settle last, then the rank rolls in
  02-seasonal         every year since the record began sweeps in, coloured by
                      its warmth, then this year races through leaving sparks
                      on record-warm days
  03-daily-departure  the year as a calendar grid, whose days fly into place
                      as the departure bars
  04-stripes          the year stripes flicker in at random, as on the cover, then
                      shrink into the yearly bars and the trend line
  05-heatmap          the month grid fills in a diagonal wave, then every
                      month sorts itself into decades, above or below a line
                      for the 1982-2011 average

Used by year_review.py --frames.
"""

from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
from matplotlib import pyplot as plt
from matplotlib.colors import LinearSegmentedColormap, to_rgb
from matplotlib.patches import Rectangle
from matplotlib.path import Path as MplPath

if TYPE_CHECKING:
    from year_review import Review

# year_review imports this module lazily, so its names are bound at call time.
import year_review as yr

FPS = 30
HOLD = int(2.5 * FPS)
# Each animation stops for this long after its first part, so viewers can take in what it shows
# before it changes into the next view.
PAUSE = FPS


# --- Motion helpers -----------------------------------------------------------------

def clamp(t: float) -> float:
    return 0.0 if t < 0 else 1.0 if t > 1 else t


def ease_in_out(t: float) -> float:
    t = clamp(t)
    return 4 * t ** 3 if t < 0.5 else 1 - (-2 * t + 2) ** 3 / 2


def ease_out(t: float) -> float:
    return 1 - (1 - clamp(t)) ** 3


def ease_out_back(t: float) -> float:
    t = clamp(t)
    c1 = 1.70158
    return 1 + (c1 + 1) * (t - 1) ** 3 + c1 * (t - 1) ** 2


def progress(frame: float, start: float, duration: float) -> float:
    return clamp((frame - start) / duration)


def mix(a: str, b: str, t: float) -> tuple[float, float, float]:
    ca, cb = np.array(to_rgb(a)), np.array(to_rgb(b))
    return tuple(ca + (cb - ca) * clamp(t))


def lerp_rect(a: tuple[float, float, float, float], b: tuple[float, float, float, float], t: float):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


def pixel_axes(fig: plt.Figure) -> plt.Axes:
    """An invisible axes over the whole figure, in pixels from the top left."""
    ax = fig.add_axes([0, 0, 1, 1], zorder=0)
    ax.set_xlim(0, yr.W)
    ax.set_ylim(yr.H, 0)
    ax.axis("off")
    ax.patch.set_alpha(0)
    return ax


def set_rect(patch: Rectangle, rect: tuple[float, float, float, float]) -> None:
    x, y, w, h = rect
    patch.set_xy((x, y))
    patch.set_width(max(w, 0))
    patch.set_height(max(h, 0))


def scaled(rect: tuple[float, float, float, float], scale: float) -> tuple[float, float, float, float]:
    x, y, w, h = rect
    return (x + w * (1 - scale) / 2, y + h * (1 - scale) / 2, w * scale, h * scale)


class Animation:
    total = 0

    def draw(self, frame: int) -> None:
        raise NotImplementedError


# --- 01 Cover: the stripes flicker in ------------------------------------------------------------------

class CoverStripes(Animation):
    """Opens on the question and the finished stripes, without the stat (Instagram's grid thumbnail, which
    keeps the answer back); then the band clears. The stripes flicker in at random, drifting left to right, with the coastline
    building up over them; the marked years (this one and any warmer) flicker longest and settle last,
    each marker popping up as its stripe settles. Then the answer: the rank rolls down from the number of
    years to its value as it rises into place, and its three lines slide in. About 3 s to the reveal."""
    FLICKER = 20  # frames of colour flicker before an ordinary stripe settles (about 10 colour changes)
    FLICKER_STEP = 2  # frames per flicker colour
    INTRO = FPS // 2
    # Frames after the intro: ordinary stripes start over SPREAD frames (plus up to JITTER) and so settle by
    # about 62; the marked stripes settle at MARKED_SETTLE, then every MARKED_STEP frames.
    SPREAD, JITTER = 30, 12
    MARKED_SETTLE, MARKED_STEP = 70, 6
    ROLL = 22  # frames for the rank to roll down and rise into place
    LINE_STEP, LINE_SLIDE = 6, 12

    def __init__(self, review: Review) -> None:
        self.cover = c = yr.Cover(review)
        self.fig = c.fig
        n = len(c.stripes)
        rng = np.random.default_rng(11)
        self.starts = np.arange(n) / n * self.SPREAD + rng.uniform(0, self.JITTER, n)
        self.settles = self.starts + self.FLICKER
        for k, i in enumerate(c.marked_indices):
            self.settles[i] = self.MARKED_SETTLE + k * self.MARKED_STEP
        self.flicker = rng.integers(0, n, n)
        self.last_settle = float(self.settles.max())
        self.reveal = self.last_settle + 2
        self.lines_at = self.reveal + self.ROLL - 6
        self.end = self.lines_at + len(c.stat_lines) * self.LINE_STEP + self.LINE_SLIDE
        self.total = self.INTRO + int(self.end) + 12
        self.years = len(c.colours)
        self.number_pos = c.number.get_position()
        self.suffix_y = c.suffix.get_position()[1]
        self.line_pos = [line.get_position() for line in c.stat_lines]
        # Each stripe's rectangle in figure coordinates, for revealing the coastline stripe by stripe.
        bottom = 1 - (yr.Cover.BAND_TOP + yr.Cover.BAND_HEIGHT) / yr.H
        top = 1 - yr.Cover.BAND_TOP / yr.H
        self.stripe_rects = [(i / n, bottom, (i + 1.02) / n, top) for i in range(n)]

    def draw(self, frame: int) -> None:
        c = self.cover
        colours, n = c.colours, len(c.colours)
        # The intro (the grid thumbnail) shows the finished stripes but keeps the answer back: no stat, no
        # markers. Afterwards the band starts empty too.
        intro = frame < self.INTRO
        frame = self.end + 100 if intro else frame - self.INTRO
        shown = []
        for i, stripe in enumerate(c.stripes):
            age = frame - self.starts[i]
            stripe.set_visible(age >= 0)
            if age < 0:
                continue
            shown.append(i)
            flicker_colour = colours[(self.flicker[i] + int(age) // self.FLICKER_STEP) % n]
            stripe.set_facecolor(colours[i] if frame >= self.settles[i] else flicker_colour)
        if c.outline is not None:
            c.outline.set_visible(bool(shown))
            if shown:
                vertices, codes = [], []
                for i in shown:
                    x0, y0, x1, y1 = self.stripe_rects[i]
                    vertices += [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
                    codes += [MplPath.MOVETO, MplPath.LINETO, MplPath.LINETO, MplPath.LINETO, MplPath.CLOSEPOLY]
                c.outline.set_clip_path(MplPath(vertices, codes), transform=self.fig.transFigure)

        if intro:
            frame = -1  # the answer and its markers have not started
        # The markers pop up from their tips as their stripes settle; the year labels fade in with them.
        for (marker, cx), i in zip(c.markers, c.marked_indices):
            grow = ease_out_back(progress(frame, self.settles[i], 8))
            marker.set_visible(grow > 0)
            marker.set_xy(c.marker_points(cx, max(grow, 0.01)))
        c.marked_label.set_alpha(ease_out(progress(frame, self.settles[c.marked_indices[0]], 10)))
        c.first_label.set_alpha(ease_out(progress(frame, self.last_settle, 12)))

        # The rank rolls down from the number of years to its value while it rises and fades in.
        roll = progress(frame, self.reveal, self.ROLL)
        rank = int(round(self.years - (self.years - c.rank) * ease_out(roll)))
        rise = (1 - ease_out(roll)) * 40 / yr.H
        alpha = ease_out(progress(frame, self.reveal, 8))
        c.number.set_text(str(rank))
        c.number.set_position((self.number_pos[0], self.number_pos[1] - rise))
        c.suffix.set_text(yr.ordinal_suffix(rank))
        c.suffix.set_position((c.suffix_x() / yr.W, self.suffix_y - rise))
        for artist in (c.number, c.suffix):
            artist.set_alpha(alpha)
        # Then its lines slide in from the right, one after another.
        for k, (line, (x, y)) in enumerate(zip(c.stat_lines, self.line_pos)):
            slide = ease_out(progress(frame, self.lines_at + k * self.LINE_STEP, self.LINE_SLIDE))
            line.set_alpha(slide)
            line.set_position((x + (1 - slide) * 40 / yr.W, y))


# --- 02 Seasonal: every year, then this one ------------------------------------------------

YEAR_RAMP = LinearSegmentedColormap.from_list("years", [yr.COOL[1], "#9aa6b1", yr.WARM[2]])


class SeasonalSweep(Animation):
    FRAMES_PER_YEAR = 3
    DAYS_PER_FRAME = 2

    def __init__(self, review: Review) -> None:
        r = review
        self.r = r
        self.fig = yr.new_figure()
        yr.header(self.fig, r, f"Every year since {r.years[0]},\nthen {r.year}",
                  f"Each thin line is a year, from blue (cooler) to red\n(warmer). Then {r.year}, day by day.")
        ax = yr.axes(self.fig, 120, 380, 888, 700)
        x = np.arange(365)
        ax.fill_between(x, r.low, r.high, color=yr.BAND, linewidth=0, alpha=0.7, zorder=1)
        ax.plot(x, r.mean, color=yr.NAVY, linewidth=2, linestyle=(0, (5, 4)), zorder=2)
        self.history = r.history
        anomalies = r.annual.reindex(self.history).to_numpy()
        span = max(0.3, float(np.nanmax(np.abs(anomalies))))
        self.colours = [YEAR_RAMP(0.5 + 0.5 * a / span) for a in anomalies]
        self.past = [ax.plot([], [], color=c, linewidth=2.5, zorder=3)[0] for c in self.colours]
        self.glow = ax.plot([], [], color=yr.CURRENT, linewidth=12, alpha=0.18, solid_capstyle="round", zorder=4)[0]
        self.line = ax.plot([], [], color=yr.CURRENT, linewidth=4, solid_joinstyle="round", zorder=5)[0]
        self.head = ax.scatter([], [], s=220, color=yr.CURRENT, edgecolor="white", linewidth=3, zorder=7, clip_on=False)
        self.record_days = np.flatnonzero(r.record)
        self.sparks = ax.scatter(self.record_days, r.current[self.record_days] + 0.45, s=np.zeros(len(self.record_days)),
                                 marker="*", color="#7a1517", linewidth=0, zorder=6)
        values = np.concatenate([r.by_year[self.history].to_numpy().ravel(), r.current, r.low, r.high])
        lo, hi = np.floor(np.nanmin(values)) - 0.5, np.ceil(np.nanmax(values)) + 0.8
        ax.set_ylim(lo, hi)
        ticks = np.arange(np.ceil(lo), np.floor(hi) + 1, 2)
        ax.set_yticks(ticks, [f"{t:g}°" for t in ticks])
        yr.month_axis(ax)
        self.big = yr.text(self.fig, 1008, 392, "", 64, yr.INK2, "bold", ha="right")
        self.small = yr.text(self.fig, 1008, 468, "", 26, yr.INK, ha="right")
        yr.text(self.fig, 120, 1140, f"★ record warm for the date ({int(r.record.sum())} days in {r.year})", 22, yr.INK2, va="center")
        yr.footer(self.fig, 2, yr.PAGES)
        self.sweep_end = len(self.history) * self.FRAMES_PER_YEAR
        self.race_start = self.sweep_end + PAUSE
        self.race_frames = r.last_index // self.DAYS_PER_FRAME + 1
        self.total = self.race_start + self.race_frames + 12

    def draw(self, frame: int) -> None:
        r = self.r
        days = np.arange(365)
        for k, (year, line) in enumerate(zip(self.history, self.past)):
            start = k * self.FRAMES_PER_YEAR
            if frame < start:
                line.set_data([], [])
                continue
            shown = int(365 * clamp((frame - start + 1) / self.FRAMES_PER_YEAR))
            line.set_data(days[:shown], r.by_year[year].to_numpy()[:shown])
            settled = frame >= start + self.FRAMES_PER_YEAR + 4
            line.set_linewidth(1.2 if settled else 2.5)
            line.set_alpha(0.45 if settled else 1.0)
        if frame < self.sweep_end:
            self.big.set_text(str(self.history[min(frame // self.FRAMES_PER_YEAR, len(self.history) - 1)]))
            self.small.set_text("")
            return
        if frame < self.race_start:
            self.big.set_text(f"{self.history[0]}–{self.history[-1]}")
            return
        upto = min(r.last_index, (frame - self.race_start) * self.DAYS_PER_FRAME)
        x = days[: upto + 1]
        y = r.current[: upto + 1]
        self.line.set_data(x, y)
        self.glow.set_data(x, y)
        if np.isfinite(r.current[upto]):
            self.head.set_offsets([[upto, r.current[upto]]])
        reached = self.record_days <= upto
        pop = np.clip((upto - self.record_days) / (3 * self.DAYS_PER_FRAME), 0, 1)
        self.sparks.set_sizes(np.where(reached, 26 + 150 * (1 - pop) ** 2, 0))
        day = date(2001, 1, 1) + timedelta(days=int(upto))
        self.big.set_text(str(r.year))
        self.big.set_color(yr.CURRENT)
        self.small.set_text(f"{day.day} {yr.MONTHS[day.month - 1]}  {r.current[upto]:.1f}°C   ★ {int(reached.sum())}")


# --- 03 Departure: calendar into chart --------------------------------------------------------

class CalendarToBars(Animation):
    LEFT, RIGHT, TOP, BOTTOM = 120, 1008, 430, 990
    # The calendar fills in by about frame 30, then holds for PAUSE before the days fly into place.
    FLY = 30 + PAUSE

    def __init__(self, review: Review) -> None:
        r = review
        self.r = r
        self.fig = yr.new_figure()
        above, n = r.chart["daysAboveNormal"], r.chart["daysWithData"]
        yr.header(self.fig, r, f"{above} of {n} days\nwarmer than normal",
                  f"Every day of {r.year}, first as a calendar, then as\nits difference from the 1982–2011 average")
        ax = pixel_axes(self.fig)
        self.ax = ax
        values = r.anomaly
        self.top_v = max(2.0, float(np.nanmax(values)) + 0.3)
        self.bottom_v = min(-0.5, float(np.nanmin(values)) - 0.2)
        self.days = [i for i in range(365) if np.isfinite(values[i])]
        first_weekday = date(r.year, 1, 1).weekday()
        pitch, cell = 16, 13
        grid_left = self.LEFT + (888 - 53 * pitch) / 2
        grid_top = 640
        bw = (self.RIGHT - self.LEFT) / 365
        self.cells = []
        for i in self.days:
            a = values[i]
            column, row = divmod(i + first_weekday, 7)
            calendar = (grid_left + column * pitch, grid_top + row * pitch, cell, cell)
            top = self.y(max(a, 0))
            bar = (self.LEFT + i * bw + 0.4, top, bw - 0.8, abs(self.y(a) - self.y(0)))
            patch = ax.add_patch(Rectangle(calendar[:2], 0, 0, linewidth=0, zorder=3))
            self.cells.append({
                "i": i, "a": a, "calendar": calendar, "bar": bar, "patch": patch,
                "from": yr.anomaly_colour(a, (0.15, 0.5, 1.0, 1.5)),
                "to": yr.WARM[2] if a >= 0 else yr.COOL[1],
                "pop": column * 0.45,
                "fly": self.FLY + (i / 365) * 70,
            })
        self.calendar_label = ax.text(grid_left, grid_top - 18, f"{r.year}", fontsize=24 * 0.72, color=yr.INK2, fontweight="bold")
        self.axis_artists = []
        for t in [v for v in np.arange(-1.0, self.top_v, 0.5) if self.bottom_v <= v <= self.top_v]:
            self.axis_artists.append(ax.plot([self.LEFT, self.RIGHT], [self.y(t)] * 2, color="#9aa6b1" if t == 0 else yr.GRID, linewidth=1.2 if t == 0 else 1, zorder=1)[0])
            self.axis_artists.append(ax.text(self.LEFT - 10, self.y(t), f"{t:+.1f}°" if t else "0°", fontsize=20 * 0.72, color=yr.INK2, ha="right", va="center"))
        for m in range(12):
            x0 = self.LEFT + yr.MONTH_STARTS[m] * bw
            self.axis_artists.append(ax.plot([x0, x0], [self.TOP, self.BOTTOM], color=yr.GRID, linewidth=1, zorder=1)[0])
            self.axis_artists.append(ax.text(self.LEFT + (yr.MONTH_STARTS[m] + yr.MONTH_STARTS[m + 1]) / 2 * bw, self.BOTTOM + 24,
                                             yr.MONTHS[m][0], fontsize=20 * 0.72, color=yr.INK2, ha="center", va="center"))
        self.record_marks = [(c["fly"] + 30, ax.add_patch(Rectangle((c["bar"][0], 398), c["bar"][2], 22, color="#7a1517", linewidth=0, alpha=0)))
                             for c in self.cells if r.record[c["i"]]]
        self.record_label = ax.text(self.LEFT, 384, f"Record warm for the date ({int(r.record.sum())} days)", fontsize=20 * 0.72, color=yr.INK2, va="bottom")
        self.counter = yr.text(self.fig, 1008, 445, "", 30, yr.INK, "bold", ha="right")
        self.chips = []
        width = 888 / 12
        for m in range(12):
            x0 = 120 + m * width
            value = r.monthly.loc[r.year].get(m + 1, np.nan)
            chip = ax.add_patch(Rectangle((x0 + 4, 1052), width - 8, 10, linewidth=0, color=yr.anomaly_colour(value, (0.15, 0.5, 1.0, 1.5)), alpha=0))
            name = ax.text(x0 + 4, 1072, yr.MONTHS[m], fontsize=18 * 0.72, color=yr.INK2, va="top", alpha=0)
            number = ax.text(x0 + 4, 1098, f"{value:+.1f}°", fontsize=24 * 0.72, color=yr.INK, fontweight="bold", va="top", alpha=0)
            last_day_fly = self.FLY + ((yr.MONTH_STARTS[m + 1] - 1) / 365) * 70 + 30
            self.chips.append((last_day_fly, chip, name, number))
        yr.footer(self.fig, 3, yr.PAGES)
        self.total = self.FLY + 135

    def y(self, value: float) -> float:
        return self.TOP + (self.top_v - value) / (self.top_v - self.bottom_v) * (self.BOTTOM - self.TOP)

    def draw(self, frame: int) -> None:
        landed_warm = 0
        for c in self.cells:
            fly = ease_in_out(progress(frame, c["fly"], 30))
            if fly <= 0:
                set_rect(c["patch"], scaled(c["calendar"], ease_out_back(progress(frame, c["pop"], 6))))
                c["patch"].set_facecolor(c["from"])
            else:
                set_rect(c["patch"], lerp_rect(c["calendar"], c["bar"], fly))
                c["patch"].set_facecolor(mix(c["from"], c["to"], fly))
            if fly >= 1 and c["a"] > 0:
                landed_warm += 1
        fade = ease_out(progress(frame, self.FLY + 55, 30))
        for artist in self.axis_artists:
            artist.set_alpha(fade)
        self.record_label.set_alpha(fade)
        self.calendar_label.set_alpha(1 - ease_out(progress(frame, self.FLY, 15)))
        for start, mark in self.record_marks:
            mark.set_alpha(ease_out(progress(frame, start, 6)))
        for start, chip, name, number in self.chips:
            alpha = ease_out(progress(frame, start, 8))
            for artist in (chip, name, number):
                artist.set_alpha(alpha)
        self.counter.set_text(f"{landed_warm} days above normal" if frame >= self.FLY else "")


# --- 04 Stripes: stripes become bars --------------------------------------------------------------

class StripesToBars(Animation):
    """The year stripes flicker in at random on a blank page, as on the cover; after PAUSE each
    stripe shrinks into its year's bar, then the axis and trend line come in."""
    FLICKER, FLICKER_STEP = CoverStripes.FLICKER, CoverStripes.FLICKER_STEP
    LABEL_FADE = 15

    def __init__(self, review: Review) -> None:
        r = review
        self.r = r
        self.fig = yr.new_figure()
        yr.header(self.fig, r, f"{len(r.years)} years in\none strip",
                  f"Each year's average difference from 1982–2011,\nas a stripe, then as a bar ({r.year} {r.to_date})")
        ax = pixel_axes(self.fig)
        self.values = r.annual.to_numpy()
        n = len(self.values)
        # The bars fill from under the trend label (y=510) to just above the footer (which starts at y=1208).
        warmest = max(0.9, float(np.nanmax(self.values)) + 0.1)
        coldest = max(0.4, abs(float(np.nanmin(self.values))) + 0.05)
        self.scale = (1170 - 510) / (warmest + coldest)
        self.zero = 510 + warmest * self.scale
        rng = np.random.default_rng(11)
        self.starts = np.arange(n) * 2.0 + rng.uniform(0, 40, n)
        self.flicker = rng.integers(0, n, n)
        self.settled_at = float(self.starts.max()) + self.FLICKER
        self.morph_at = self.settled_at + PAUSE
        slot = 888 / n
        stripe_w = 936 / n
        self.stripe_colours = [yr.anomaly_colour(v, yr.Stripes.EDGES) for v in self.values]
        self.bars = []
        for i, v in enumerate(self.values):
            stripe_colour = self.stripe_colours[i]
            bar_colour = stripe_colour if abs(v) >= yr.Stripes.EDGES[0] else "#c3cbd2"
            bar = (120 + i * slot + slot * 0.14, self.zero - max(v, 0) * self.scale, slot * 0.72, abs(v) * self.scale)
            stripe = (72 + i * stripe_w, 380, stripe_w + 0.6, 600)
            patch = ax.add_patch(Rectangle(stripe[:2], stripe[2], stripe[3], linewidth=0, color=stripe_colour, zorder=3, visible=False))
            self.bars.append({"v": v, "bar": bar, "stripe": stripe, "patch": patch, "from": stripe_colour, "to": bar_colour,
                              "morph": self.morph_at + abs(i - n / 2) * 0.6})
        self.axis = [ax.plot([120, 1008], [self.zero] * 2, color="#9aa6b1", linewidth=1.2, zorder=1)[0]]
        for t in (-0.4, 0.4, 0.8):
            yy = self.zero - t * self.scale
            self.axis.append(ax.plot([120, 1008], [yy, yy], color=yr.GRID, linewidth=1, zorder=1)[0])
            self.axis.append(ax.text(110, yy, f"{t:+.1f}°", fontsize=20 * 0.72, color=yr.INK2, ha="right", va="center"))
        self.axis.append(ax.text(110, self.zero, "0°", fontsize=20 * 0.72, color=yr.INK2, ha="right", va="center"))
        years = np.arange(n)
        slope, intercept = np.polyfit(years, self.values, 1)
        self.trend_x = 120 + years * slot + slot / 2
        self.trend_y = self.zero - (intercept + slope * years) * self.scale
        self.trend = ax.plot([], [], color=yr.INK, linewidth=2.5, linestyle=(0, (6, 4)), zorder=4)[0]
        self.trend_label = ax.text(120, 470, f"Trend {r.trend_per_decade:+.2f}°C per decade", fontsize=26 * 0.72, color=yr.INK, alpha=0)
        self.year_labels = [ax.text(72, 1006, str(r.years[0]), fontsize=22 * 0.72, color=yr.INK2, va="top", alpha=0),
                            ax.text(1008, 1006, str(r.year), fontsize=22 * 0.72, color=yr.INK2, va="top", ha="right", alpha=0)]
        yr.footer(self.fig, 4, yr.PAGES)
        # Morphs end about 50 frames after morph_at; the trend draws over 22 and its label fades in over 10.
        self.axis_at = self.morph_at + 30
        self.trend_at = self.morph_at + 50
        self.total = int(self.trend_at) + 22 + 10 + 20

    def draw(self, frame: int) -> None:
        n = len(self.bars)
        for i, b in enumerate(self.bars):
            age = frame - self.starts[i]
            b["patch"].set_visible(age >= 0)
            if age < 0:
                continue
            morph = ease_in_out(progress(frame, b["morph"], 36))
            if morph <= 0:
                set_rect(b["patch"], b["stripe"])
                settled = age >= self.FLICKER
                flicker = self.stripe_colours[(self.flicker[i] + int(age) // self.FLICKER_STEP) % n]
                b["patch"].set_facecolor(b["from"] if settled else flicker)
            else:
                set_rect(b["patch"], lerp_rect(b["stripe"], b["bar"], morph))
                b["patch"].set_facecolor(mix(b["from"], b["to"], morph))
        labels = ease_out(progress(frame, self.settled_at, self.LABEL_FADE)) * (1 - ease_out(progress(frame, self.morph_at, 10)))
        for label in self.year_labels:
            label.set_alpha(labels)
        fade_in = ease_out(progress(frame, self.axis_at, 15))
        for artist in self.axis:
            artist.set_alpha(fade_in)
        draw_trend = ease_in_out(progress(frame, self.trend_at, 22))
        if draw_trend > 0:
            k = max(2, int(len(self.trend_x) * draw_trend))
            self.trend.set_data(self.trend_x[:k], self.trend_y[:k])
        self.trend_label.set_alpha(ease_out(progress(frame, self.trend_at + 22, 10)))


# --- 05 Heatmap: sort into decades ------------------------------------------------------------------

class SortIntoDecades(Animation):
    """The month grid fills in, then every month flies into its decade's column: months warmer than the
    1982-2011 average stack up above a line for that average, colder ones hang below it, so the
    shift from below to above reads at a glance. A caption then spells out the first and last decade."""
    LEFT, TOP, WIDTH, HEIGHT = 150, 364, 858, 786
    # The grid has filled by about frame 61; the months sort into decades after PAUSE.
    FLY = 61 + PAUSE
    # The sorted columns fit between the caption (and the percentages over the columns) and the decade labels.
    STACK_TOP, STACK_BOTTOM = 510, 1130

    def __init__(self, review: Review) -> None:
        r = review
        self.r = r
        self.fig = yr.new_figure()
        yr.header(self.fig, r, "Warm months have\nbecome the norm",
                  "Every month since 1982, then sorted by decade into\nwarmer (above) or colder (below) than average")
        ax = pixel_axes(self.fig)
        n_years = len(r.years)
        px, py = self.WIDTH / 12, self.HEIGHT / n_years
        groups = []
        for label, years in self.decades(r.years):
            members = []
            for year in years:
                i = r.years.index(year)
                for m in range(12):
                    value = r.monthly.iloc[i].get(m + 1, np.nan)
                    if np.isfinite(value):
                        members.append((value, i, m))
            # Nearest the line first: the mildest warm months at the bottom of the warm stack, and so on out.
            above = sorted(v for v in members if v[0] > 0)
            below = sorted((v for v in members if v[0] <= 0), reverse=True)
            groups.append((label, above, below))
        block_cols, cell_w, pitch_x = 6, 22, 24
        rows = lambda count: int(np.ceil(count / block_cols))
        max_above = max(rows(len(a)) for _, a, _ in groups)
        max_below = max(rows(len(b)) for _, _, b in groups)
        pitch_y = min(20.0, (self.STACK_BOTTOM - self.STACK_TOP) / max(1, max_above + max_below))
        cell_h = pitch_y - 3
        line_y = self.STACK_TOP + max_above * pitch_y
        gap = (self.WIDTH - len(groups) * block_cols * pitch_x) / (len(groups) - 1)
        rng = np.random.default_rng(7)
        self.cells = []
        self.labels = []
        shares = []
        for g, (label, above, below) in enumerate(groups):
            block_left = self.LEFT + g * (block_cols * pitch_x + gap)
            placed = [(v, i, m, block_left + (k % block_cols) * pitch_x, line_y - (k // block_cols + 1) * pitch_y)
                      for k, (v, i, m) in enumerate(above)]
            placed += [(v, i, m, block_left + (k % block_cols) * pitch_x, line_y + 3 + (k // block_cols) * pitch_y)
                       for k, (v, i, m) in enumerate(below)]
            for value, i, m, x, y in placed:
                grid = (self.LEFT + m * px + px * 0.06, self.TOP + i * py + py * 0.08, px * 0.88, py * 0.84)
                patch = ax.add_patch(Rectangle(grid[:2], 0, 0, linewidth=0, color=yr.anomaly_colour(value, yr.Heatmap.EDGES), zorder=3))
                self.cells.append({"grid": grid, "sorted": (x, y, cell_w, cell_h), "patch": patch,
                                   "pop": i * 0.9 + m * 1.2, "fly": self.FLY + rng.random() * 34})
            share = 100 * len(above) / max(1, len(above) + len(below))
            shares.append((label, share))
            centre = block_left + block_cols * pitch_x / 2
            self.labels.append(ax.text(centre, line_y + max_below * pitch_y + 16, label, fontsize=22 * 0.72, color=yr.INK2,
                                       ha="center", va="top", alpha=0))
            self.labels.append(ax.text(centre, line_y - rows(len(above)) * pitch_y - 10, f"{share:.0f}%", fontsize=34 * 0.72,
                                       color=yr.INK, fontweight="bold", ha="center", va="bottom", alpha=0))
        # The average line and its side labels come in as the months fly, so the sort has something to sort against.
        self.line_artists = [
            ax.plot([72, 1008], [line_y + 1.5] * 2, color=yr.NAVY, linewidth=2, linestyle=(0, (5, 4)), zorder=4)[0],
            ax.text(72, line_y - 8, "Warmer", fontsize=18 * 0.72, color=yr.WARM[2], fontweight="bold", va="bottom"),
            ax.text(72, line_y + 10, "Colder", fontsize=18 * 0.72, color=yr.COOL[1], fontweight="bold", va="top"),
        ]
        (first, first_share), (last, last_share) = shares[0], shares[-1]
        self.labels.append(ax.text(72, 360, "Months above the line were warmer than the 1982–2011 average",
                                   fontsize=24 * 0.72, color=yr.INK2, va="top", alpha=0))
        self.labels.append(ax.text(72, 398, f"{first_share:.0f}% of months in {first}; {last_share:.0f}% in {last}",
                                   fontsize=32 * 0.72, color=yr.INK, fontweight="bold", va="top", alpha=0))

        self.grid_labels = []
        for m in range(12):
            self.grid_labels.append(ax.text(self.LEFT + (m + 0.5) * px, self.TOP - 12, yr.MONTHS[m][0], fontsize=18 * 0.72,
                                            color=yr.INK2, ha="center", va="bottom"))
        for i, year in enumerate(r.years):
            if (year % 5 == 0 and r.year - year > 2) or year == r.year:
                self.grid_labels.append(ax.text(self.LEFT - 10, self.TOP + (i + 0.5) * py, str(year), fontsize=18 * 0.72,
                                                color=yr.INK2, ha="right", va="center"))
        yr.footer(self.fig, 5, yr.PAGES)
        # Longer than the other slides: the caption at the end needs reading time.
        self.total = self.FLY + 140

    @staticmethod
    def decades(years: list[int]) -> list[tuple[str, list[int]]]:
        groups: dict[int, list[int]] = {}
        for year in years:
            groups.setdefault(year // 10 * 10, []).append(year)
        out = []
        for start, members in groups.items():
            full = members[0] == start and members[-1] == start + 9
            out.append((f"{start}s" if full else f"{members[0]}–{str(members[-1])[2:]}", members))
        return out

    def draw(self, frame: int) -> None:
        for c in self.cells:
            fly = ease_in_out(progress(frame, c["fly"], 46))
            if fly <= 0:
                set_rect(c["patch"], scaled(c["grid"], ease_out_back(progress(frame, c["pop"], 8))))
            else:
                set_rect(c["patch"], lerp_rect(c["grid"], c["sorted"], fly))
        fade = 1 - ease_out(progress(frame, self.FLY - 2, 14))
        for label in self.grid_labels:
            label.set_alpha(fade)
        for artist in self.line_artists:
            artist.set_alpha(ease_out(progress(frame, self.FLY + 10, 14)))
        appear = ease_out(progress(frame, self.FLY + 75, 14))
        for label in self.labels:
            label.set_alpha(appear)


ANIMATIONS = [
    ("01-cover", CoverStripes),
    ("02-seasonal", SeasonalSweep),
    ("03-daily-departure", CalendarToBars),
    ("04-stripes", StripesToBars),
    ("05-heatmap", SortIntoDecades),
]


def render(animation: Animation, folder: Path) -> int:
    folder.mkdir(parents=True, exist_ok=True)
    for frame in range(animation.total):
        animation.draw(frame)
        animation.fig.savefig(folder / f"{frame:04d}.png", facecolor=animation.fig.get_facecolor())
    last = folder / f"{animation.total - 1:04d}.png"
    for extra in range(HOLD):
        (folder / f"{animation.total + extra:04d}.png").write_bytes(last.read_bytes())
    return animation.total + HOLD
