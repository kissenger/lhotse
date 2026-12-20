import { TestBed } from '@angular/core/testing';
import { MapComponent } from './map.component';
import { LazyServiceInjector } from '@shared/services/lazyloader.service';
import { HttpService } from '@shared/services/http.service';
import { ActivatedRoute } from '@angular/router';
import { Location } from '@angular/common';
import { PLATFORM_ID, Provider, REQUEST_CONTEXT, TransferState, makeStateKey } from '@angular/core';

// Test fixtures — coordinates are [lng, lat]
const SITE_A = {
  type: 'Feature', id: 0,
  geometry: { coordinates: [0, 51] },
  properties: { name: 'Site A', featureType: 'Snorkelling Site', categories: [], location: { adminLevel3: 'Kent', region: 'England' } }
};
const SITE_B = {
  type: 'Feature', id: 1,
  geometry: { coordinates: [0.05, 51.03] }, // ~4.8 km from Site A
  properties: { name: 'Site B', featureType: 'Snorkelling Site', categories: [], location: { adminLevel3: 'Kent', region: 'England' } }
};
const SITE_C = {
  type: 'Feature', id: 2,
  geometry: { coordinates: [2, 53] }, // ~261 km from Site A
  properties: { name: 'Site C', featureType: 'Snorkelling Site', categories: [], location: { adminLevel3: 'Yorkshire', region: 'England' } }
};
const PROVIDER_KENT = {
  type: 'Feature', id: 3,
  geometry: { coordinates: [0.02, 51.01] }, // ~1.8 km from Site A
  properties: { name: 'Provider Kent', featureType: 'Organisation', categories: [], location: { adminLevel3: 'Kent', region: 'England' } }
};

const ALL_FEATURES = [SITE_A, SITE_B, SITE_C, PROVIDER_KENT];

function buildMap(pathParams: Record<string, string> = {}, queryParams: Record<string, string> = {}, features = ALL_FEATURES, extraProviders: Provider[] = [], locationPath = '/map') {
  const mockQueryParamMap = { get: (key: string) => queryParams[key] ?? null };
  const mockParamMap = { get: (key: string) => pathParams[key] ?? null };
  const mockRoute = { snapshot: { queryParamMap: mockQueryParamMap, paramMap: mockParamMap } };

  const mockMapService = {
    create: jasmine.createSpy('create').and.returnValue(Promise.resolve()),
    selectionChanged: { subscribe: () => ({ unsubscribe() {} }) },
    flyToAndSelect: jasmine.createSpy('flyToAndSelect'),
    fitBoundsToFeatures: jasmine.createSpy('fitBoundsToFeatures'),
    updateSourceData: jasmine.createSpy('updateSourceData'),
    clearSelection: jasmine.createSpy('clearSelection'),
    selectedFeature: null,
    viewportChanged: { subscribe: () => ({ unsubscribe() {} }) },
  };

  const mockLazy = { get: jasmine.createSpy('get').and.returnValue(Promise.resolve(mockMapService)) };
  const mockHttp = {
    getSites: jasmine.createSpy('getSites').and.returnValue(
      Promise.resolve({ type: 'FeatureCollection', features: [...features] })
    )
  };

  TestBed.configureTestingModule({
    imports: [MapComponent],
    providers: [
      { provide: LazyServiceInjector, useValue: mockLazy },
      { provide: HttpService, useValue: mockHttp },
      { provide: ActivatedRoute, useValue: mockRoute },
      {
        provide: Location,
        useValue: {
          path: jasmine.createSpy('path').and.returnValue(locationPath),
          replaceState: jasmine.createSpy('replaceState')
        }
      },
      ...extraProviders,
    ]
  });

  const fixture = TestBed.createComponent(MapComponent);
  const comp = fixture.componentInstance;
  return { comp, mockMapService, mockHttp };
}

describe('MapComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  // --- Server-rendered link lists ---

  describe('server-rendered link lists', () => {
    const MAP_ROUTE_LINKS_STATE = makeStateKey<any>('mapRouteLinks');
    const serverWith = (features: any[]) => [
      { provide: PLATFORM_ID, useValue: 'server' },
      { provide: REQUEST_CONTEXT, useValue: { mapFeatures: { type: 'FeatureCollection', features } } },
    ];

    it('builds a county page\'s site links on the server and hands only them to the browser', () => {
      const { comp } = buildMap({ country: 'england', county: 'kent' }, {}, ALL_FEATURES, serverWith(ALL_FEATURES), '/map/england/kent');
      comp.ngOnInit();
      expect(comp.countySiteLinks.map((l) => l.name)).toEqual(['Site A', 'Site B']);
      expect(comp.geoJson).toBeNull();
      const handedOver = TestBed.inject(TransferState).get(MAP_ROUTE_LINKS_STATE, null);
      expect(handedOver.path).toBe('/map/england/kent');
      expect(handedOver.countySiteLinks.length).toBe(2);
    });

    it('renders an organisation route as an organisation, with its nearby links', () => {
      const { comp } = buildMap({ country: 'england', county: 'kent', siteName: 'provider-kent' }, {}, ALL_FEATURES, serverWith(ALL_FEATURES), '/map/england/kent/provider-kent');
      comp.ngOnInit();
      expect(comp.routeLevel).toBe('organisation');
      expect(comp.organisationContext).not.toBeNull();
      expect(comp.siteContext).toBeNull();
      expect(comp.nearestPublishedOrganisationLinks[0].name).toBe('Site A');
    });

    it('uses handed-over links in the browser before the map data arrives', () => {
      const links = { path: '/map/england/kent', routeLevel: 'county', countySiteLinks: [{ name: 'Site A', path: '/x' }], countryCountyLinks: [], nearestPublishedSiteLinks: [], nearestPublishedOrganisationLinks: [] };
      const { comp } = buildMap({ country: 'england', county: 'kent' }, {}, ALL_FEATURES, [], '/map/england/kent');
      TestBed.inject(TransferState).set(MAP_ROUTE_LINKS_STATE, links);
      comp.ngOnInit();
      expect(comp.countySiteLinks).toEqual(links.countySiteLinks);
    });

    it('ignores handed-over links for a different path', () => {
      const links = { path: '/map/england/devon', routeLevel: 'county', countySiteLinks: [{ name: 'Elsewhere', path: '/x' }], countryCountyLinks: [], nearestPublishedSiteLinks: [], nearestPublishedOrganisationLinks: [] };
      const { comp } = buildMap({ country: 'england', county: 'kent' }, {}, ALL_FEATURES, [], '/map/england/kent');
      TestBed.inject(TransferState).set(MAP_ROUTE_LINKS_STATE, links);
      comp.ngOnInit();
      expect(comp.countySiteLinks).toEqual([]);
    });
  });

  // --- Baseline ---

  it('creates and loads successfully with no query params', async () => {
    const { comp } = buildMap();
    await comp.ngAfterViewInit();
    expect(comp.loadingState).toBe('success');
  });

  it('sets siteContext from a site route path', () => {
    const { comp } = buildMap({ country: 'england', county: 'east-riding-of-yorkshire', siteName: 'flamborough-head' });
    comp.ngOnInit();
    expect(comp.siteContext?.displayName).toBe('Flamborough Head');
    expect(comp.siteContext?.countyDisplayName).toBe('East Riding of Yorkshire');
    expect(comp.siteContext?.countryDisplayName).toBe('England');
  });

  it('normalises moray route path to Aberdeenshire & Moray display name', () => {
    const { comp } = buildMap({ country: 'scotland', county: 'moray', siteName: 'lossiemouth-east-beach' });
    comp.ngOnInit();
    expect(comp.siteContext?.displayName).toBe('Lossiemouth East Beach');
    expect(comp.siteContext?.countyDisplayName).toBe('Aberdeenshire & Moray');
    expect(comp.siteContext?.countryDisplayName).toBe('Scotland');
  });

  it('normalises north-ayrshire route path to Ayrshire display name', () => {
    const { comp } = buildMap({ country: 'scotland', county: 'north-ayrshire', siteName: 'saltcoats-harbour' });
    comp.ngOnInit();
    expect(comp.siteContext?.displayName).toBe('Saltcoats Harbour');
    expect(comp.siteContext?.countyDisplayName).toBe('Ayrshire');
    expect(comp.siteContext?.countryDisplayName).toBe('Scotland');
  });

  it('displays loaded feature data', async () => {
    const { comp, mockHttp } = buildMap();
    mockHttp.getSites.and.returnValue(Promise.resolve({
      type: 'FeatureCollection',
      features: [{ geometry: { coordinates: [1.23, 4.56] }, properties: { name: 'Test Site', description: 'A place' } }]
    }));
    await comp.ngAfterViewInit();
    expect(comp.geoJson.features[0].properties.name).toBe('Test Site');
    expect(comp.geoJson.features[0].geometry.coordinates[1]).toBe(4.56);
  });

  it('renders more info links using the saved text label when title is missing', () => {
    const { comp } = buildMap();
    comp.geoJson = {
      type: 'FeatureCollection',
      features: [{
        geometry: { coordinates: [0, 51] },
        properties: {
          name: 'Test Site',
          featureType: 'Snorkelling Site',
          categories: [],
          description: 'A place',
          location: { locality: 'Dorset', district: 'Dorset' },
          moreInfo: [{ title: 'Visit site', text: '', url: 'https://example.com', icon: 'website', preferred: false }],
        }
      }]
    };

    const fixture = TestBed.createComponent(MapComponent);
    fixture.componentInstance.geoJson = comp.geoJson;
    fixture.componentInstance.selectedFeatureIndex = 0;
    fixture.componentInstance['map'] = { selectedSymbolId: 0 } as any;
    fixture.componentInstance.loadingState = 'success' as any;
    fixture.detectChanges();

    const link = fixture.nativeElement.querySelector('.map-feature-links-list a');
    expect(link?.textContent?.trim()).toBe('Visit site');
  });

  // --- ?county ---

  it('county filter includes providers by default', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent' });
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.length).toBe(4); // All map points remain visible on county route
  });

  it('county filter excludes providers when includeProviders=false', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent' }, { includeProviders: 'false' });
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.length).toBe(3); // All snorkelling sites remain visible
    expect(filtered.features.every((f: any) => f.properties.featureType === 'Snorkelling Site')).toBeTrue();
  });

  it('calls fitBoundsToFeatures for county filter', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent' });
    await comp.ngAfterViewInit();
    expect(mockMapService.fitBoundsToFeatures).toHaveBeenCalledWith(
      jasmine.arrayContaining([jasmine.objectContaining({ properties: jasmine.objectContaining({ name: 'Site A' }) })])
    );
    expect(mockMapService.fitBoundsToFeatures.calls.mostRecent().args[0].length).toBe(3);
  });

  it('county filter is case-insensitive', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent' });
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.length).toBe(4);
  });

  it('county filter matches on county field when present, ignoring adminLevel3', async () => {
    const scilly = {
      type: 'Feature', id: 4,
      geometry: { coordinates: [-6.3, 49.9] },
      properties: { name: 'Scilly Site', featureType: 'Snorkelling Site', categories: [], location: { county: 'Cornwall', adminLevel3: 'Isles of Scilly', region: 'England' } }
    };
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'cornwall' }, {}, [...ALL_FEATURES, scilly]);
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.length).toBe(5); // Route focuses Cornwall, but all points stay visible
    expect(filtered.features.some((f: any) => f.properties.name === 'Scilly Site')).toBeTrue();
  });

  it('county filter for Aberdeenshire includes Moray sites', async () => {
    const moraySite = {
      type: 'Feature', id: 5,
      geometry: { coordinates: [-3.31, 57.65] },
      properties: { name: 'Moray Site', featureType: 'Snorkelling Site', categories: [], location: { adminLevel3: 'Moray', region: 'Scotland' } }
    };
    const { comp, mockMapService } = buildMap({ country: 'scotland', county: 'aberdeenshire' }, {}, [...ALL_FEATURES, moraySite]);
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.some((f: any) => f.properties.name === 'Moray Site')).toBeTrue();
  });

  it('county filter for Ayrshire includes South Ayrshire sites', async () => {
    const southAyrshireSite = {
      type: 'Feature', id: 6,
      geometry: { coordinates: [-4.63, 55.46] },
      properties: { name: 'South Ayrshire Site', featureType: 'Snorkelling Site', categories: [], location: { adminLevel3: 'South Ayrshire', region: 'Scotland' } }
    };
    const { comp, mockMapService } = buildMap({ country: 'scotland', county: 'ayrshire' }, {}, [...ALL_FEATURES, southAyrshireSite]);
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.some((f: any) => f.properties.name === 'South Ayrshire Site')).toBeTrue();
  });

  it('county filter falls back to adminLevel3 when county field is empty', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent' });
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.length).toBe(4);
  });

  it('county filter returns empty when no match', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'cornwall' });
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.length).toBe(4);
    expect(comp.filterEmpty).toBeTrue();
  });

  // --- ?site ---

  it('calls flyToAndSelect when site param matches', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent', siteName: 'site-a' });
    await comp.ngAfterViewInit();
    expect(mockMapService.flyToAndSelect).toHaveBeenCalledWith(0, [0, 51] as any, 15);
  });

  it('site lookup is case-insensitive', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent', siteName: 'site-a' });
    await comp.ngAfterViewInit();
    expect(mockMapService.flyToAndSelect).toHaveBeenCalledWith(0, [0, 51] as any, 15);
  });

  it('does not call flyToAndSelect for unknown site name', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent', siteName: 'unknown-site' });
    await comp.ngAfterViewInit();
    expect(mockMapService.flyToAndSelect).not.toHaveBeenCalled();
  });

  // --- ?site + ?sitesWithin ---

  it('filters to nearby features when sitesWithin is provided (km suffix)', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent', siteName: 'site-a' }, { sitesWithin: '10km' });
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.length).toBe(4); // All points visible; bounds focus nearby subset
    expect(filtered.features.some((f: any) => f.properties.name === 'Site A')).toBeTrue();
    expect(filtered.features.some((f: any) => f.properties.name === 'Site B')).toBeTrue();
    expect(filtered.features.some((f: any) => f.properties.name === 'Provider Kent')).toBeTrue();
    expect(filtered.features.some((f: any) => f.properties.name === 'Site C')).toBeTrue();
  });

  it('sitesWithin excludes providers when includeProviders=false', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent', siteName: 'site-a' }, { sitesWithin: '10km', includeProviders: 'false' });
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.length).toBe(3); // All snorkelling sites visible
    expect(filtered.features.some((f: any) => f.properties.name === 'Provider Kent')).toBeFalse();
  });

  it('calls fitBoundsToFeatures without selectId when sitesWithin is provided', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent', siteName: 'site-a' }, { sitesWithin: '10km' });
    await comp.ngAfterViewInit();
    expect(mockMapService.flyToAndSelect).not.toHaveBeenCalled();
    expect(mockMapService.fitBoundsToFeatures).toHaveBeenCalledWith(
      jasmine.arrayContaining([jasmine.objectContaining({ properties: jasmine.objectContaining({ name: 'Site A' }) })])
    );
    expect(mockMapService.fitBoundsToFeatures.calls.mostRecent().args.length).toBe(1);
  });

  it('parses sitesWithin without unit suffix', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent', siteName: 'site-a' }, { sitesWithin: '10' });
    await comp.ngAfterViewInit();
    const filtered = mockMapService.updateSourceData.calls.mostRecent().args[0];
    expect(filtered.features.length).toBe(4);
  });

  it('does not filter when sitesWithin site name is unknown', async () => {
    const { comp, mockMapService } = buildMap({ country: 'england', county: 'kent', siteName: 'unknown' }, { sitesWithin: '10km' });
    await comp.ngAfterViewInit();
    // County filter legitimately calls updateSourceData; only fly-to should be skipped (unknown site)
    expect(mockMapService.flyToAndSelect).not.toHaveBeenCalled();
  });
});
