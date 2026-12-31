import { ChangeDetectorRef, Component, HostListener, OnDestroy, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { HttpService } from '@shared/services/http.service';
import { ArticlePost } from '@shared/types';
import { FormsModule } from "@angular/forms";
import { NgClass } from '@angular/common';
import { KebaberPipe } from '@shared/pipes/kebaber.pipe';
import { ToastService } from '@shared/services/toast.service';
import { errorMessage } from '@shared/utils/error-message';
import { environment } from '@environments/environment';
import { appImageUrl } from '@shared/utils/image-url';
import { AdminDraftStorageService } from '@shared/services/admin-draft-storage.service';

@Component({
  selector: 'app-article-editor',
  standalone: true,
  imports: [NgClass, FormsModule],  
  providers: [KebaberPipe], 
  templateUrl: './article-editor.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './article-editor.component.css'
})

export class ArticleEditorComponent implements OnInit, OnDestroy {

  public baseURL: string = `/articles/`;
  public isDirty: boolean = false;

  public uniqueKeywords: Array<string> = [];
  public articleSectionOptions: string[] = [];
  public newArticleSectionLabel: string = '';
  public selectedPost: ArticlePost = new ArticlePost;
  public askForConfirmation: boolean = false;
  public posts: Array<ArticlePost> = [this.selectedPost];
  public showMarkdownHelp: boolean = false;
  public askForDiscardChanges: boolean = false;
  private _pendingNavAction: (() => void) | null = null;
  private _selectedPostSnapshot: ArticlePost | null = null;
  private _autoSaveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
      private _http: HttpService,
      private _kebaber: KebaberPipe,
      private _cdr: ChangeDetectorRef,
      private _toaster: ToastService,
      private _drafts: AdminDraftStorageService,
    ) {
    }
    
  async ngOnInit() {
    await this.getPosts();
    this._restoreDraft();
    this._startAutoSave();
  }

  ngOnDestroy() {
    this._stopAutoSave();
    this._persistDraft();
  }

  @HostListener('window:visibilitychange')
  onVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      this._persistDraft();
    }
  }

  @HostListener('window:pagehide')
  onPageHide() {
    this._persistDraft();
  }

  ensureReviewModel() {
    this._ensureArticleSection(this.selectedPost);
    if (!this.selectedPost.review) {
      this.selectedPost.review = {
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
        pros: [],
        cons: [],
        affiliateDisclosure: '',
        affiliateLinks: [],
        priceCurrency: 'GBP',
        priceValue: null,
        availability: '',
        sku: ''
      };
    }
    this.selectedPost.review.reviewKind = this.selectedPost.review.reviewKind || 'product';
    this.selectedPost.review.testingMethod = this.selectedPost.review.testingMethod || '';
    this.selectedPost.review.performanceNotes = this.selectedPost.review.performanceNotes || '';
    this.selectedPost.review.pros = this.selectedPost.review.pros || [];
    this.selectedPost.review.cons = this.selectedPost.review.cons || [];
    this.selectedPost.review.affiliateLinks = this.selectedPost.review.affiliateLinks || [];
    this.selectedPost.review.author = this.selectedPost.review.author || '';
    this.selectedPost.review.publisher = this.selectedPost.review.publisher || '';
    this.selectedPost.review.isbn = this.selectedPost.review.isbn || '';
    this.selectedPost.review.imageFname = this.selectedPost.review.imageFname || '';
    this.selectedPost.review.imageAlt = this.selectedPost.review.imageAlt || '';
    this.selectedPost.review.imageCredit = this.selectedPost.review.imageCredit || '';
  }

  get reviewLabel(): 'Product' | 'Book' {
    return this.selectedPost.review?.reviewKind === 'book' ? 'Book' : 'Product';
  }

  get isArticleSectionMissing(): boolean {
    return !this._cleanArticleSection(this.selectedPost.articleSection);
  }

  onTypeChange() {
    this._ensureArticleSection(this.selectedPost);
    if (this.selectedPost.type === 'review') {
      this.ensureReviewModel();
      if (this.selectedPost.review.productName === '') {
        this.selectedPost.review.productName = this.selectedPost.title;
      }
      if (this.selectedPost.keywords.length === 0) {
        this.selectedPost.keywords = this.selectedPost.review.reviewKind === 'book'
          ? ['book review', 'snorkelling book']
          : ['product review', 'snorkelling gear'];
      }
    }
    this._refreshArticleSectionOptions();
    this.isDirty = true;
  }

  onArticleSectionChange(value: string) {
    this.selectedPost.articleSection = this._cleanArticleSection(value);
    this._ensureArticleSection(this.selectedPost);
    this.isDirty = true;
  }

  addArticleSection() {
    const label = this._cleanArticleSection(this.newArticleSectionLabel);
    if (!label) {
      return;
    }

    if (!this.articleSectionOptions.includes(label)) {
      this.articleSectionOptions.push(label);
      this.articleSectionOptions.sort((a, b) => a.localeCompare(b));
    }

    this.selectedPost.articleSection = label;
    this.newArticleSectionLabel = '';
    this.isDirty = true;
  }

  getUniqueKeywords() {
    let kws: Array<string> = [];
    this.posts.forEach(p => {
      p.keywords.forEach(kw => {
        if(kw !== '' && !kws.includes(kw)) {
          kws.push(kw);
        }
      })
    })
    this.uniqueKeywords = kws.sort();
  }

  async getPosts() {
    try {
      const result = await this._http.getAllPosts();
      this.refreshPostList(result);
    } catch (error: any) {
      this._toaster.show(errorMessage(error, 'Could not load posts'), 'error');
    }
  }

  /**
   * Search results show about this many characters of the meta description; the server cuts the
   * subtitle (or a review's summary) to it at a word boundary (summariseForMeta in server.ts).
   */
  readonly metaDescriptionMaxChars = 155;

  private charCount(v: string | undefined): number {
    return v ? v.replace(/\s+/g, ' ').trim().length : 0;
  }

  charCountOver(v: string | undefined, max: number): boolean {
    return this.charCount(v) > max;
  }

  charCountText(v: string | undefined, max: number): string {
    return `${this.charCount(v)} / ${max} characters`;
  }

  wordCountOver(v: string, max: number): boolean {
    return v ? v.split(' ').filter(w => w).length > max : false;
  }

  wordCountText(v: string, max: number): string {
    const count = v ? v.split(' ').filter(w => w).length : 0;
    return `${count} / ${max}`;
  }

  isSectionAltMissing(section: { imgFname?: string; videoUrl?: string; imgAlt?: string }): boolean {
    const hasMedia = !!(section.imgFname?.trim() || section.videoUrl?.trim());
    const hasAlt = !!section.imgAlt?.trim();
    return hasMedia && !hasAlt;
  }

  isYouTubeShortsUrl(value: string): boolean {
    const input = (value || '').trim();
    return input.includes('/shorts/');
  }

  makeSlug() {
    this.selectedPost.slug = this._kebaber.transform(this.selectedPost.title);
    return this.selectedPost.slug;
  }

  onTitleChange(value: string) {
    this.selectedPost.title = value;
    this.makeSlug();
  }

  thumbnailUrl(fname: string): string {
    return appImageUrl(fname, {
      stage: environment.STAGE,
      width: 120,
      height: 120,
      fit: 'cover',
      format: 'webp',
      quality: 55,
    });
  }

  onFormSelect(value: string) {
    if (this.isDirty) {
      this._pendingNavAction = () => {
        this.selectedPost = this.posts.find( (p) => p.slug === value) as ArticlePost;
        this._ensureArticleSection(this.selectedPost);
        this.ensureReviewModel();
        this._captureSelectedPostSnapshot();
        this.isDirty = false;
      };
      this.askForDiscardChanges = true;
      return;
    }
    this.selectedPost = this.posts.find( (p) => p.slug === value) as ArticlePost;
    this._ensureArticleSection(this.selectedPost);
    this.ensureReviewModel();
    this._captureSelectedPostSnapshot();
    this.isDirty = false;
  }

  onNewPost() {
    if (this.isDirty) {
      this._pendingNavAction = () => {
        this.selectedPost = new ArticlePost();
        this._ensureArticleSection(this.selectedPost);
        this.ensureReviewModel();
        this._captureSelectedPostSnapshot();
        this.isDirty = false;
      };
      this.askForDiscardChanges = true;
      return;
    }
    this.selectedPost = new ArticlePost();
    this._ensureArticleSection(this.selectedPost);
    this.ensureReviewModel();
    this._captureSelectedPostSnapshot();
    this.isDirty = false;
  }

  onConfirmDiscard() {
    this.askForDiscardChanges = false;
    this._pendingNavAction?.();
    this._pendingNavAction = null;
  }

  onCancelDiscard() {
    this.askForDiscardChanges = false;
    this._pendingNavAction = null;
    this._cdr.detectChanges();
  }

  moveUp(index: number) {
    if (index === 0) return;
    const s = this.selectedPost.sections;
    [s[index - 1], s[index]] = [s[index], s[index - 1]];
    this.isDirty = true;
  }

  moveDown(index: number) {
    const s = this.selectedPost.sections;
    if (index === s.length - 1) return;
    [s[index], s[index + 1]] = [s[index + 1], s[index]];
    this.isDirty = true;
  }

  addKeyword(event: KeyboardEvent, input: HTMLInputElement) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const kw = input.value.trim();
    if (kw && !this.selectedPost.keywords.includes(kw)) {
      this.selectedPost.keywords = [...this.selectedPost.keywords, kw];
      this.isDirty = true;
    }
    input.value = '';
  }

  addKeywordFromList(value: string, select: HTMLSelectElement) {
    if (value && !this.selectedPost.keywords.includes(value)) {
      this.selectedPost.keywords = [...this.selectedPost.keywords, value];
      this.isDirty = true;
    }
    select.value = '';
  }

  removeKeyword(index: number) {
    this.selectedPost.keywords = this.selectedPost.keywords.filter((_, i) => i !== index);
    this.isDirty = true;
  }

  addReviewListItem(type: 'pros' | 'cons', value: string, input: HTMLInputElement) {
    const trimmed = value.trim();
    if (!trimmed) return;
    this.ensureReviewModel();
    const list = this.selectedPost.review[type] || [];
    this.selectedPost.review[type] = list;
    if (!list.includes(trimmed)) {
      list.push(trimmed);
      this.isDirty = true;
    }
    input.value = '';
  }

  onReviewListKeydown(event: KeyboardEvent, type: 'pros' | 'cons', input: HTMLInputElement) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    this.addReviewListItem(type, input.value, input);
  }

  removeReviewListItem(type: 'pros' | 'cons', index: number) {
    this.ensureReviewModel();
    this.selectedPost.review[type] = (this.selectedPost.review[type] || []).filter((_, i) => i !== index);
    this.isDirty = true;
  }

  addAffiliateLink() {
    this.ensureReviewModel();
    this.selectedPost.review.affiliateLinks?.push({ label: '', url: '' });
    this.isDirty = true;
  }

  removeAffiliateLink(index: number) {
    this.ensureReviewModel();
    this.selectedPost.review.affiliateLinks = (this.selectedPost.review.affiliateLinks || []).filter((_, i) => i !== index);
    this.isDirty = true;
  }

  private _inferOrientationFromVideoInput(value: string): 'landscape' | 'portrait' | null {
    const input = (value || '').trim();
    if (!input) return null;
    if (input.includes('/shorts/')) return 'portrait';
    return null;
  }

  onVideoUrlChange(section: { videoUrl?: string; videoOrientation?: 'landscape' | 'portrait' }): void {
    const inferredOrientation = this._inferOrientationFromVideoInput(section.videoUrl || '');
    if (inferredOrientation) {
      section.videoOrientation = inferredOrientation;
    }
    this.isDirty = true;
  }

  private _normaliseSectionVideosBeforeSave() {
    this.selectedPost.sections = this.selectedPost.sections.map((section) => {
      if (!section.videoUrl) return section;

      const inferredOrientation = this._inferOrientationFromVideoInput(section.videoUrl);

      return {
        ...section,
        videoUrl: section.videoUrl.trim(),
        videoOrientation: section.videoOrientation || inferredOrientation || 'landscape'
      };
    });
  }

  private _normaliseSectionLevelsBeforeSave() {
    this.selectedPost.sections = (this.selectedPost.sections || []).map((section: any) => {
      if (section.sectionType === 'cta' || section.sectionType === 'affiliate') {
        return {
          ...section,
          sectionLevel: undefined,
        };
      }

      return {
        ...section,
        sectionLevel: section.sectionLevel === 'subsection' ? 'subsection' : 'section',
      };
    });
  }

  addQA() {
    this.selectedPost.sections.push({title: "", content: "", sectionLevel: 'section', imgFname: "", imgAlt: "", videoUrl: "", imgCredit: "", affiliateLabel: "", affiliateUrl: ""});
    this.isDirty = true;
  }

  addCtaSection() {
    this.selectedPost.sections.push({
      title: '', content: '', imgFname: '', imgAlt: '', videoUrl: '', imgCredit: '', affiliateLabel: '', affiliateUrl: '',
      sectionType: 'cta',
      ctaLinks: [{ label: '', url: '' }],
    });
    this.isDirty = true;
  }

  addAffiliateSection() {
    this.selectedPost.sections.push({
      title: '', content: '', imgFname: '', imgAlt: '', videoUrl: '', imgCredit: '', affiliateLabel: '', affiliateUrl: '',
      sectionType: 'affiliate',
    });
    this.isDirty = true;
  }

  addCtaLink(sectionIndex: number) {
    const section = this.selectedPost.sections[sectionIndex];
    if (!section.ctaLinks) section.ctaLinks = [];
    section.ctaLinks.push({ label: '', url: '' });
    this.isDirty = true;
  }

  removeCtaLink(sectionIndex: number, linkIndex: number) {
    this.selectedPost.sections[sectionIndex].ctaLinks?.splice(linkIndex, 1);
    this.isDirty = true;
  }

  deleteQA(index: number) {
    this.selectedPost.sections.splice(index, 1);
    this.isDirty = true;
  }

  async onTogglePublish() {
    if (this.selectedPost.publishedAt) {
      this.selectedPost.publishedAt = '';  // sentinel: server will set publishedAt = null
    } else {
      this.selectedPost.publishedAt = 'publish';  // sentinel: server will set publishedAt = now
    }
    this.isDirty = true;
    await this.onSave();
  }

  async onSave() {
    try {
      this._ensureArticleSection(this.selectedPost);
      if (!this.selectedPost.articleSection) {
        this._toaster.show('Please select a article section before saving.', 'warning');
        return;
      }
      const preserveUpdatedAt = this._shouldPreserveUpdatedAt();
      this.ensureReviewModel();
      this._normaliseSectionVideosBeforeSave();
      this._normaliseSectionLevelsBeforeSave();
      if (this.selectedPost.type !== 'review') {
        this.selectedPost.review = {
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
          pros: [],
          cons: [],
          affiliateDisclosure: '',
          affiliateLinks: [],
          priceCurrency: 'GBP',
          priceValue: null,
          availability: '',
          sku: ''
        };
      }
      const slug = this.selectedPost.slug;
      const result = await this._http.upsertPost(this.selectedPost, { preserveUpdatedAt });
      this.refreshPostList(result);
      this.selectedPost = this.posts.find(p => p.slug == slug) as ArticlePost;
      this.ensureReviewModel();
      this._captureSelectedPostSnapshot();
      this.isDirty = false;
      this._drafts.clearDraft('article-editor');
      this._toaster.show('Post saved successfully.', 'success');
    } catch (error: any) {
      this._toaster.show(errorMessage(error, 'Could not save post'), 'error');
    }
  }

  async onYesDelete(areYouSure: boolean = false) {
    if (areYouSure === false) {
      this.askForConfirmation = true;
    }
    else {
      this.askForConfirmation = false;
      try {
        const result = await this._http.deletePost(this.selectedPost._id);
        this.refreshPostList(result);
        this.isDirty = false;
        this._toaster.show('Post deleted.', 'success');
      } catch (error: any) {
        this._toaster.show(errorMessage(error, 'Could not delete post'), 'error');
      }
   }
  }

  onNoDelete() {
    this.askForConfirmation = false;
  }

  refreshPostList(newData: Array<ArticlePost>) {
    newData.sort((a, b) => {
      const aPublished = !!a.publishedAt;
      const bPublished = !!b.publishedAt;
      if (aPublished !== bPublished) return aPublished ? 1 : -1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    this.selectedPost = new ArticlePost;
    this._ensureArticleSection(this.selectedPost);
    this.ensureReviewModel();
    this._captureSelectedPostSnapshot();
    this.posts = [this.selectedPost];
    newData.forEach((post) => this._ensureArticleSection(post));
    this.posts.push(...newData);
    this.getUniqueKeywords();
    this._refreshArticleSectionOptions();
    this._persistDraft();
    this._cdr.detectChanges();
  }

  private _refreshArticleSectionOptions() {
    const sections = new Set<string>();

    this.posts.forEach((post) => {
      const sectionTitle = this._cleanArticleSection(post.articleSection);
      if (sectionTitle) {
        sections.add(sectionTitle);
      }
    });

    this.articleSectionOptions = Array.from(sections).sort((a, b) => a.localeCompare(b));
  }

  private _ensureArticleSection(post: ArticlePost) {
    const explicit = this._cleanArticleSection(post.articleSection);
    post.articleSection = explicit;
    post.sections = (post.sections || []).map((section: any) => ({
      ...section,
      sectionLevel: section.sectionType === 'cta' || section.sectionType === 'affiliate'
        ? undefined
        : (section.sectionLevel === 'subsection' ? 'subsection' : 'section'),
    }));
  }

  private _captureSelectedPostSnapshot() {
    this._selectedPostSnapshot = this._clonePost(this.selectedPost);
    this._persistDraft();
  }

  private _startAutoSave() {
    this._stopAutoSave();
    this._autoSaveTimer = setInterval(() => {
      if (this.isDirty) {
        this._persistDraft();
      }
    }, 5000);
  }

  private _stopAutoSave() {
    if (this._autoSaveTimer) {
      clearInterval(this._autoSaveTimer);
      this._autoSaveTimer = null;
    }
  }

  private _persistDraft() {
    this._drafts.saveDraft('article-editor', {
      selectedPost: this.selectedPost,
      isDirty: this.isDirty,
      posts: this.posts,
      articleSectionOptions: this.articleSectionOptions,
      uniqueKeywords: this.uniqueKeywords,
      newArticleSectionLabel: this.newArticleSectionLabel,
    });
  }

  private _restoreDraft() {
    const draft = this._drafts.loadDraft<{
      selectedPost: ArticlePost;
      isDirty: boolean;
      posts: ArticlePost[];
      articleSectionOptions: string[];
      uniqueKeywords: string[];
      newArticleSectionLabel: string;
    }>('article-editor');

    if (!draft) {
      return;
    }

    this.selectedPost = draft.selectedPost ? this._clonePost(draft.selectedPost) as ArticlePost : new ArticlePost();
    this._ensureArticleSection(this.selectedPost);
    this.ensureReviewModel();
    this.isDirty = draft.isDirty;
    this.newArticleSectionLabel = draft.newArticleSectionLabel ?? '';
    this._captureSelectedPostSnapshot();
    this._cdr.detectChanges();
  }

  private _clonePost(post: ArticlePost | null): ArticlePost | null {
    if (!post) {
      return null;
    }

    return JSON.parse(JSON.stringify(post)) as ArticlePost;
  }

  private _shouldPreserveUpdatedAt(): boolean {
    if (!this.selectedPost._id || !this._selectedPostSnapshot) {
      return false;
    }

    const originalSection = this._cleanArticleSection(this._selectedPostSnapshot.articleSection);
    const currentSection = this._cleanArticleSection(this.selectedPost.articleSection);

    if (originalSection === currentSection) {
      return false;
    }

    return this._getPostStateIgnoringSection(this._selectedPostSnapshot) === this._getPostStateIgnoringSection(this.selectedPost);
  }

  private _getPostStateIgnoringSection(post: ArticlePost | null): string {
    if (!post) {
      return '';
    }

    const clone = this._clonePost(post) as any;
    delete clone.articleSection;
    delete clone.updatedAt;
    delete clone.createdAt;

    return JSON.stringify(clone);
  }

  private _cleanArticleSection(value?: string): string {
    return (value || '').trim();
  }
}