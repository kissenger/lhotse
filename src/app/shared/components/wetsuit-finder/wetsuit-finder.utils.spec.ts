import { MonthTemperatures } from '@shared/types';
import { WETSUIT_BANDS, accessoriesFor, bandIndex, distanceKm, recommend } from './wetsuit-finder.utils';

function month(lowC: number, typicalC: number, highC: number): MonthTemperatures {
  return { month: 8, lowC, typicalC, highC, distanceKm: 3 };
}

describe('wetsuit finder utils', () => {
  it('puts temperatures in the bands of the wetsuit temperature map', () => {
    expect(WETSUIT_BANDS[bandIndex(6.9, 'average')].thickness).toBe('Drysuit');
    expect(WETSUIT_BANDS[bandIndex(7, 'average')].thickness).toBe('7 mm');
    expect(WETSUIT_BANDS[bandIndex(10.9, 'average')].thickness).toBe('7 mm');
    expect(WETSUIT_BANDS[bandIndex(11, 'average')].thickness).toBe('5 mm');
    expect(WETSUIT_BANDS[bandIndex(17, 'average')].thickness).toBe('3-5 mm');
    expect(WETSUIT_BANDS[bandIndex(25, 'average')].thickness).toBe('3 mm');
  });

  it('dresses someone who feels the cold as if the sea were 2 degrees colder', () => {
    expect(WETSUIT_BANDS[bandIndex(12, 'average')].thickness).toBe('5 mm');
    expect(WETSUIT_BANDS[bandIndex(12, 'cold')].thickness).toBe('7 mm');
    expect(WETSUIT_BANDS[bandIndex(16, 'warm')].thickness).toBe('3-5 mm');
  });

  it('recommends for the typical temperature and warns about cold days', () => {
    const summer = recommend(month(10.5, 12, 13.5), 'average');
    expect(summer.band.thickness).toBe('5 mm');
    expect(summer.coldDayBand?.thickness).toBe('7 mm');

    const steady = recommend(month(15, 16, 16.5), 'average');
    expect(steady.coldDayBand).toBeNull();
  });

  it('adds a hood, gloves and boots in cold water', () => {
    expect(accessoriesFor(12, 'average')).toContain('hood, gloves and boots');
    expect(accessoriesFor(14, 'cold')).toContain('hood, gloves and boots');
    expect(accessoriesFor(18, 'average')).toContain('rocky shores');
  });

  it('measures distances between points', () => {
    // Plymouth to Penzance, about 105 km.
    expect(distanceKm([-4.14, 50.37], [-5.54, 50.12])).toBeCloseTo(104, -1);
  });
});
