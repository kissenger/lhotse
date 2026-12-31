import { SstChartData } from '@shared/types';
import { bandPath, dayLabel, lastIndex, linePath, ordinal, rankText, signed, temperatureRange, tiles } from './sst-chart.utils';

function makeData(overrides: Partial<SstChartData> = {}): SstChartData {
  const flat = (value: number | null) => Array.from({ length: 365 }, () => value);
  return {
    schemaVersion: 1,
    observationDate: '2026-12-30',
    generatedAt: '2026-12-31T03:07:35Z',
    temperatureC: 9.55,
    baselineTemperatureC: 8.55,
    deviationC: 1.0,
    baselineStartYear: 1982,
    baselineEndYear: 2011,
    currentYear: 2026,
    previousYear: 2025,
    firstYear: 1982,
    rankWarmest: 1,
    yearsOnRecord: 45,
    recordWarmDays: 43,
    recordColdDays: 0,
    daysAboveNormal: 359,
    daysWithData: 364,
    currentYearMeanDeviationC: 0.81,
    days: { mean: flat(10), low: flat(9.2), high: flat(10.8), current: flat(11), previous: flat(10.5) },
    monthly: [],
    sources: [],
    ...overrides,
  };
}

describe('sst-chart utils', () => {
  it('writes ordinals, including the teens', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 111].map(ordinal))
      .toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '111th']);
  });

  it('labels day indices on a non-leap calendar', () => {
    expect(dayLabel(0)).toBe('1 Jan');
    expect(dayLabel(59)).toBe('1 Mar');
    expect(dayLabel(363)).toBe('30 Dec');
  });

  it('ranks from the nearer end: warmest, nth warmest, nth coldest, coldest', () => {
    expect(rankText(1, 45)).toBe('Warmest');
    expect(rankText(3, 45)).toBe('3rd warmest');
    expect(rankText(23, 45)).toBe('23rd warmest');
    expect(rankText(24, 45)).toBe('22nd coldest');
    expect(rankText(41, 45)).toBe('5th coldest');
    expect(rankText(45, 45)).toBe('Coldest');
  });

  it('builds the three tiles from the data alone', () => {
    expect(tiles(makeData())).toEqual([
      { value: '9.6°C', lines: ['30 Dec 2026', 'Average for the date: 8.6°C'], tone: '' },
      { value: '+1.0°C', lines: ['Above the 1982–2011 average', 'for 30 December'], tone: 'warm' },
      { value: 'Warmest', lines: ['of 45 years on record for', '30 December (1982–2026)'], tone: '' },
    ]);
  });

  it('says below or same as the average when the sea is not warmer', () => {
    expect(tiles(makeData({ deviationC: -0.46 }))[1]).toEqual(
      { value: '−0.5°C', lines: ['Below the 1982–2011 average', 'for 30 December'], tone: 'cool' });
    expect(tiles(makeData({ deviationC: 0.02 }))[1].lines[0]).toBe('Same as the 1982–2011 average');
    expect(tiles(makeData({ rankWarmest: 12 }))[2].value).toBe('12th warmest');
  });

  it('signs numbers with a true minus and no signed zero', () => {
    expect(signed(1.18)).toBe('+1.2');
    expect(signed(-0.46)).toBe('−0.5');
    expect(signed(-0.02)).toBe('0.0');
  });

  it('finds the last value, so 1 January has a single point', () => {
    const values: Array<number | null> = Array.from({ length: 365 }, () => null);
    expect(lastIndex(values)).toBe(-1);
    values[0] = 9.5;
    expect(lastIndex(values)).toBe(0);
  });

  it('breaks lines at missing days and closes bands', () => {
    const identity = (v: number) => v;
    expect(linePath([1, 2, null, 4], identity, identity)).toBe('M0.0 1.0L1.0 2.0M3.0 4.0');
    expect(bandPath([3, 4], [1, 2], identity, identity)).toBe('M0.0 3.0 L1.0 4.0 L1.0 2.0 L0.0 1.0 Z');
    expect(bandPath([], [], identity, identity)).toBe('');
  });

  it('pads the temperature range to whole degrees', () => {
    expect(temperatureRange(makeData())).toEqual({ min: 8.5, max: 11.5 });
  });
});
