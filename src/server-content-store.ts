/*
  In-memory copy of the public content that pages and public API reads need: published articles
  and the map's sites and organisations. MongoDB stays the source of truth.

  - Change streams on the articles, features and organisations collections mark a dataset stale as
    soon as anything changes, and it reloads in the background. A timer backstops this: data older
    than 10 minutes (1 minute while the change streams are down) is reloaded on the next read.
  - While a reload runs, or while the database is unreachable, reads get the last good copy.
  - Only the first read of an empty dataset waits for the database.
*/
import mongoose from 'mongoose';
import ArticleModel from '../schema/article';
import FeatureModel from '../schema/feature';
import { OrganisationModel } from '../schema/organisations';
import { getMapFeatureCollectionData } from './server-map';

const MAX_AGE_MS = 10 * 60 * 1000;
const MAX_AGE_WITHOUT_STREAMS_MS = 60 * 1000;
const STREAM_RETRY_MS = 30 * 1000;
const RELOAD_DEBOUNCE_MS = 500;
const CHANGE_LISTENER_DEBOUNCE_MS = 5000;

let streamsHealthy = false;

function log(message: string) {
  console.log(`[content-store] ${new Date().toISOString()} ${message}`);
}

class CachedDataset<T> {
  private _value: T | undefined;
  private _loadedAt = 0;
  private _generation = 0;
  private _loadedGeneration = -1;
  private _inflight: Promise<T> | null = null;
  private _reloadTimer: NodeJS.Timeout | null = null;

  constructor(readonly name: string, private readonly _load: () => Promise<T>) {}

  get isLoaded(): boolean {
    return this._value !== undefined;
  }

  /** The current copy, reloading in the background if it is stale; waits only when there is no copy yet. */
  async get(): Promise<T> {
    const maxAge = streamsHealthy ? MAX_AGE_MS : MAX_AGE_WITHOUT_STREAMS_MS;
    const fresh = this._value !== undefined
      && this._loadedGeneration === this._generation
      && Date.now() - this._loadedAt < maxAge;
    if (fresh) {
      return this._value as T;
    }
    if (this._value === undefined && mongoose.connection.readyState !== 1) {
      // Nothing stored and no database: fail now rather than wait for Mongoose to time out.
      throw new Error(`${this.name} not loaded and the database is unavailable`);
    }
    const reload = this.reload();
    if (this._value !== undefined) {
      reload.catch(() => {});
      return this._value;
    }
    return reload;
  }

  /** Marks the copy stale and reloads it shortly (changes often come in bursts). */
  invalidate() {
    this._generation++;
    if (this._reloadTimer) {
      clearTimeout(this._reloadTimer);
    }
    this._reloadTimer = setTimeout(() => {
      this._reloadTimer = null;
      this.reload().catch(() => {});
    }, RELOAD_DEBOUNCE_MS);
  }

  reload(): Promise<T> {
    if (!this._inflight) {
      const generation = this._generation;
      const started = Date.now();
      this._inflight = this._load()
        .then((value) => {
          this._value = value;
          this._loadedAt = Date.now();
          this._loadedGeneration = generation;
          log(`${this.name} loaded in ${Date.now() - started}ms`);
          return value;
        })
        .catch((error) => {
          log(`${this.name} reload failed: ${error?.message || error}`);
          throw error;
        })
        .finally(() => {
          this._inflight = null;
        });
    }
    return this._inflight;
  }
}

/** All published articles, newest first, as plain JSON (ids and dates as the API sends them). */
const publishedArticles = new CachedDataset<any[]>('published articles', async () => {
  const posts = await ArticleModel.find({ publishedAt: { $ne: null } }).sort({ publishedAt: 'descending' }).lean();
  return JSON.parse(JSON.stringify(posts));
});

/** The map's sites and organisations as one GeoJSON FeatureCollection, as get-sites returns it. */
const mapFeatures = new CachedDataset<any>('map features', getMapFeatureCollectionData);

const datasetsByCollection: Array<{ model: mongoose.Model<any>; datasets: CachedDataset<any>[] }> = [
  { model: ArticleModel as unknown as mongoose.Model<any>, datasets: [publishedArticles] },
  { model: FeatureModel as unknown as mongoose.Model<any>, datasets: [mapFeatures] },
  { model: OrganisationModel as unknown as mongoose.Model<any>, datasets: [mapFeatures] },
];

const changeListeners: Array<() => void> = [];
let changeListenerTimer: NodeJS.Timeout | null = null;

/** Runs the change listeners once a burst of changes (say, a bulk import) has settled. */
function notifyChangeListeners() {
  if (changeListenerTimer) {
    clearTimeout(changeListenerTimer);
  }
  changeListenerTimer = setTimeout(() => {
    changeListenerTimer = null;
    changeListeners.forEach((listener) => {
      try { listener(); } catch { /* listeners must not break the stream */ }
    });
  }, CHANGE_LISTENER_DEBOUNCE_MS);
}
const openStreams = new Map<string, mongoose.mongo.ChangeStream>();

function watchCollection(model: mongoose.Model<any>, datasets: CachedDataset<any>[]) {
  const name = model.collection.collectionName;
  if (openStreams.has(name)) {
    return;
  }

  let stream: mongoose.mongo.ChangeStream;
  try {
    stream = model.watch() as unknown as mongoose.mongo.ChangeStream;
  } catch (error: any) {
    log(`could not watch ${name}: ${error?.message || error}`);
    streamsHealthy = false;
    setTimeout(() => watchCollection(model, datasets), STREAM_RETRY_MS);
    return;
  }

  openStreams.set(name, stream);
  streamsHealthy = openStreams.size === datasetsByCollection.length;
  log(`watching ${name} for changes`);

  stream.on('change', () => {
    datasets.forEach((dataset) => dataset.invalidate());
    notifyChangeListeners();
  });

  stream.on('error', (error: any) => {
    log(`change stream on ${name} failed, retrying in ${STREAM_RETRY_MS / 1000}s: ${error?.message || error}`);
    openStreams.delete(name);
    streamsHealthy = false;
    stream.close().catch(() => {});
    // Something may have changed while the stream was down.
    datasets.forEach((dataset) => dataset.invalidate());
    setTimeout(() => watchCollection(model, datasets), STREAM_RETRY_MS);
  });
}

let started = false;

/*
  Starts the change streams once the database is connected, and warms the datasets.
  onChange runs after any watched collection changes (server.ts refreshes its SEO cache).
*/
function startContentStore(onChange?: () => void) {
  if (started) {
    return;
  }
  started = true;
  if (onChange) {
    changeListeners.push(onChange);
  }

  const start = () => {
    datasetsByCollection.forEach(({ model, datasets }) => watchCollection(model, datasets));
    publishedArticles.reload().catch(() => {});
    mapFeatures.reload().catch(() => {});
  };

  if (mongoose.connection.readyState === 1) {
    start();
  }
  mongoose.connection.on('connected', start);
  mongoose.connection.on('reconnected', start);
}

const CARD_FIELDS = ['_id', 'slug', 'title', 'subtitle', 'imgFname', 'imgAlt', 'author', 'keywords', 'type',
  'articleSection', 'likes', 'publishedAt', 'updatedAt', 'createdAt'];
const CARD_REVIEW_FIELDS = ['reviewKind', 'ratingValue', 'ratingScale', 'ratingCategories'];

/** A post reduced to the fields get-published-posts returns (keys absent from the post stay absent). */
function toCard(post: any) {
  const card: any = {};
  for (const key of CARD_FIELDS) {
    if (post[key] !== undefined) card[key] = post[key];
  }
  if (post.review && typeof post.review === 'object') {
    const review: any = {};
    for (const key of CARD_REVIEW_FIELDS) {
      if (post.review[key] !== undefined) review[key] = post.review[key];
    }
    card.review = review;
  }
  return card;
}

function createdAtDescending(a: any, b: any) {
  return Date.parse(b.createdAt || '') - Date.parse(a.createdAt || '');
}

const contentStore = {
  /** Whether articles and map data have been loaded at least once (and can be served without the DB). */
  get isWarm(): boolean {
    return publishedArticles.isLoaded && mapFeatures.isLoaded;
  },

  get hasArticles(): boolean {
    return publishedArticles.isLoaded;
  },

  get hasMapFeatures(): boolean {
    return mapFeatures.isLoaded;
  },

  /** Published-post cards, newest first: what get-published-posts returns. */
  async getPublishedPostCards(): Promise<any[]> {
    return (await publishedArticles.get()).map(toCard);
  },

  /** One published post, or undefined if the store does not have it. */
  async getPublishedPost(slug: string): Promise<any | undefined> {
    return (await publishedArticles.get()).find((post) => post.slug === slug);
  },

  /** Published slugs and titles, newest created first (the order previous/next links follow). */
  async getPublishedSlugs(): Promise<Array<{ slug: string; title?: string }>> {
    return [...(await publishedArticles.get())]
      .sort(createdAtDescending)
      .map((post) => ({ slug: post.slug, title: post.title }));
  },

  async getMapFeatureCollection(): Promise<any> {
    return mapFeatures.get();
  },
};

export { contentStore, startContentStore };
