import { SstChartData } from '@shared/types';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
/** First day index (0..364, non-leap calendar) of each month, plus 365. */
export const MONTH_STARTS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365];

export function ordinal(n: number): string {
  if (n % 100 >= 10 && n % 100 <= 20) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}

/** "29 Dec" for a day index on the chart's non-leap calendar. */
export function dayLabel(index: number): string {
  const date = new Date(Date.UTC(2001, 0, 1 + index));
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

export function signed(value: number, digits = 1): string {
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) return `${(0).toFixed(digits)}`;
  return `${value > 0 ? '+' : '−'}${text}`;
}

/** 'Warmest', '3rd warmest', '5th coldest' or 'Coldest': the nearer end of the ranking. */
export function rankText(rank: number, years: number): string {
  if (rank <= Math.floor((years + 1) / 2)) return rank === 1 ? 'Warmest' : `${ordinal(rank)} warmest`;
  const fromColdest = years - rank + 1;
  return fromColdest === 1 ? 'Coldest' : `${ordinal(fromColdest)} coldest`;
}

export interface Tile {
  value: string;
  lines: [string, string];
  tone: 'warm' | 'cool' | '';
}

/**
 * The three figures above the chart, by the same fixed rules as the PNG
 * (02_create_linear_plot.py tiles()): every word comes from the data.
 */
export function tiles(data: SstChartData): Tile[] {
  const [year, month, day] = data.observationDate.split('-').map(Number);
  const shortDate = `${day} ${MONTHS[month - 1]} ${year}`;
  const longDate = `${day} ${MONTH_NAMES[month - 1]}`;
  const baseline = `${data.baselineStartYear}–${data.baselineEndYear}`;
  const flat = Math.abs(data.deviationC) < 0.05;
  const warm = data.deviationC > 0;
  return [
    {
      value: `${data.temperatureC.toFixed(1)}°C`,
      lines: [shortDate, `Average for the date: ${data.baselineTemperatureC.toFixed(1)}°C`],
      tone: '',
    },
    {
      value: `${signed(data.deviationC)}°C`,
      lines: [`${flat ? 'Same as' : warm ? 'Above' : 'Below'} the ${baseline} average`, `for ${longDate}`],
      tone: flat ? '' : warm ? 'warm' : 'cool',
    },
    {
      value: rankText(data.rankWarmest, data.yearsOnRecord),
      lines: [`of ${data.yearsOnRecord} years on record for`, `${longDate} (${data.firstYear}–${data.currentYear})`],
      tone: '',
    },
  ];
}

export function lastIndex(values: Array<number | null>): number {
  for (let i = values.length - 1; i >= 0; i--) if (values[i] !== null) return i;
  return -1;
}

export type Scale = (value: number) => number;

/** An SVG path through the non-null values; a null breaks the line. */
export function linePath(values: Array<number | null>, x: Scale, y: Scale): string {
  let path = '';
  let penDown = false;
  values.forEach((value, index) => {
    if (value === null) {
      penDown = false;
      return;
    }
    path += `${penDown ? 'L' : 'M'}${x(index).toFixed(1)} ${y(value).toFixed(1)}`;
    penDown = true;
  });
  return path;
}

/** A closed SVG path between two series (top forwards, bottom backwards). */
export function bandPath(top: Array<number | null>, bottom: Array<number | null>, x: Scale, y: Scale): string {
  const forward = top.map((v, i) => (v === null ? null : `${x(i).toFixed(1)} ${y(v).toFixed(1)}`)).filter(Boolean);
  const back = bottom.map((v, i) => (v === null ? null : `${x(i).toFixed(1)} ${y(v).toFixed(1)}`)).filter(Boolean).reverse();
  if (!forward.length || !back.length) return '';
  return `M${[...forward, ...back].join(' L')} Z`;
}

/** Whole-degree y range covering the band and both years, with half a degree of headroom. */
export function temperatureRange(data: SstChartData): { min: number; max: number } {
  const values = [data.days.low, data.days.high, data.days.current, data.days.previous]
    .flat()
    .filter((v): v is number => v !== null);
  return { min: Math.floor(Math.min(...values)) - 0.5, max: Math.ceil(Math.max(...values)) + 0.5 };
}
