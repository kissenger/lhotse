

export interface StockItem {
  id: string;
  name: string;
  description: string;
  purchase_note?: string;
  unit_amount: {
      currency_code: string,
      rrp?: number,
      value: number
  },
  dimensions: {
    thickness: number,
    width: number,
    length: number
  },
  isInStock: boolean;    
  images: Array<{
    src: string,
    alt: string
  }>;
  weightInGrams: number;
}

export interface CurrentTemperatureSummary {
  schemaVersion: 1;
  observationDate: string;
  generatedAt: string;
  temperatureC: number;
  baselineTemperatureC: number;
  deviationC: number;
  baselineStartYear: number;
  baselineEndYear: number;
}

/** One month at a point in the wetsuit finder: percentiles of the daily sea temperature over ten years. */
export interface MonthTemperatures {
  month: number;          // 1-12
  lowC: number;           // 10th percentile
  typicalC: number;       // median
  highC: number;          // 90th percentile
  distanceKm: number;     // from the point to the satellite cell these come from
}

/** The wetsuit finder's answer for a point: /api/wetsuit-finder/sea-temperature. */
export interface SeaTemperatureLookup {
  lat: number;
  lon: number;
  firstYear: number;
  lastYear: number;
  source: string;
  months: Array<MonthTemperatures | null>;   // January first; null where no sea within reach had data
}

/** The live sea-temperature chart's data: /api/copernicus/chart-data. Days are 0..364 (no 29 Feb). */
export interface SstChartData extends CurrentTemperatureSummary {
  currentYear: number;
  previousYear: number;
  firstYear: number;
  rankWarmest: number;
  yearsOnRecord: number;
  recordWarmDays: number;
  recordColdDays: number;
  daysAboveNormal: number;
  daysWithData: number;
  currentYearMeanDeviationC: number;
  climatologyMethod?: string;
  days: {
    mean: Array<number | null>;
    low: Array<number | null>;
    high: Array<number | null>;
    current: Array<number | null>;
    previous: Array<number | null>;
  };
  monthly: Array<{ month: number; current: number | null; normal: number; deviation: number | null }>;
  sources: Array<{ name: string; doi: string }>;
}

export type CarouselImages = Array<{
  src: string, 
  alt: string, 
  priority?: boolean, 
  textbox?: {
    header: string, 
    text: string
  }
}>


export interface BasketItem extends Omit<StockItem, 'isInStock'> {
  quantity: number;
}

export interface PayPalShippingOption {
  id: string,
  label: string,
  selected: boolean,
  type: 'SHIPPING',
  amount: {
      currency_code: 'GBP',
      value: number
  }
}

export interface ParcelType {
  packageType: string,
  maxWeight: number,
  maxDimensions: {
    thickness: number,
    width: number,
    length: number
  },
  packaging: {
    weight: number
  },
  services: Array<{
    label: string,
    cost: number
  }>
}

export interface PayPalCreateOrder {
  orderSummary: OrderSummary,
  paypal: {
    intent: {
      intent: string,
      purchase_units: Array<{
          amount: {
              currency_code: string;
              value: number;
              breakdown: {
                  item_total: {
                    currency_code: string,
                    value: number
                  },
                  shipping: {
                      currency_code: string,
                      value: number
                  }
              }
          },
          items: Array<BasketItem>,
          shipping: {
              options: Array<{
                  id: string,
                  label: string,
                  selected: boolean,
                  type: string,
                  amount: {
                      currency_code: string,
                      value: number   
                  }
              }>
          }
      }>
    }
  }

}

export interface OrderItems {
  id: string,
  name: string,
  description: string,
  unit_amount: {
    currency_code: string,
    value: number
  },
  quantity: 1
}
  

export type OrderType = 
  "freeMediaOrder" | 
  "freeMediaOrderDan" |    
  "freeFriendsOrder" | 
  "replacementOrder" | 
  "manualOrder" |
  "retailOrder";

export interface OrderSummary {
  orderNumber?: string;
  payPalOrderId?: string;
  isAction?: boolean;
  discount?: number;
  orderType?: OrderType;
  user: {
    name: string,
    organisation: string,
    email_address: string,
    address: {
      address_line_1: string,
      address_line_2: string,
      admin_area_2: string,
      admin_area_1: string,
      postal_code: string,
      country_code: string,
    },
  },
  discountInfo?: {
    discountCode?: string,
    discountPercent?: number,
    discountValue?: number,
  }
  items: Array<BasketItem> | Array<OrderItems>,
  costBreakdown: {
    items: number,
    shipping: number,
    discount: number,
    total: number,
  },
  endPoint?: string,
  shippingOption: string,
  timeStamps?: {
    orderPatched?: string,
    orderCreated?: string,
    orderCompleted?: string,
    readyToPost?: string,
    posted?: string,
    returned?: string,
    refunded?: string,
    errorCreated?: string,
    postedEmailSent?: string,
    orderCancelled?: string,
    invoiced?: string,
    invoicePaid?: string
  },
  notes?: string
}

// ---------------------------------------------------------------------------
// Organisations directory pipeline types
// ---------------------------------------------------------------------------

interface OrgSocialLinks {
  emails?: string[];
  phones?: string[];
  website?: string;
  instagram?: string | null;
  facebook?: string | null;
  twitter?: string | null;
  youtube?: string | null;
  tiktok?: string | null;
  other_socials?: string[];
}

// generate.rank — ranking/scoring output
export interface OrgGenerateRank {
  status?: 'ranked' | 'error';
  processed_at?: string;
  rank_score?: number;
  british_operations_pass?: boolean;
  active_presence_pass?: boolean;
  criterion_scores?: Record<string, number>;
  criterion_rationale?: Record<string, string>;
  socialLinks?: OrgSocialLinks;
  url_reachable?: boolean;
  reviewer_notes?: string;
  grounding_sources?: string[];
  error?: string;
}

// generate.content — descriptive content output
export interface OrgGenerateContent {
  status?: 'generated' | 'error';
  processed_at?: string;
  description?: string;
  name?: string;
  tags?: string[];
  category?: string;
  url_reachable?: boolean;
  reviewer_notes?: string;
  grounding_sources?: string[];
  error?: string;
}

// generate sub-document — pipeline output, split into rank and content
export interface OrgGenerate {
  rank?: OrgGenerateRank;
  content?: OrgGenerateContent;
}

// discover sub-document — raw Apify data
export interface OrgDiscover {
  title: string;
  website?: string;
  url?: string;
  address?: string;
  neighborhood?: string;
  street?: string;
  city?: string;
  postalCode?: string;
  state?: string;
  countryCode?: string;
  phone?: string;
  phoneUnformatted?: string;
  categoryName?: string;
  categories?: string[];
  totalScore?: number;
  reviewsCount?: number;
  location?: { lat: number; lng: number };
  placeId?: string;
  imageUrl?: string;
  scrapedAt?: string;
  searchString?: string;
  rank?: number;
  isAdvertisement?: boolean;
  temporarilyClosed?: boolean;
  permanentlyClosed?: boolean;
  status?: 'ineligible';
  ineligible_reason?: string;
  processed_at?: string;
}

// Root document — one per organisation, accumulates pipeline stages
export interface OrgDocument {
  _id: string;
  discover: OrgDiscover;
  generate?: OrgGenerate;
  reverse_geo?: any;
  favourite?: { isFavourite?: boolean; [key: string]: any };
}

export type OrgCollectionKey = 'discover' | 'generate';

export interface OrgListItem {
  _id: string;
  title: string;
  city?: string;
  countryCode?: string;
  status?: string;
  rank_score?: number;
  british_operations_pass?: boolean;
  active_presence_pass?: boolean;
  category?: string;
  newContentPendingVerification?: boolean;
  isVerified?: boolean;
  isPublished?: boolean;     // kept for compat — equals isOnMap
  isOnMap?: boolean;         // score >= threshold OR manual publish
  isManualPublish?: boolean; // favourite.forcedPublish flag
  isSuppressed?: boolean;    // favourite.suppressOnMap flag
  flaggedForUpdate?: boolean;
  newContentAvailable?: boolean;
  isFavourite?: boolean;
}

export interface OrgListResponse {
  docs: OrgListItem[];
  total: number;
}

export interface OrgSettings {
  scoringThreshold: number;
}

export interface ShopOutOfOfficePublicSettings {
  active: boolean;
  message: string;
  endDate: string | null;
}

export interface ShopOutOfOfficeAdminSettings extends ShopOutOfOfficePublicSettings {
  rawMessage: string;
  rawEndDate: string | null;
}

// ---------------------------------------------------------------------------

interface ArticleSection {
  title: string;
  content: string;
  sectionLevel?: 'section' | 'subsection';
  imgFname: string;
  imgAlt: string;
  videoUrl: string;
  videoOrientation?: 'landscape' | 'portrait';
  imgCredit: string;
  affiliateLabel?: string;
  affiliateUrl?: string;
  sectionType?: 'cta' | 'affiliate';
  ctaLinks?: Array<{ label: string; url: string }>;
}

interface ArticleReviewAffiliateLink {
  label: string;
  url: string;
}

export interface ArticleReviewCategory {
  name: string;
  value: number;
  summary?: string;
}

interface ArticleReview {
  reviewKind?: 'product' | 'book';
  productName: string;
  brand?: string;
  author?: string;
  publisher?: string;
  isbn?: string;
  imageFname?: string;
  imageAlt?: string;
  imageCredit?: string;
  testingMethod?: string;
  performanceNotes?: string;
  bestFor?: string[];
  ratingValue?: number;
  ratingScale?: number;
  ratingCategories?: ArticleReviewCategory[];
  pros: string[];
  cons: string[];
  affiliateDisclosure?: string;
  affiliateLinks?: ArticleReviewAffiliateLink[];
  priceCurrency?: string;
  priceValue?: number | null;
  availability?: string;
  sku?: string;
}

export class ArticlePost {
  _id: string = '';
  slug: string = '';
  title: string = 'New Post';
  type: 'faq' | 'article' | 'review' = 'faq';
  articleSection: string = '';
  keywords: Array<string> = [];
  subtitle: string = '';
  imgFname: string = '';
  imgAlt: string = '';
  imgCredit: string = '';
  intro: string = '';
  sections: Array<ArticleSection> = [{
    title: '', 
    content: '', 
    sectionLevel: 'section',
    imgFname: '', 
    imgAlt: '', 
    videoUrl: '',
    videoOrientation: 'landscape',
    imgCredit: '',
    affiliateLabel: '',
    affiliateUrl: ''
  }];
  conclusion: string = '';
  createdAt: string = '';
  updatedAt: string = '';
  publishedAt: string = '';
  author?: string;
  review: ArticleReview = {
    reviewKind: 'product',
    productName: '',
    brand: '',
    author: '',
    publisher: '',
    isbn: '',
    imageFname: '',
    imageAlt: '',
    imageCredit: '',
    testingMethod: '',
    performanceNotes: '',
    bestFor: [],
    pros: [],
    cons: [],
    affiliateDisclosure: '',
    affiliateLinks: [],
    priceCurrency: 'GBP',
    priceValue: null,
    availability: '',
    sku: ''
  };
  likes: number = 0;
  isDeleted?: boolean;
  deletedAt?: string | null;
}

export type DeviceOrientation = 'landscape' | 'portrait' | undefined;

export type WidthDescriptor = 'large' | 'small' | undefined;

export type OrderStatus = 
  'orderCreated' | 
  'orderCompleted' | 
  'readyToPost' | 
  'posted' | 
  'returned' | 
  'refunded' |
  'postedEmailSent'|
  'orderCancelled'|
  'invoiced'|
  'invoicePaid';


  export interface AuthUser {
    username: string;
    isServiceProvider?: string;
    email?: string;
    password?: string;
    role?: 'admin' | 'user';
  }


export interface CountyDescriptionAdminItem {
  _id?: string;
  countyName: string;
  countySlug: string;
  description: string;
}

export interface CountyDescriptionUpsertPayload {
  countyName: string;
  description: string;
}

export interface CountryDescriptionAdminItem {
  _id?: string;
  countryName: string;
  countrySlug: string;
  description: string;
}

export interface CountryDescriptionUpsertPayload {
  countryName: string;
  description: string;
}

export class MapFeature {
  _id: string = '';
  showOnMap: 'No' | 'Development' | 'Production' = 'No';
  location: { type: string; coordinates: [number, number] } = { type: 'Point', coordinates: [0, 0] };
  properties: {
    featureType: string;
    symbolSortOrder: number | null;
    name: string;
    region: string;
    imageUrl: string;
    location: {
      country: string;
      region: string;
      district: string;
      place: string;
      locality: string;
      neighborhood: string;
      localityOverride: string;
    };
    description: string;
    categories: string[];
    contact: { name: string; email: string };
    moreInfo: Array<{ title: string; icon: string; url: string; text: string; preferred: boolean }>;
    siteInfo: {
      isCarAccess: boolean;
      parking: { name: string; location: { type: string; coordinates: [number, number] } | null; isPayAndDisplay: boolean; isNationalTrust: boolean };
    };
    researchNotes: {
      isVisited: boolean;
      visitPriority: boolean;
      notes: string;
      links: string[];
      credits: string;
      rating: 'good' | 'ok' | 'poor' | 'not for snorkelling' | '';
    };
  } = {
    featureType: '',
    symbolSortOrder: null,
    name: 'New Site',
    region: '',
    imageUrl: '',
    location: { country: '', region: '', district: '', place: '', locality: '', neighborhood: '', localityOverride: '' },
    description: '',
    categories: [],
    contact: { name: '', email: '' },
    moreInfo: [],
    siteInfo: {
      isCarAccess: false,
      parking: { name: '', location: null, isPayAndDisplay: false, isNationalTrust: false },
    },
    researchNotes: { isVisited: false, visitPriority: false, notes: '', links: [], credits: '', rating: '' },
  };
  createdAt: string = '';
  updatedAt: string = '';
}

