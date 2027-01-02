// The wetsuit finder's sea temperatures: for a point near the coast of Britain or Ireland, the
// 10th, 50th and 90th percentile of the daily satellite sea temperature in each month over the last
// ten full years. The data is summarised once by tools/python/copernicus/wetsuit_finder_data.py into
// src/server-data/wetsuit-finder-sea-temperatures.json, which this loads on first use.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { readFile } from 'node:fs/promises';
import type { MonthTemperatures, SeaTemperatureLookup } from './app/shared/types';

export interface WetsuitFinderData {
  schemaVersion: 1;
  source: string;
  firstYear: number;
  lastYear: number;
  percentiles: number[];
  minDays: number;
  grid: { lat0: number; lon0: number; step: number; nLat: number; nLon: number };
  cells: number[];
  values: Array<Array<number | null>>;
}

/** How far from the point to look for sea with data. Sites are on the shore; the nearest usable cell is usually 2-8 km out. */
export const MAX_DISTANCE_KM = 25;
export const BOUNDS = { minLat: 49, maxLat: 61, minLon: -11, maxLon: 3 };

const KM_PER_DEGREE = 111.2;

function isWetsuitFinderData(value: unknown): value is WetsuitFinderData {
  if (!value || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  const grid = data['grid'] as Record<string, unknown> | undefined;
  return data['schemaVersion'] === 1
    && Array.isArray(data['cells']) && Array.isArray(data['values'])
    && (data['cells'] as unknown[]).length === (data['values'] as unknown[]).length
    && !!grid && ['lat0', 'lon0', 'step', 'nLat', 'nLon'].every((key) => Number.isFinite(grid[key]));
}

/** Looks up points in the summarised grid. */
export class SeaTemperatureIndex {
  private readonly rowByCell = new Map<number, number>();

  constructor(private readonly data: WetsuitFinderData) {
    data.cells.forEach((cell, row) => this.rowByCell.set(cell, row));
  }

  lookup(lat: number, lon: number): SeaTemperatureLookup {
    const { lat0, lon0, step, nLat, nLon } = this.data.grid;
    const kmPerLonDegree = KM_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
    const latReach = Math.ceil(MAX_DISTANCE_KM / (KM_PER_DEGREE * step));
    const lonReach = Math.ceil(MAX_DISTANCE_KM / (kmPerLonDegree * step));
    const centreI = Math.round((lat - lat0) / step);
    const centreJ = Math.round((lon - lon0) / step);

    const best: Array<MonthTemperatures | null> = Array.from({ length: 12 }, () => null);
    for (let i = Math.max(0, centreI - latReach); i <= Math.min(nLat - 1, centreI + latReach); i += 1) {
      for (let j = Math.max(0, centreJ - lonReach); j <= Math.min(nLon - 1, centreJ + lonReach); j += 1) {
        const row = this.rowByCell.get(i * nLon + j);
        if (row === undefined) continue;
        const distanceKm = Math.hypot((lat0 + i * step - lat) * KM_PER_DEGREE, (lon0 + j * step - lon) * kmPerLonDegree);
        if (distanceKm > MAX_DISTANCE_KM) continue;
        const values = this.data.values[row];
        for (let m = 0; m < 12; m += 1) {
          const [low, typical, high] = values.slice(m * 3, m * 3 + 3);
          if (low === null || typical === null || high === null) continue;
          const current = best[m];
          if (current && current.distanceKm <= distanceKm) continue;
          best[m] = {
            month: m + 1,
            lowC: low / 10,
            typicalC: typical / 10,
            highC: high / 10,
            distanceKm: Math.round(distanceKm * 10) / 10,
          };
        }
      }
    }
    return {
      lat, lon,
      firstYear: this.data.firstYear,
      lastYear: this.data.lastYear,
      source: this.data.source,
      months: best,
    };
  }
}

/** Reads a query value as a coordinate within the bounds, or null. */
export function parseCoordinate(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'string' || !/^-?\d{1,3}(\.\d{1,8})?$/.test(value.trim())) return null;
  const number = Number(value);
  return number >= min && number <= max ? number : null;
}

const lookupRateLimit = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false });

/** The express routes, reading the data file on first use. */
export function wetsuitFinder(dataFile: string) {
  const router = express();
  let indexPromise: Promise<SeaTemperatureIndex> | null = null;
  const loadIndex = () => {
    indexPromise ??= readFile(dataFile, 'utf-8').then((text) => {
      const data = JSON.parse(text) as unknown;
      if (!isWetsuitFinderData(data)) throw new Error('Wetsuit finder data is not in the expected form');
      return new SeaTemperatureIndex(data);
    });
    indexPromise.catch(() => { indexPromise = null; });   // try again on the next request
    return indexPromise;
  };

  router.get('/api/wetsuit-finder/sea-temperature', lookupRateLimit, async (req, res) => {
    const lat = parseCoordinate(req.query['lat'], BOUNDS.minLat, BOUNDS.maxLat);
    const lon = parseCoordinate(req.query['lon'], BOUNDS.minLon, BOUNDS.maxLon);
    if (lat === null || lon === null) {
      res.status(400).json({ error: 'lat and lon must be a point around Britain and Ireland' });
      return;
    }
    let index: SeaTemperatureIndex;
    try {
      index = await loadIndex();
    } catch {
      res.status(503).json({ error: 'Sea-temperature data is unavailable' });
      return;
    }
    // The history does not change between data updates, so browsers and nginx may keep answers for a day.
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.status(200).json(index.lookup(lat, lon));
  });

  return router;
}
