import { NewsletterSignupComponent } from '@shared/components/newsletter-signup/newsletter-signup.component';
import { ChangeDetectorRef, Component, Inject, OnDestroy, OnInit, PLATFORM_ID, ChangeDetectionStrategy, REQUEST, REQUEST_CONTEXT, TransferState, inject, makeStateKey } from '@angular/core';
import { HttpService } from '@shared/services/http.service';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Subscription, combineLatest, filter, switchMap, tap } from 'rxjs';
import { ArticlePost } from '@shared/types';
import { CommonModule, NgOptimizedImage, isPlatformBrowser } from '@angular/common';
import { KebaberPipe } from '@shared/pipes/kebaber.pipe';
import { HtmlerPipe } from '@shared/pipes/htmler.pipe';
import { SanitizerPipe } from '@shared/pipes/sanitizer.pipe';
import { LoaderComponent } from '@shared/components/loader/loader.component';
import { AffiliateBoxComponent } from '../../../../../shared/affiliate-box/affiliate-box.component';
import { stage } from '@shared/globals';
import { DomSanitizer } from '@angular/platform-browser';
import { buildYouTubeEmbedUrl } from '@shared/utils/youtube-url';
import { appImageUrl } from '@shared/utils/image-url';
import { environment } from '@environments/environment';
import { SstChartComponent } from '@shared/components/sst-chart/sst-chart.component';
import { WetsuitFinderComponent } from '@shared/components/wetsuit-finder/wetsuit-finder.component';

const LIVE_SST_PLOT_PATH = '/api/copernicus/current-temperature-plot';
/** A section whose image is this path shows the interactive wetsuit finder. */
const WETSUIT_FINDER_PATH = '/api/wetsuit-finder';

/** Article plus previous/next links: what get-post-by-slug and get-last-and-next-slugs return together. */
type ArticlePageData = {
  slug: string;
  article: any;
  lastSlug?: string;
  nextSlug?: string;
  lastTitle?: string;
  nextTitle?: string;
};

/** Carries the server-fetched article to the browser so it does not fetch it again. */
const ARTICLE_PAGE_STATE = makeStateKey<ArticlePageData>('articlePage');

@Component({
  selector: 'app-post-shower',
  standalone: true,
  providers: [HtmlerPipe, SanitizerPipe, KebaberPipe],
  templateUrl: './post-shower.component.html',
  styleUrl: './post-shower.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [KebaberPipe, SanitizerPipe, CommonModule, RouterLink, NgOptimizedImage, LoaderComponent, AffiliateBoxComponent, SstChartComponent, WetsuitFinderComponent, NewsletterSignupComponent]
})

export class PostShowerComponent implements OnDestroy, OnInit {
  post: ArticlePost;
  isReadyToLoad: boolean;
  loadingState: 'loading' | 'failed' | 'success' = 'loading';
  nextSlug: string;
  lastSlug: string = '';
  nextTitle: string = '';
  lastTitle: string = '';
  stage: any = stage;
  showUpdatedAt: boolean = false;
  likeCount: number = 0;
  hasLiked: boolean = false;
  isPreview: boolean = false;
  isAdminHost: boolean = false;
  reviewTestingMethodHtml: string = '';
  reviewPerformanceNotesHtml: string = '';
  affiliateDisclosureHtml: string = '';
  showFloatingBackToContents: boolean = false;
  private readonly _portraitSectionImages = new Set<string>();
  private readonly _isBrowser: boolean;
  private _routeSubs: Subscription | undefined;
  private _contentsObserver?: IntersectionObserver;
  private _footerObserver?: IntersectionObserver;
  private _contentsObserverRetryTimer?: number;
  private _hasSeenContentsInViewport: boolean = false;
  private _isBelowContents: boolean = false;
  private _isFooterInViewport: boolean = false;
  private readonly _hostname: string;
  private readonly _transferState = inject(TransferState);
  private readonly _requestContext = inject(REQUEST_CONTEXT, { optional: true }) as { articlePage?: ArticlePageData } | null;
  /** Slug rendered from server data; its first route emission is skipped instead of refetched. */
  private _renderedFromServerSlug: string | null = null;

  constructor(
    private _http: HttpService,
    private _route: ActivatedRoute,
    private _htmler: HtmlerPipe,
    private _kebaber: KebaberPipe,
    private _router: Router,
    private sanitizer: DomSanitizer,
    private _cdr: ChangeDetectorRef,
    @Inject(PLATFORM_ID) platformId: object
  ) {
    this.post = new ArticlePost();
    this.isReadyToLoad = false;
    this.nextSlug = '';
    this.lastSlug = '';
    this.nextTitle = '';
    this.lastTitle = '';
    this.stage = stage;
    this._isBrowser = isPlatformBrowser(platformId);
    this._hostname = this._isBrowser
      ? window.location.hostname.toLowerCase()
      : PostShowerComponent._requestHostname(inject(REQUEST, { optional: true }));
  }

  private static _requestHostname(request: Request | null): string {
    try {
      return request ? new URL(request.url).hostname.toLowerCase() : '';
    } catch {
      return '';
    }
  }

  private async _fetchPost(slug: string): Promise<any> {
    if (this.isPreview) {
      const postResult = await Promise.race([
        this._http.getPostBySlug(slug, true),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 15000))
      ]);
      return { ...postResult, nextSlug: '', lastSlug: '' };
    }

    const postResult = await Promise.race([
      this._http.getPostBySlug(slug, false),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 15000))
    ]);

    let slugResult: { nextSlug?: string; lastSlug?: string; nextTitle?: string; lastTitle?: string } = {};
    try {
      slugResult = await Promise.race([
        this._http.getLastAndNextSlugs(slug),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000))
      ]);
    } catch {
      // Keep the article page renderable if the adjacent-slugs call fails or times out.
      slugResult = { nextSlug: '', lastSlug: '', nextTitle: '', lastTitle: '' };
    }

    return { ...postResult, ...slugResult };
  }

  private _resolveImagePath(path: string): string {
    const rawPath = (path || '').trim();
    if (!rawPath) return '';
    if (/^(https?:)?\/\//i.test(rawPath) || rawPath.startsWith('/api/') || rawPath.startsWith('data:') || rawPath.startsWith('blob:')) {
      return rawPath;
    }

    const normalized = rawPath.replace(/^\/+/, '');

    // Keep already-transformed Cloudflare paths untouched.
    if (normalized.startsWith('cdn-cgi/image/')) {
      return `/${normalized}`;
    }

    // Localhost plain <img src> needs explicit /assets paths.
    if (this.usePlainSrcImages || this.isPreview) {
      const withoutAssetsPrefix = normalized.replace(/^assets\//, '');
      return `/assets/${withoutAssetsPrefix}`;
    }

    return appImageUrl(rawPath, { stage: environment.STAGE });
  }

  /** A section image that is the live sea-temperature plot is drawn as the live chart instead. */
  isLiveSstPlot(imgFname: string | undefined): boolean {
    return (imgFname ?? '').split('?')[0] === LIVE_SST_PLOT_PATH;
  }

  /** A section image of /api/wetsuit-finder is drawn as the interactive wetsuit finder. */
  isWetsuitFinder(imgFname: string | undefined): boolean {
    return (imgFname ?? '').trim().split('?')[0] === WETSUIT_FINDER_PATH;
  }

  get heroImageSrc(): string {
    return this._resolveImagePath(this.post.imgFname || '');
  }

  sectionImageSrc(path: string): string {
    return this._resolveImagePath(path || '');
  }

  private _sectionImageKey(path: string): string {
    return (path || '').trim().replace(/^\/+/, '').replace(/^assets\//, '');
  }

  isPortraitSectionImage(path: string): boolean {
    const key = this._sectionImageKey(path);
    return key ? this._portraitSectionImages.has(key) : false;
  }

  onSectionImageLoaded(event: Event, path: string): void {
    const key = this._sectionImageKey(path);
    if (!key) {
      return;
    }

    const img = event.target as HTMLImageElement | null;
    if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      return;
    }

    if (img.naturalHeight > img.naturalWidth) {
      this._portraitSectionImages.add(key);
    } else {
      this._portraitSectionImages.delete(key);
    }
  }

  get reviewImageSrc(): string {
    return this._resolveImagePath(this.post.review?.imageFname || '');
  }

  get reviewImageAltText(): string {
    const review = this.post.review as any;
    return (review?.imageAlt || review?.imgAlt || review?.productName || this.post.title || '').trim();
  }

  get reviewImageCreditText(): string {
    const review = this.post.review as any;
    return (review?.imageCredit || review?.imgCredit || '').trim();
  }

  get usePlainSrcImages(): boolean {
    // Uses the request's host on the server too, so server and browser render the same image markup.
    const host = this._hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  }

  get isReviewPost(): boolean {
    return this.post.type === 'review';
  }

  get reviewLabel(): 'Book' | 'Product' {
    return this.post.review?.reviewKind === 'book' ? 'Book' : 'Product';
  }

  get isBookReview(): boolean {
    return this.post.review?.reviewKind === 'book';
  }

  get isProductReview(): boolean {
    return !this.isBookReview;
  }

  sectionAffiliateUrl(section: any): string | null {
    const url = (section?.affiliateUrl || '').trim();
    return url || null;
  }

  sectionAffiliateLabel(section: any): string {
    const label = (section?.affiliateLabel || '').trim();
    return label || 'View offer';
  }

  get showContents(): boolean {
    const contentSections = (this.post.sections || []).filter((section: any) => section.sectionType !== 'cta' && section.sectionType !== 'affiliate');
    if (contentSections.length === 0) {
      return false;
    }
    if (contentSections.length === 1 && !(contentSections[0]?.title || '').trim()) {
      return false;
    }
    return true;
  }

  private _normaliseReviewModel(review: any) {
    const defaults = new ArticlePost().review;
    const model = {
      ...defaults,
      ...(review || {}),
      bestFor: Array.isArray(review?.bestFor) ? review.bestFor.filter((x: any) => !!x) : [],
      pros: Array.isArray(review?.pros) ? review.pros.filter((x: any) => !!x) : [],
      cons: Array.isArray(review?.cons) ? review.cons.filter((x: any) => !!x) : [],
      affiliateLinks: Array.isArray(review?.affiliateLinks) ? review.affiliateLinks.filter((x: any) => !!x?.label && !!x?.url) : []
    };
    return model;
  }

    ngOnInit() {
      const slug: string = this._route.snapshot.params['slug'];
      const isPreview = this._route.snapshot.queryParamMap.has('preview');

      if (!this._isBrowser) {
        // Render the article from data the server fetched (see getArticleRenderContext in server.ts).
        // Without it, render the loading state and let the browser fetch, as before.
        const data = this._requestContext?.articlePage;
        if (!isPreview && data?.article && data.slug === slug) {
          this._transferState.set(ARTICLE_PAGE_STATE, data);
          this._applyResult(data);
        }
        return;
      }

      this.isAdminHost = window.location.hostname.startsWith('admin.');

      // Same data the server rendered with: apply it before the first render so hydration matches.
      const transferred = this._transferState.get(ARTICLE_PAGE_STATE, null);
      if (transferred) {
        this._transferState.remove(ARTICLE_PAGE_STATE);
        if (!isPreview && transferred.slug === slug) {
          this._applyResult(transferred);
          this._renderedFromServerSlug = slug;
        }
      }

      this._routeSubs = combineLatest([this._route.params, this._route.queryParamMap])
        .pipe(
          filter(([params, queryParamMap]) => {
            const alreadyRendered = this._renderedFromServerSlug !== null
              && params['slug'] === this._renderedFromServerSlug
              && !queryParamMap.has('preview');
            this._renderedFromServerSlug = null;
            return !alreadyRendered;
          }),
          tap(([_, queryParamMap]) => {
            this.isPreview = queryParamMap.has('preview');
            this.isReadyToLoad = false;
            this.loadingState = 'loading';
            this._cdr.detectChanges();
          }),
          switchMap(async ([params]: [{ [key: string]: string }, any]) => {
            const slug = params['slug'];
            return this._fetchPost(slug);
          })
        )
        .subscribe({
          next: (result: any) => {
            if (!result || !result.article) {
              this._router.navigateByUrl(`${this._router.url}/404`);
              return;
            }

            // Preview links become redundant once the article is published; send visitors to the canonical URL.
            if (this.isPreview && result.article.publishedAt) {
              this._router.navigate(['/articles', result.article.slug], { replaceUrl: true });
              return;
            }

            this._applyResult(result);
            this._cdr.detectChanges();
          },
          error: () => {
            this.loadingState = 'failed';
            this._cdr.detectChanges();
          }
        });
    }

    /** Puts a fetched (or server-provided) article on the page. Does not modify `result`. */
    private _applyResult(result: any) {
      const article = result.article;
      this.post = { ...article };
      this.post.review = this._normaliseReviewModel(article.review);
      this.reviewTestingMethodHtml = this._htmler.transform(this.post.review.testingMethod || '');
      this.reviewPerformanceNotesHtml = this._htmler.transform(this.post.review.performanceNotes || '');
      this.affiliateDisclosureHtml = this._htmler.transform(this.post.review.affiliateDisclosure || '');
      this.post.intro = this._htmler.transform(article.intro ?? '');
      this.post.conclusion = this._htmler.transform(article.conclusion ?? '');
      this.post.sections = (article.sections ?? []).map((s: any) => ({
        title: s.title ?? '',
        content: this._htmler.transform(s.content ?? ''),
        sectionLevel: s.sectionType === 'cta' || s.sectionType === 'affiliate'
          ? undefined
          : (s.sectionLevel === 'subsection' ? 'subsection' : 'section'),
        imgFname: s.imgFname ?? '',
        imgAlt: s.imgAlt ?? '',
        imgCredit: s.imgCredit ?? '',
        affiliateLabel: s.affiliateLabel ?? '',
        affiliateUrl: s.affiliateUrl ?? '',
        videoUrl: !!s.videoUrl ? this.sanitizer.bypassSecurityTrustResourceUrl(buildYouTubeEmbedUrl(s.videoUrl)) : '',
        videoOrientation: s.videoOrientation ?? 'landscape',
        sectionType: s.sectionType,
        ctaLinks: s.ctaLinks
      }));
      this.nextSlug = result.nextSlug ?? '';
      this.lastSlug = result.lastSlug ?? '';
      this.nextTitle = result.nextTitle ?? '';
      this.lastTitle = result.lastTitle ?? '';
      this.isReadyToLoad = true;
      this.loadingState = 'success';
      this.likeCount = this.post.likes ?? 0;
      this.hasLiked = this._isBrowser && this.likeCount > 0 && this._hasLikedInStorage(this.post.slug);
      const publishedDate = this.post.publishedAt ? new Date(this.post.publishedAt) : null;
      const updatedDate = new Date(this.post.updatedAt);
      this.showUpdatedAt = publishedDate !== null && (
        updatedDate.getFullYear() !== publishedDate.getFullYear() ||
        updatedDate.getMonth() !== publishedDate.getMonth()
      );
      this._setupContentsObserver();
    }

    onRetry() {
      this.isPreview = this._route.snapshot.queryParamMap.has('preview');
      this.loadingState = 'loading';
      this.isReadyToLoad = false;
      const slug = this._route.snapshot.params['slug'];
      this._fetchPost(slug).then((result: any) => {
        if (!result || !result.article) {
          this._router.navigateByUrl(`${this._router.url}/404`);
          return;
        }
        this._applyResult(result);
        this._cdr.detectChanges();
      }).catch(() => {
        this.loadingState = 'failed';
        this._cdr.detectChanges();
      });
    }

    ctaLinkPath(url: string): string {
      return url.split('?')[0];
    }

    ctaLinkParams(url: string): Record<string, string> | null {
      const qs = url.split('?')[1];
      if (!qs) return null;
      return Object.fromEntries(new URLSearchParams(qs).entries());
    }

    ngOnDestroy() {
      this._teardownContentsObserver();
      this._teardownFooterObserver();
      this._routeSubs?.unsubscribe();
    }

    private _setupContentsObserver() {
      if (!this._isBrowser) {
        return;
      }

      this._teardownContentsObserver();
      this._teardownFooterObserver();

      if (!this.showContents) {
        this._hasSeenContentsInViewport = false;
        this._isBelowContents = false;
        this._isFooterInViewport = false;
        this.showFloatingBackToContents = false;
        return;
      }

      this._hasSeenContentsInViewport = false;
      this._isBelowContents = false;
      this._isFooterInViewport = false;

      // Wait for deferred template flush so the contents anchor is present in the DOM.
      requestAnimationFrame(() => {
        const contentsEl = document.getElementById('contents');
        const footerEl = document.getElementById('footer');
        if (!contentsEl) {
          this._contentsObserverRetryTimer = window.setTimeout(() => {
            this._setupContentsObserver();
          }, 180);
          return;
        }

        this._contentsObserver = new IntersectionObserver(
          ([entry]) => {
            if (entry.isIntersecting) {
              this._hasSeenContentsInViewport = true;
              this._isBelowContents = false;
            } else {
              this._isBelowContents = entry.boundingClientRect.top < 0;
            }
            this._syncFloatingBackToContents();
            this._cdr.detectChanges();
          },
          {
            root: null,
            threshold: 0,
          }
        );

        this._contentsObserver.observe(contentsEl);

        if (footerEl) {
          this._footerObserver = new IntersectionObserver(
            ([entry]) => {
              this._isFooterInViewport = entry.isIntersecting;
              this._syncFloatingBackToContents();
              this._cdr.detectChanges();
            },
            {
              root: null,
              threshold: 0,
            }
          );
          this._footerObserver.observe(footerEl);
        }
      });
    }

    private _teardownContentsObserver() {
      this._contentsObserver?.disconnect();
      this._contentsObserver = undefined;
      if (this._contentsObserverRetryTimer !== undefined) {
        clearTimeout(this._contentsObserverRetryTimer);
        this._contentsObserverRetryTimer = undefined;
      }
    }

    private _teardownFooterObserver() {
      this._footerObserver?.disconnect();
      this._footerObserver = undefined;
    }

    private _syncFloatingBackToContents() {
      this.showFloatingBackToContents = this._hasSeenContentsInViewport && this._isBelowContents && !this._isFooterInViewport;
    }

    async onLike() {
      if (this.hasLiked) return;
      try {
        const res = await this._http.likePost(this.post.slug);
        this.likeCount = res.likes;
        this.hasLiked = true;
        this._saveLikeToStorage(this.post.slug);
        this._cdr.detectChanges();
      } catch {
        // Silently fail — don't break the page for a like
      }
    }

    private _hasLikedInStorage(slug: string): boolean {
      try {
        const liked: string[] = JSON.parse(localStorage.getItem('sn_liked_posts') || '[]');
        return liked.includes(slug);
      } catch { return false; }
    }

    private _saveLikeToStorage(slug: string) {
      try {
        const liked: string[] = JSON.parse(localStorage.getItem('sn_liked_posts') || '[]');
        if (!liked.includes(slug)) {
          liked.push(slug);
          localStorage.setItem('sn_liked_posts', JSON.stringify(liked));
        }
      } catch { /* ignore */ }
    }
  }
