import { NewsletterSignupComponent } from '@shared/components/newsletter-signup/newsletter-signup.component';
import { RouterLink } from '@angular/router';
import { isPlatformBrowser, NgOptimizedImage } from '@angular/common';
import { AfterViewInit, Component, ElementRef, Inject, OnDestroy, PLATFORM_ID, QueryList, ViewChildren, ChangeDetectionStrategy } from '@angular/core';
import { Subscription } from 'rxjs';
import { ScreenService } from        '@shared/services/screen.service';
import { HttpService } from          '@shared/services/http.service';
import { ArticlePost } from             '@shared/types';
import { faqFragment, faqItems, faqPreviewExcerpt, featuredFaqQuestions, type FaqItem } from '@shared/faq-data';
import { SlideshowComponent } from   '@pages/public/main/home/slideshow/slideshow.component';
import { PartnersComponent } from    '@pages/public/main/home/partners/partners.component';
import { ArticleCardComponent } from    '@pages/public/main/article/article-card/article-card.component';
import { environment } from          '@environments/environment';
import { shopItems } from            '@shared/globals';
import { IdleSchedulerService } from '@shared/services/idle-scheduler.service';
import { appImageUrl } from          '@shared/utils/image-url';

@Component({
  standalone: true,
  imports: [
    SlideshowComponent, PartnersComponent, ArticleCardComponent,
    RouterLink, NgOptimizedImage, NewsletterSignupComponent
],
  selector: 'app-home',
  templateUrl: './home.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./home.component.css']
})

export class HomeComponent implements AfterViewInit, OnDestroy {

  readonly shopPreviewItems = (shopItems || []).slice(0, 2).map((item: any) => ({
    id: item.id,
    name: item.name,
    description: item.description,
    imageSrc: item.images?.[0]?.src ?? '',
    imageAlt: item.images?.[0]?.alt ?? item.name,
  }));

  @ViewChildren('window') windows!: QueryList<ElementRef>;

  public articlePreviewLoading = true;
  public faqPreviewLoading = true;
  public latestArticlePreviews: ArticlePost[] = [];
  public faqPreviewItems: Array<FaqItem & { fragment: string; excerpt: string }> = [];
  private _subs: Subscription[] = [];
  private _cancelNonCriticalTask?: () => void;
  private readonly _isBrowser: boolean;
  private readonly _faqItemsByQuestion = new Map(faqItems.map((item) => [item.question, item] as const));

  readonly panelConfig: Record<string, { path: string }> = {
    windowOne:   { path: "photos/parallax/scorpionfish-photographed-while-snorkelling-in-cornwall" },
    windowTwo:   { path: "photos/parallax/cuddling-crabs-snorkelling-scotland-britain" },
    windowThree: { path: "photos/parallax/child-in-snorkelling-gear-scotland" },
    windowFour:  { path: "photos/parallax/dahlia-anemone-snorkelling-dorset-britain" },
    windowFive:  { path: "photos/parallax/scorpionfish-photographed-while-snorkelling-in-cornwall" },
    windowSix:   { path: "photos/parallax/cuddling-crabs-snorkelling-scotland-britain" },
  }

  constructor(
    @Inject(PLATFORM_ID) private platformId: any,
    private _screen: ScreenService,
    private _http: HttpService,
    @Inject(IdleSchedulerService) private _idleScheduler: IdleSchedulerService,
  ) {
    this._isBrowser = isPlatformBrowser(this.platformId);

    // Cards the server fetched for this page (or already fetched in the browser): render them straight away.
    const available = this._http.getAvailablePublishedPosts();
    if (available) {
      this.latestArticlePreviews = available.slice(0, 3);
      this.articlePreviewLoading = false;
    }
  }

  ngAfterViewInit() {
    // Overlay removed. Keep cookie-setting lines commented for future reuse.
    // if (this._isBrowser) {
    //   document.cookie = `sn_visited=1; max-age=${60 * 60 * 24 * 365}; path=/; SameSite=Lax`;
    // }

    // Fetch dynamic preview content immediately so the home previews appear quickly.
    this._loadLatestArticlePreviews();
    this._loadFaqPreviewItems();

    // Keep background image setup as non-critical work.
    this._cancelNonCriticalTask = this._idleScheduler.schedule(() => {
      this.loadBackgroundImages();
    });

    if (!this._isBrowser) {
      return;
    }

    // Watch for deferred section mounts and load newly rendered backgrounds.
    this._subs.push(this.windows.changes.subscribe(() => {
      this._loadAllWindowBackgrounds();
    }));

    this._loadAllWindowBackgrounds();
 
    this._subs.push(this._screen.resize.subscribe((hasOrientationChanged) => {
      if (hasOrientationChanged) {
        this.loadBackgroundImages();
      }
    }));

  }

  private async _loadLatestArticlePreviews() {
    if (!this._isBrowser) {
      this.articlePreviewLoading = false;
      return;
    }
    if (this.latestArticlePreviews.length > 0) {
      return;
    }

    try {
      const posts = await this._http.getPublishedPosts();
      this.latestArticlePreviews = (posts as ArticlePost[]).slice(0, 3);
    } catch {
      this.latestArticlePreviews = [];
    } finally {
      this.articlePreviewLoading = false;
    }
  }

  private _loadFaqPreviewItems() {
    const selected = featuredFaqQuestions
      .map((question) => this._faqItemsByQuestion.get(question))
      .filter((item): item is FaqItem => item !== undefined)
      .map((item) => ({
        ...item,
        fragment: faqFragment(item.question),
        excerpt: faqPreviewExcerpt(item.answer, 170),
      }));

    this.faqPreviewItems = selected;
    this.faqPreviewLoading = false;
  }

  private _loadAllWindowBackgrounds() {
    this.windows.forEach(w => {
      if (!w.nativeElement.style.backgroundImage) {
        this._loadWindowBackground(w.nativeElement);
      }
    });
  }

  private _loadWindowBackground(el: HTMLElement) {
    if (!this._isBrowser) return;

    const panel = this.panelConfig[el.id];
    if (!panel) return;
    const orientation = this._screen.deviceOrientation;
    const dpr = Math.min(window.devicePixelRatio ?? 1, 2);
    const width = Math.round(this._screen.width * dpr);
    const height = Math.round(this._screen.height * 0.8 * dpr);
    const url = appImageUrl(`${panel.path}-${orientation}.webp`, {
      stage: environment.STAGE,
      width,
      height,
      format: 'webp',
      fit: 'cover',
      quality: 40,
    });
    el.style.backgroundImage = `url('${url}')`;
    el.style.backgroundSize = 'cover';
    el.style.backgroundPosition = 'center';
  }

  // Called on orientation change: reload already-visible panels and re-observe the rest.
  loadBackgroundImages() {
    this.windows.forEach(w => {
      if (w.nativeElement.style.backgroundImage) {
        w.nativeElement.style.backgroundImage = '';
      }
    });
    this._loadAllWindowBackgrounds();
  }

  ngOnDestroy() {
    this._subs.forEach((sub) => sub.unsubscribe());
    this._cancelNonCriticalTask?.();
  }

}