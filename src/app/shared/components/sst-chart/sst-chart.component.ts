import { isPlatformBrowser, isPlatformServer } from '@angular/common';
import {
  AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, Inject, Input, NgZone,
  OnDestroy, OnInit, PLATFORM_ID, ViewChild,
} from '@angular/core';
import { HttpService } from '@shared/services/http.service';
import { SstChartData } from '@shared/types';
import {
  MONTH_STARTS, MONTHS, Tile, bandPath, dayLabel, lastIndex, linePath, signed, temperatureRange, tiles,
} from './sst-chart.utils';

const MARGIN = { top: 12, right: 12, bottom: 30, left: 40 };
const MIN_HEIGHT = 260;
const MAX_HEIGHT = 440;

interface Tick { y: number; label: string }
interface MonthMark { x: number; labelX: number; label: string }
interface Readout {
  x: number;
  date: string;
  current: number | null;
  previous: number | null;
  mean: number | null;
  currentY: number | null;
  meanY: number | null;
  flip: boolean;
}

/**
 * The live coastal sea-temperature chart: three figures and the
 * seasonal chart (this year, last year, the baseline average and its normal
 * range). Draws in the browser from /api/copernicus/chart-data; the server
 * renders a placeholder, and the PNG stands in without JavaScript or data.
 */
@Component({
  selector: 'app-sst-chart',
  standalone: true,
  templateUrl: './sst-chart.component.html',
  styleUrl: './sst-chart.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class SstChartComponent implements OnInit, AfterViewInit, OnDestroy {
  /** The PNG of the same chart, shown without JavaScript or if the data fails to load. */
  @Input() fallbackSrc = '/api/copernicus/current-temperature-plot';
  @Input() fallbackAlt = 'Chart of coastal sea temperature around Britain and Ireland';

  @ViewChild('plot') private plot?: ElementRef<HTMLElement>;

  state: 'loading' | 'ready' | 'error' = 'loading';
  /**
   * The <noscript> PNG fallback is rendered on the server only. A browser that renders it itself
   * (it does here: ngSkipHydration) creates the <img> inside as a real element and downloads it.
   */
  readonly isServer: boolean;
  data: SstChartData | null = null;

  width = 0;
  height = MIN_HEIGHT;
  bandD = '';
  meanD = '';
  previousD = '';
  currentD = '';
  endDot: { x: number; y: number } | null = null;
  yTicks: Tick[] = [];
  months: MonthMark[] = [];
  readout: Readout | null = null;

  tiles: Tile[] = [];
  observationLabel = '';
  summaryLabel = '';
  plotRight = 0;
  plotBottom = 0;
  /** Logo inside the plot's top-left corner (always clear of the data), so a crop cannot remove it. */
  logo = { x: 0, y: 0, size: 0 };

  private hoverIndex: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private x = (i: number) => i;
  private y = (v: number) => v;

  constructor(
    @Inject(PLATFORM_ID) private readonly platformId: object,
    private readonly http: HttpService,
    private readonly cdr: ChangeDetectorRef,
    private readonly zone: NgZone,
  ) {
    this.isServer = isPlatformServer(platformId);
  }

  ngOnInit(): void {
    if (isPlatformBrowser(this.platformId)) void this.load();
  }

  ngAfterViewInit(): void {
    if (!isPlatformBrowser(this.platformId) || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width ?? 0);
      if (width && width !== this.width) this.zone.run(() => this.layout(width));
    });
    this.observePlot();
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
  }

  monthName(month: number): string {
    return MONTHS[month - 1];
  }

  format(value: number | null, digits = 1): string {
    return value === null ? '–' : value.toFixed(digits);
  }

  formatSigned(value: number | null): string {
    return value === null ? '–' : signed(value);
  }

  onPointer(event: PointerEvent): void {
    const target = event.currentTarget as SVGElement;
    const box = target.getBoundingClientRect();
    const plotWidth = this.width - MARGIN.left - MARGIN.right;
    const index = Math.round(((event.clientX - box.left - MARGIN.left) / plotWidth) * 364);
    this.setHover(Math.max(0, Math.min(364, index)));
  }

  onPointerLeave(event: PointerEvent): void {
    // A finger lifting off leaves the readout in place; a mouse leaving clears it.
    if (event.pointerType === 'mouse') this.setHover(null);
  }

  onKey(event: KeyboardEvent): void {
    const last = this.data ? lastIndex(this.data.days.current) : 364;
    const start = this.hoverIndex ?? last;
    const step = event.shiftKey ? 7 : 1;
    const next = ({
      ArrowLeft: start - step,
      ArrowRight: start + step,
      Home: 0,
      End: last,
    } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    this.setHover(Math.max(0, Math.min(364, next)));
  }

  onFocus(): void {
    if (this.hoverIndex === null && this.data) this.setHover(lastIndex(this.data.days.current));
  }

  onBlur(): void {
    this.setHover(null);
  }

  private async load(): Promise<void> {
    try {
      this.data = await this.http.getSstChartData();
      this.tiles = tiles(this.data);
      const [year, month, day] = this.data.observationDate.split('-').map(Number);
      this.observationLabel = `${day} ${MONTHS[month - 1]} ${year}`;
      this.summaryLabel = `${this.tiles.map((tile) => `${tile.value} ${tile.lines.join(' ')}`).join('. ')}. `
        + `Daily coastal sea temperature for ${this.data.currentYear} and `
        + `${this.data.previousYear} against the ${this.data.baselineStartYear}–${this.data.baselineEndYear} average `
        + `and its normal range. Use the arrow keys to read values.`;
      this.state = 'ready';
    } catch {
      this.state = 'error';
    }
    this.cdr.detectChanges();
    this.observePlot();
  }

  private observePlot(): void {
    const element = this.plot?.nativeElement;
    if (!element || !this.resizeObserver) return;
    this.resizeObserver.disconnect();
    this.resizeObserver.observe(element);
    const width = Math.round(element.getBoundingClientRect().width);
    if (width) this.layout(width);
  }

  private layout(width: number): void {
    const data = this.data;
    if (!data) return;
    this.width = width;
    this.height = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(width * 0.52)));
    const plotWidth = width - MARGIN.left - MARGIN.right;
    const plotHeight = this.height - MARGIN.top - MARGIN.bottom;
    const range = temperatureRange(data);
    this.x = (i: number) => MARGIN.left + (plotWidth * i) / 364;
    this.y = (v: number) => MARGIN.top + plotHeight * (1 - (v - range.min) / (range.max - range.min));

    this.bandD = bandPath(data.days.high, data.days.low, this.x, this.y);
    this.meanD = linePath(data.days.mean, this.x, this.y);
    this.previousD = linePath(data.days.previous, this.x, this.y);
    this.currentD = linePath(data.days.current, this.x, this.y);
    this.plotRight = width - MARGIN.right;
    this.plotBottom = this.height - MARGIN.bottom;
    const logoSize = Math.round(Math.max(64, Math.min(170, plotWidth * 0.2)));
    this.logo = { x: MARGIN.left + 10, y: MARGIN.top + 10, size: logoSize };
    const end = lastIndex(data.days.current);
    this.endDot = end >= 0 ? { x: this.x(end), y: this.y(data.days.current[end] as number) } : null;

    const step = range.max - range.min > 8 || width < 480 ? 2 : 1;
    this.yTicks = [];
    for (let t = Math.ceil(range.min); t <= Math.floor(range.max); t += step) {
      this.yTicks.push({ y: this.y(t), label: `${t}°` });
    }
    const short = width < 560;
    this.months = MONTHS.map((name, m) => ({
      x: this.x(MONTH_STARTS[m]),
      labelX: this.x((MONTH_STARTS[m] + MONTH_STARTS[m + 1]) / 2),
      label: short ? name[0] : name,
    }));
    this.setHover(this.hoverIndex);
  }

  private setHover(index: number | null): void {
    this.hoverIndex = index;
    const data = this.data;
    if (index === null || !data) {
      this.readout = null;
      return;
    }
    const current = data.days.current[index];
    const mean = data.days.mean[index];
    const x = this.x(index);
    this.readout = {
      x,
      date: dayLabel(index),
      current,
      previous: data.days.previous[index],
      mean,
      currentY: current === null ? null : this.y(current),
      meanY: mean === null ? null : this.y(mean),
      flip: x > this.width / 2,
    };
  }
}
