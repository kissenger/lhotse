"""Animated versions of the year-in-review slides, rendered frame by frame.

Each animation tells its slide's story as a change of state rather than a
plain left-to-right reveal:
  02-seasonal         every year since the record began sweeps in, coloured by
                      its warmth, then this year races through leaving sparks
                      on record-warm days
  03-daily-departure  the year as a calendar grid, whose days fly into place
                      as the departure bars
  04-stripes          the yearly bars spring up, then stretch and fuse into
                      the warming stripes
  05-heatmap          the month grid fills in a diagonal wave, then every
                      month sorts itself, coldest to warmest, into decades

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

if TYPE_CHECKING:
    from year_review import Review

# year_review imports this module lazily, so its names are bound at call time.
import year_review as yr

FPS = 30
HOLD = int(2.5 * FPS)
# Each animation stops for this long after its first part, so viewers can take in what it shows
# before it changes into the next view.
PAUSE = 2 * FPS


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


# --- 04 Stripes: bars become stripes --------------------------------------------------------------

class BarsToStripes(Animation):
    # The bars and trend line are complete by about frame 98; the stripes form after PAUSE.
    MORPH = 98 + PAUSE

    def __init__(self, review: Review) -> None:
        r = review
        self.r = r
        self.fig = yr.new_figure()
        yr.header(self.fig, r, f"{len(r.years)} years in\none strip",
                  f"Each year's average difference from 1982–2011,\nturned into a stripe ({r.year} {r.to_date})")
        ax = pixel_axes(self.fig)
        self.values = r.annual.to_numpy()
        n = len(self.values)
        # Zero line at y=980: warm bars may rise 380 px, cool bars drop at most 190 px so they stay clear
        # of the footer (which starts at y=1208).
        self.zero = 980
        self.scale = min(380 / max(0.9, float(np.nanmax(self.values)) + 0.1),
                         190 / max(0.4, abs(float(np.nanmin(self.values))) + 0.05))
        slot = 888 / n
        stripe_w = 936 / n
        self.bars = []
        for i, v in enumerate(self.values):
            stripe_colour = yr.anomaly_colour(v, yr.Stripes.EDGES)
            bar_colour = stripe_colour if abs(v) >= yr.Stripes.EDGES[0] else "#c3cbd2"
            x = 120 + i * slot + slot * 0.14
            bar = (x, self.zero - max(v, 0) * self.scale, slot * 0.72, abs(v) * self.scale)
            stripe = (72 + i * stripe_w, 380, stripe_w + 0.6, 600)
            patch = ax.add_patch(Rectangle(bar[:2], 0, 0, linewidth=0, color=bar_colour, zorder=3))
            self.bars.append({"v": v, "bar": bar, "stripe": stripe, "patch": patch, "from": bar_colour, "to": stripe_colour,
                              "grow": i * 1.3, "morph": self.MORPH + abs(i - n / 2) * 0.6})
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
        self.axis.extend([self.trend, self.trend_label])
        self.year_labels = [ax.text(72, 1006, str(r.years[0]), fontsize=22 * 0.72, color=yr.INK2, va="top", alpha=0),
                            ax.text(1008, 1006, str(r.year), fontsize=22 * 0.72, color=yr.INK2, va="top", ha="right", alpha=0)]
        self.counter = yr.text(self.fig, 1008, 392, "", 34, yr.INK, "bold", ha="right")
        yr.footer(self.fig, 4, yr.PAGES)
        self.total = self.MORPH + 63

    def draw(self, frame: int) -> None:
        r = self.r
        grown = 0
        for b in self.bars:
            morph = ease_in_out(progress(frame, b["morph"], 36))
            if morph <= 0:
                h = ease_out_back(progress(frame, b["grow"], 14))
                x, top, w, height = b["bar"]
                full_h = height * h
                y = self.zero - full_h if b["v"] >= 0 else self.zero
                set_rect(b["patch"], (x, y, w, full_h))
                b["patch"].set_facecolor(b["from"])
                grown += progress(frame, b["grow"], 1) >= 1
            else:
                set_rect(b["patch"], lerp_rect(b["bar"], b["stripe"], morph))
                b["patch"].set_facecolor(mix(b["from"], b["to"], morph))
        draw_trend = ease_in_out(progress(frame, 72, 22))
        if draw_trend > 0:
            k = max(2, int(len(self.trend_x) * draw_trend))
            self.trend.set_data(self.trend_x[:k], self.trend_y[:k])
        fade_out = 1 - ease_out(progress(frame, self.MORPH - 4, 14))
        self.trend_label.set_alpha(ease_out(progress(frame, 88, 10)) * fade_out)
        for artist in self.axis:
            if artist is not self.trend_label:
                artist.set_alpha(fade_out)
        for label in self.year_labels:
            label.set_alpha(ease_out(progress(frame, self.MORPH + 33, 12)))
        if frame < self.MORPH:
            i = min(len(r.years) - 1, max(0, grown - 1))
            self.counter.set_text(f"{r.years[i]}  {self.values[i]:+.2f}°")
        else:
            self.counter.set_alpha(1 - ease_out(progress(frame, self.MORPH, 10)))


# --- 05 Heatmap: sort into decades ------------------------------------------------------------------

class SortIntoDecades(Animation):
    LEFT, TOP, WIDTH, HEIGHT = 150, 364, 858, 786
    # The grid has filled by about frame 61; the months sort into decades after PAUSE.
    FLY = 61 + PAUSE

    def __init__(self, review: Review) -> None:
        r = review
        self.r = r
        self.fig = yr.new_figure()
        yr.header(self.fig, r, "Warm months have\nbecome the norm",
                  "Every month since 1982, then sorted by decade,\nfrom coldest (bottom) to warmest (top)")
        ax = pixel_axes(self.fig)
        n_years = len(r.years)
        px, py = self.WIDTH / 12, self.HEIGHT / n_years
        groups = self.decades(r.years)
        block_cols, cell_w, cell_h, pitch_x, pitch_y = 6, 22, 15, 24, 17
        gap = (self.WIDTH - len(groups) * block_cols * pitch_x) / (len(groups) - 1)
        base = 1110
        rng = np.random.default_rng(7)
        self.cells = []
        self.labels = []
        max_rows = 0
        for g, (label, years) in enumerate(groups):
            members = []
            for year in years:
                i = r.years.index(year)
                for m in range(12):
                    value = r.monthly.iloc[i].get(m + 1, np.nan)
                    if np.isfinite(value):
                        members.append((value, i, m))
            members.sort()
            block_left = self.LEFT + g * (block_cols * pitch_x + gap)
            for k, (value, i, m) in enumerate(members):
                row, col = divmod(k, block_cols)
                grid = (self.LEFT + m * px + px * 0.06, self.TOP + i * py + py * 0.08, px * 0.88, py * 0.84)
                sorted_rect = (block_left + col * pitch_x, base - (row + 1) * pitch_y, cell_w, cell_h)
                patch = ax.add_patch(Rectangle(grid[:2], 0, 0, linewidth=0, color=yr.anomaly_colour(value, yr.Heatmap.EDGES), zorder=3))
                self.cells.append({"grid": grid, "sorted": sorted_rect, "patch": patch,
                                   "pop": i * 0.9 + m * 1.2, "fly": self.FLY + rng.random() * 34})
            rows = int(np.ceil(len(members) / block_cols))
            max_rows = max(max_rows, rows)
            warm_share = 100 * sum(v > 0 for v, _, _ in members) / max(1, len(members))
            centre = block_left + block_cols * pitch_x / 2
            self.labels.append(ax.text(centre, base + 16, label, fontsize=22 * 0.72, color=yr.INK2, ha="center", va="top", alpha=0))
            self.labels.append(ax.text(centre, base - rows * pitch_y - 14, f"{warm_share:.0f}%", fontsize=34 * 0.72,
                                       color=yr.INK, fontweight="bold", ha="center", va="bottom", alpha=0))
        caption_y = base - max_rows * pitch_y - 64
        self.labels.append(ax.text(self.LEFT, caption_y, "Share of months above normal", fontsize=24 * 0.72,
                                   color=yr.INK2, va="bottom", alpha=0))

        self.grid_labels = []
        for m in range(12):
            self.grid_labels.append(ax.text(self.LEFT + (m + 0.5) * px, self.TOP - 12, yr.MONTHS[m][0], fontsize=18 * 0.72,
                                            color=yr.INK2, ha="center", va="bottom"))
        for i, year in enumerate(r.years):
            if (year % 5 == 0 and r.year - year > 2) or year == r.year:
                self.grid_labels.append(ax.text(self.LEFT - 10, self.TOP + (i + 0.5) * py, str(year), fontsize=18 * 0.72,
                                                color=yr.INK2, ha="right", va="center"))
        yr.footer(self.fig, 5, yr.PAGES)
        self.total = self.FLY + 110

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
        appear = ease_out(progress(frame, self.FLY + 75, 14))
        for label in self.labels:
            label.set_alpha(appear)


ANIMATIONS = [
    ("02-seasonal", SeasonalSweep),
    ("03-daily-departure", CalendarToBars),
    ("04-stripes", BarsToStripes),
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
