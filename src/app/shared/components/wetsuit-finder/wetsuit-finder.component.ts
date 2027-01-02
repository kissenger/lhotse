import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import {
  AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, PLATFORM_ID,
  ViewChild, inject,
} from '@angular/core';
import type * as mapboxgl from 'mapbox-gl';
import { MAPBOX_CSS_URL, mapboxToken } from '@shared/globals';
import { HttpService } from '@shared/services/http.service';
import { loadMapboxFromCdn } from '@shared/services/mapbox-cdn-loader';
import { MonthTemperatures, SeaTemperatureLookup } from '@shared/types';
import { appendStylesheetLinkOnce } from '@shared/utils/dom-inject';
import {
  COLD_SENSITIVITIES, ColdSensitivity, MONTH_NAMES, Recommendation, WETSUIT_BANDS, bandIndex, formatC, recommend,
} from './wetsuit-finder.utils';

interface Site {
  id: number;
  name: string;
  county: string;
  coordinates: [number, number];   // [lon, lat]
}

interface Place {
  label: string;
  coordinates: [number, number];
  siteId: number | null;
}

interface MonthBar {
  name: string;
  initial: string;
  bottom: number;   // % of the strip's height
  height: number;
  colour: string;
  selected: boolean;
  missing: boolean;
  title: string;
}

const SITES_SOURCE = 'wetsuit-finder-sites';
const SITES_LAYER = 'wetsuit-finder-sites-layer';
const BRITAIN_BOUNDS: [[number, number], [number, number]] = [[-8.2, 49.7], [1.8, 59.4]];
const STRIP_MIN_C = 4;
const STRIP_MAX_C = 22;

/**
 * The interactive wetsuit finder: how much you feel the cold, a month and a place (a snorkelling
 * site from the map, or any point on the coast) give the sea temperatures of the last ten years
 * there and a suggested wetsuit. The server renders the form; the map and answers need JavaScript.
 */
@Component({
  selector: 'app-wetsuit-finder',
  standalone: true,
  templateUrl: './wetsuit-finder.component.html',
  styleUrl: './wetsuit-finder.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class WetsuitFinderComponent implements AfterViewInit, OnDestroy {
  private readonly http = inject(HttpService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly zone = inject(NgZone);
  private readonly document = inject(DOCUMENT);
  readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  @ViewChild('mapContainer') private mapContainer?: ElementRef<HTMLElement>;

  readonly sensitivities = COLD_SENSITIVITIES;
  readonly monthNames = MONTH_NAMES;
  readonly bands = WETSUIT_BANDS;

  sensitivity: ColdSensitivity = 'average';
  month = new Date().getMonth() + 1;
  sites: Site[] = [];
  counties: Array<{ name: string; sites: Site[] }> = [];
  place: Place | null = null;

  mapState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  lookupState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  locating = false;
  locateError = '';
  lookup: SeaTemperatureLookup | null = null;

  private map?: mapboxgl.Map;
  private marker?: mapboxgl.Marker;
  private lookupToken = 0;
  private readonly lookupCache = new Map<string, SeaTemperatureLookup>();

  ngAfterViewInit(): void {
    if (!this.isBrowser) return;
    void this.loadSites();
    void this.createMap();
  }

  ngOnDestroy(): void {
    this.map?.remove();
  }

  // --- What the template shows ---------------------------------------------------------------

  get selectedSiteId(): string {
    return this.place?.siteId !== null && this.place?.siteId !== undefined ? String(this.place.siteId) : '';
  }

  get monthTemperatures(): MonthTemperatures | null {
    return this.lookup?.months[this.month - 1] ?? null;
  }

  get hasAnyMonth(): boolean {
    return !!this.lookup?.months.some((month) => month !== null);
  }

  get recommendation(): Recommendation | null {
    const temperatures = this.monthTemperatures;
    return temperatures ? recommend(temperatures, this.sensitivity) : null;
  }

  get monthName(): string {
    return MONTH_NAMES[this.month - 1];
  }

  get monthBars(): MonthBar[] {
    const span = STRIP_MAX_C - STRIP_MIN_C;
    const toPercent = (value: number) => (Math.min(Math.max(value, STRIP_MIN_C), STRIP_MAX_C) - STRIP_MIN_C) / span * 100;
    return MONTH_NAMES.map((name, index) => {
      const temperatures = this.lookup?.months[index] ?? null;
      if (!temperatures) {
        return { name, initial: name[0], bottom: 0, height: 0, colour: 'transparent', selected: index + 1 === this.month, missing: true, title: `${name}: no data` };
      }
      const bottom = toPercent(temperatures.lowC);
      const band = WETSUIT_BANDS[bandIndex(temperatures.typicalC, this.sensitivity)];
      return {
        name,
        initial: name[0],
        bottom,
        height: Math.max(toPercent(temperatures.highC) - bottom, 2),
        colour: band.colour,
        selected: index + 1 === this.month,
        missing: false,
        title: `${name}: ${formatC(temperatures.lowC)} to ${formatC(temperatures.highC)}, ${band.thickness}`,
      };
    });
  }

  format(value: number): string {
    return formatC(value);
  }

  // --- Inputs --------------------------------------------------------------------------------

  onSensitivity(value: ColdSensitivity): void {
    this.sensitivity = value;
  }

  onMonth(value: string): void {
    this.month = Number(value);
  }

  onSiteSelected(value: string): void {
    const site = this.sites.find((candidate) => String(candidate.id) === value);
    if (site) this.choose({ label: site.name, coordinates: site.coordinates, siteId: site.id }, true);
  }

  useMyLocation(): void {
    if (!('geolocation' in navigator)) {
      this.locateError = 'Your browser cannot share its location.';
      return;
    }
    this.locating = true;
    this.locateError = '';
    navigator.geolocation.getCurrentPosition(
      (position) => this.zone.run(() => {
        this.locating = false;
        this.choose({ label: 'Your location', coordinates: [position.coords.longitude, position.coords.latitude], siteId: null }, true);
      }),
      () => this.zone.run(() => {
        this.locating = false;
        this.locateError = 'Your location could not be found. Choose a place on the map instead.';
        this.cdr.markForCheck();
      }),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    );
  }

  retryLookup(): void {
    if (this.place) void this.fetchLookup(this.place);
  }

  // --- Choosing a place ----------------------------------------------------------------------

  private choose(place: Place, flyTo: boolean): void {
    this.place = place;
    this.showMarker(place.coordinates, flyTo);
    void this.fetchLookup(place);
  }

  private async fetchLookup(place: Place): Promise<void> {
    const [lon, lat] = place.coordinates;
    const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
    const token = ++this.lookupToken;
    const cached = this.lookupCache.get(key);
    if (cached) {
      this.lookup = cached;
      this.lookupState = 'ready';
      this.cdr.markForCheck();
      return;
    }
    this.lookupState = 'loading';
    this.cdr.markForCheck();
    try {
      const result = await this.http.getSeaTemperatureAt(lat, lon);
      this.lookupCache.set(key, result);
      if (token !== this.lookupToken) return;
      this.lookup = result;
      this.lookupState = 'ready';
    } catch {
      if (token !== this.lookupToken) return;
      this.lookup = null;
      this.lookupState = 'failed';
    }
    this.cdr.markForCheck();
  }

  private async loadSites(): Promise<void> {
    try {
      const collection = await this.http.getSites(['Production']) as unknown as { features?: any[] };
      const sites: Site[] = (collection.features ?? [])
        .filter((feature) => feature?.properties?.featureType === 'Snorkelling Site'
          && Array.isArray(feature?.geometry?.coordinates) && feature.geometry.coordinates.length === 2)
        .map((feature, index) => ({
          id: index,
          name: String(feature.properties.name),
          county: String(feature.properties.location?.district || feature.properties.region || 'Other'),
          coordinates: [Number(feature.geometry.coordinates[0]), Number(feature.geometry.coordinates[1])] as [number, number],
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      this.sites = sites;
      const byCounty = new Map<string, Site[]>();
      sites.forEach((site) => byCounty.set(site.county, [...(byCounty.get(site.county) ?? []), site]));
      this.counties = [...byCounty.entries()]
        .map(([name, countySites]) => ({ name, sites: countySites }))
        .sort((a, b) => a.name.localeCompare(b.name));
      this.addSitesToMap();
    } catch {
      // The map and "use my location" still work without the site list.
    }
    this.cdr.markForCheck();
  }

  // --- The map -------------------------------------------------------------------------------

  private async createMap(): Promise<void> {
    const container = this.mapContainer?.nativeElement;
    if (!container) return;
    this.mapState = 'loading';
    this.cdr.markForCheck();
    try {
      appendStylesheetLinkOnce(this.document, 'mapbox-gl-css', MAPBOX_CSS_URL);
      const mapbox = await loadMapboxFromCdn(this.document);
      mapbox.accessToken = mapboxToken;
      this.zone.runOutsideAngular(() => {
        this.map = new mapbox.Map({
          accessToken: mapboxToken,
          container,
          style: 'mapbox://styles/mapbox/outdoors-v12',
          bounds: BRITAIN_BOUNDS,
          fitBoundsOptions: { padding: 10 },
          cooperativeGestures: true,
        });
        this.map.addControl(new mapbox.NavigationControl({ showCompass: false }), 'top-right');
        this.marker = new mapbox.Marker({ color: '#c8322f' });
        this.map.on('load', () => this.zone.run(() => {
          this.mapState = 'ready';
          this.addSitesToMap();
          this.cdr.markForCheck();
        }));
        this.map.on('error', () => undefined);   // tile errors are not fatal
        this.map.on('click', (event) => this.zone.run(() => this.onMapClick(event)));
      });
    } catch {
      this.mapState = 'failed';
      this.cdr.markForCheck();
    }
  }

  private addSitesToMap(): void {
    const map = this.map;
    if (!map || this.mapState !== 'ready' || !this.sites.length || map.getSource(SITES_SOURCE)) return;
    map.addSource(SITES_SOURCE, {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: this.sites.map((site) => ({
          type: 'Feature',
          id: site.id,
          geometry: { type: 'Point', coordinates: site.coordinates },
          properties: { id: site.id, name: site.name },
        })),
      },
    });
    map.addLayer({
      id: SITES_LAYER,
      type: 'circle',
      source: SITES_SOURCE,
      paint: {
        'circle-color': '#1D3D59',
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 4, 10, 7],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.5,
      },
    });
    map.on('mouseenter', SITES_LAYER, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', SITES_LAYER, () => { map.getCanvas().style.cursor = ''; });
  }

  private onMapClick(event: mapboxgl.MapMouseEvent): void {
    const map = this.map!;
    const { x, y } = event.point;
    const hits = map.getLayer(SITES_LAYER)
      ? map.queryRenderedFeatures([[x - 8, y - 8], [x + 8, y + 8]], { layers: [SITES_LAYER] })
      : [];
    const site = hits.length ? this.sites.find((candidate) => candidate.id === Number(hits[0].properties?.['id'])) : undefined;
    if (site) {
      this.choose({ label: site.name, coordinates: site.coordinates, siteId: site.id }, false);
    } else {
      const { lng, lat } = event.lngLat;
      this.choose({ label: `The point you chose (${lat.toFixed(2)}°N, ${Math.abs(lng).toFixed(2)}°${lng < 0 ? 'W' : 'E'})`, coordinates: [lng, lat], siteId: null }, false);
    }
  }

  private showMarker(coordinates: [number, number], flyTo: boolean): void {
    if (!this.map || !this.marker) return;
    this.marker.setLngLat(coordinates).addTo(this.map);
    if (flyTo) this.map.flyTo({ center: coordinates, zoom: Math.max(this.map.getZoom(), 9), essential: true });
  }
}
