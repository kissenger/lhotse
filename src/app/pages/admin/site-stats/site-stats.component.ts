import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { StatsGroup, StatsRow, StatsService, StatsSessionDay, StatsSessions } from '@shared/services/stats.service';
import { ToastService } from '@shared/services/toast.service';

interface Preset { label: string; days: number; }

interface Bar { day: StatsSessionDay; x: number; width: number; y: number; path: string; }

const DAY_MS = 24 * 60 * 60 * 1000;
const CHART = { width: 800, height: 200, top: 12, bottom: 24 };
const TABLES: { by: StatsGroup; title: string; keyLabel: string }[] = [
  { by: 'path', title: 'Top pages', keyLabel: 'Page' },
  { by: 'referrer', title: 'Referring sites', keyLabel: 'Site' },
  { by: 'source', title: 'Campaign sources', keyLabel: 'Source' },
  { by: 'country', title: 'Countries', keyLabel: 'Country' },
  { by: 'device', title: 'Devices', keyLabel: 'Device' },
];

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** Admin: page-view stats from the cookie-free beacon (src/server-stats.ts). */
@Component({
  selector: 'app-site-stats',
  standalone: true,
  imports: [RouterLink, DecimalPipe],
  templateUrl: './site-stats.component.html',
  styleUrl: './site-stats.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SiteStatsComponent implements OnInit {
  private _stats = inject(StatsService);
  private _toaster = inject(ToastService);
  private _cdr = inject(ChangeDetectorRef);

  public readonly presets: Preset[] = [
    { label: 'Today', days: 1 },
    { label: '7 days', days: 7 },
    { label: '30 days', days: 30 },
    { label: '90 days', days: 90 },
    { label: '12 months', days: 365 },
  ];
  public readonly chart = CHART;
  public readonly tableDefs = TABLES;

  public from = '';
  public to = '';
  public activePreset: number | null = 30;
  public loading = false;
  public sessions: StatsSessions | null = null;
  public tables: Partial<Record<StatsGroup, StatsRow[]>> = {};
  public bars: Bar[] = [];
  public maxViews = 0;
  public hovered: StatsSessionDay | null = null;

  ngOnInit(): void {
    this.choosePreset(30);
  }

  choosePreset(days: number): void {
    const today = new Date();
    this.activePreset = days;
    this.to = isoDay(today);
    this.from = isoDay(new Date(today.getTime() - (days - 1) * DAY_MS));
    void this.load();
  }

  setFrom(value: string): void { this.from = value; this.activePreset = null; }
  setTo(value: string): void { this.to = value; this.activePreset = null; }

  async load(): Promise<void> {
    if (!this.from || !this.to) return;
    this.loading = true;
    this._cdr.markForCheck();
    try {
      const [sessions, ...summaries] = await Promise.all([
        this._stats.sessions(this.from, this.to),
        ...TABLES.map((t) => this._stats.summary(t.by, this.from, this.to)),
      ]);
      this.sessions = sessions;
      this.tables = Object.fromEntries(TABLES.map((t, i) => [t.by, summaries[i].rows]));
      this.buildChart(this.fillDays(sessions.days));
    } catch (error: any) {
      this._toaster.show(error?.error?.error || 'Failed to load stats', 'error');
    } finally {
      this.loading = false;
      this._cdr.markForCheck();
    }
  }

  /** Every day of the range, with zeros where nobody visited, so the chart's time axis is even. */
  private fillDays(days: StatsSessionDay[]): StatsSessionDay[] {
    const byDay = new Map(days.map((d) => [d.day, d]));
    const out: StatsSessionDay[] = [];
    const last = new Date(this.to + 'T00:00:00Z').getTime();
    for (let t = new Date(this.from + 'T00:00:00Z').getTime(); t <= last; t += DAY_MS) {
      const day = isoDay(new Date(t));
      out.push(byDay.get(day) ?? { day, visitors: 0, sessions: 0, pageviews: 0, pagesPerSession: 0, bounceRate: 0,
        avgSessionSeconds: 0, medianSessionSeconds: 0, avgEngagedSecondsPerView: 0 });
    }
    return out;
  }

  private buildChart(days: StatsSessionDay[]): void {
    this.maxViews = Math.max(1, ...days.map((d) => d.pageviews));
    const plotHeight = CHART.height - CHART.top - CHART.bottom;
    const base = CHART.height - CHART.bottom;
    const slot = CHART.width / Math.max(days.length, 1);
    const gap = Math.min(2, slot * 0.2);
    const width = Math.max(slot - gap, 0.5);
    this.bars = days.map((day, i) => {
      const x = i * slot + gap / 2;
      const h = day.pageviews ? Math.max((day.pageviews / this.maxViews) * plotHeight, 2) : 0;
      const y = base - h;
      const r = Math.min(4, width / 2, h);
      const path = h ? `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${base}Z` : '';
      return { day, x: i * slot, width: slot, y, path };
    });
  }

  /** Labels under the chart: the first and last day, plus a few between. */
  get axisLabels(): { x: number; text: string; anchor: string }[] {
    const n = this.bars.length;
    if (!n) return [];
    const picks = n <= 7 ? [...Array(n).keys()] : [0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1];
    return picks.map((i) => ({
      x: this.bars[i].x + this.bars[i].width / 2,
      text: this.shortDate(this.bars[i].day.day),
      anchor: n > 7 && i === 0 ? 'start' : n > 7 && i === n - 1 ? 'end' : 'middle',
    }));
  }

  shortDate(day: string): string {
    return new Date(day + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  }

  duration(seconds: number | null | undefined): string {
    const s = Math.round(seconds ?? 0);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  }

  rowsFor(by: StatsGroup): StatsRow[] {
    return this.tables[by] ?? [];
  }

  emptyKey(by: StatsGroup): string {
    return by === 'referrer' ? 'Direct / none' : by === 'source' ? 'None' : 'Unknown';
  }
}
