import { MonthTemperatures } from '@shared/types';

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export type ColdSensitivity = 'cold' | 'average' | 'warm';

/**
 * How much someone feels the cold, as a shift in the water temperature they should dress for:
 * someone who feels the cold dresses as if the sea were 2 °C colder.
 */
export const COLD_SENSITIVITIES: ReadonlyArray<{ value: ColdSensitivity; label: string; shiftC: number }> = [
  { value: 'cold', label: 'I feel the cold a lot', shiftC: -2 },
  { value: 'average', label: 'About average', shiftC: 0 },
  { value: 'warm', label: 'I hardly feel the cold', shiftC: 2 },
];

export interface WetsuitBand {
  /** The band covers temperatures below this, down to the previous band's limit. */
  belowC: number;
  suit: string;
  thickness: string;
  colour: string;
}

/**
 * Wetsuit bands for snorkelling, matching the Snorkelology wetsuit temperature map
 * (limits 7, 11, 17 and 22 °C). Snorkellers move less than swimmers, so they run warmer suits.
 */
export const WETSUIT_BANDS: readonly WetsuitBand[] = [
  { belowC: 7, suit: 'Drysuit', thickness: 'Drysuit', colour: '#1A57C0' },
  { belowC: 11, suit: '7 mm semidry wetsuit', thickness: '7 mm', colour: '#4D8DB6' },
  { belowC: 17, suit: '5 mm wetsuit or semidry', thickness: '5 mm', colour: '#99BF66' },
  { belowC: 22, suit: '3 to 5 mm wetsuit', thickness: '3-5 mm', colour: '#D69830' },
  { belowC: Infinity, suit: '3 mm wetsuit or shortie', thickness: '3 mm', colour: '#CE0443' },
];

export function shiftFor(sensitivity: ColdSensitivity): number {
  return COLD_SENSITIVITIES.find((option) => option.value === sensitivity)?.shiftC ?? 0;
}

/** The band for a water temperature, once shifted for how much someone feels the cold. */
export function bandIndex(temperatureC: number, sensitivity: ColdSensitivity): number {
  const felt = temperatureC + shiftFor(sensitivity);
  return WETSUIT_BANDS.findIndex((band) => felt < band.belowC);
}

export function accessoriesFor(temperatureC: number, sensitivity: ColdSensitivity): string {
  const felt = temperatureC + shiftFor(sensitivity);
  if (felt < 13) return 'Add a hood, gloves and boots.';
  if (felt < 17) return 'Add boots, and a hood if you will be in for more than half an hour.';
  return 'Boots are still worth it on rocky shores.';
}

export interface Recommendation {
  band: WetsuitBand;
  accessories: string;
  /** Set when a cold day that month (the coolest 1 in 10) calls for a warmer suit. */
  coldDayBand: WetsuitBand | null;
}

/** Dresses for the month's typical (median) temperature, and warns when a cold day needs more. */
export function recommend(temperatures: MonthTemperatures, sensitivity: ColdSensitivity): Recommendation {
  const typical = bandIndex(temperatures.typicalC, sensitivity);
  const coldDay = bandIndex(temperatures.lowC, sensitivity);
  return {
    band: WETSUIT_BANDS[typical],
    accessories: accessoriesFor(temperatures.typicalC, sensitivity),
    coldDayBand: coldDay < typical ? WETSUIT_BANDS[coldDay] : null,
  };
}

export function formatC(value: number): string {
  return `${value.toFixed(1)}°C`;
}

/** Straight-line distance in km between two [lon, lat] points. */
export function distanceKm(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
