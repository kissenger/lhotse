import { TestBed } from '@angular/core/testing';
import { ArticleComponent } from './article.component';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { ActivatedRoute } from '@angular/router';
import { ArticlePost } from '@shared/types';
import { HttpService } from '@shared/services/http.service';
import { PLATFORM_ID } from '@angular/core';

function makePost(sectionTitle = '', title = '', subtitle = ''): ArticlePost {
  const p = new ArticlePost();
  p.articleSection = sectionTitle;
  p.title = title;
  p.subtitle = subtitle;
  p.slug = title.toLowerCase().replace(/\s+/g, '-');
  return p;
}

describe('ArticleComponent', () => {
  let comp: ArticleComponent;
  let mockHttp: jasmine.SpyObj<Pick<HttpService, 'getPublishedPosts' | 'getAvailablePublishedPosts'>>;

  beforeEach(async () => {
    mockHttp = jasmine.createSpyObj('HttpService', ['getPublishedPosts', 'getAvailablePublishedPosts']);
    mockHttp.getPublishedPosts.and.returnValue(Promise.resolve([]));
    mockHttp.getAvailablePublishedPosts.and.returnValue(null);

    await TestBed.configureTestingModule({
      imports: [ArticleComponent, HttpClientTestingModule, RouterTestingModule],
      providers: [
        { provide: ActivatedRoute, useValue: { snapshot: { params: {}, paramMap: { get: () => null } }, paramMap: { get: () => null } } },
        { provide: HttpService, useValue: mockHttp },
        { provide: PLATFORM_ID, useValue: 'server' }  // skip ngOnInit HTTP call
      ]
    }).compileComponents();
    const f = TestBed.createComponent(ArticleComponent);
    comp = f.componentInstance;
  });

  afterEach(() => TestBed.resetTestingModule());

  it('creates article component', () => {
    expect(comp).toBeTruthy();
  });

  it('renders server-provided cards on the server without fetching', () => {
    mockHttp.getAvailablePublishedPosts.and.returnValue([makePost('News', 'Project update'), makePost('Reviews', 'Mask review')]);
    comp.ngOnInit();
    expect(comp.loadingState).toBe('success');
    expect(comp.allPosts.length).toBe(2);
    expect(comp.contentsSections.map((s) => s.slug)).toEqual(['news', 'reviews']);
    expect(mockHttp.getPublishedPosts).not.toHaveBeenCalled();
  });

  it('stays in the loading state on the server without server-provided cards', () => {
    comp.ngOnInit();
    expect(comp.loadingState).toBe('loading');
  });

  // --- grouping ---

  it('groups posts into configured categories in order', () => {
    const posts = [
      makePost('Snorkelling Sites', 'Best bay for beginners'),
      makePost('News', 'Project update'),
      makePost('Reviews', 'Mask review'),
      makePost('Science and Nature', 'Sea slugs and habitat'),
      makePost('British Snorkelling', 'How to start snorkelling')
    ];

    const grouped = (comp as any)._groupPosts(posts);
    expect(grouped.map((g: any) => g.slug)).toEqual([
      'snorkelling-sites',
      'news',
      'reviews',
      'science-and-nature',
      'british-snorkelling'
    ]);
    expect(grouped[0].posts.length).toBe(1);
    expect(grouped[1].posts.length).toBe(1);
    expect(grouped[2].posts.length).toBe(1);
    expect(grouped[3].posts.length).toBe(1);
    expect(grouped[4].posts.length).toBe(1);
  });

  it('keeps custom sections grouped by the exact stored title', () => {
    const post = makePost('Snorkelling Gear', 'Weekend snorkel notes');
    const grouped = (comp as any)._groupPosts([post]);
    const customSection = grouped.find((section: any) => section.title === 'Snorkelling Gear');

    expect(customSection).toEqual(jasmine.objectContaining({
      title: 'Snorkelling Gear',
      slug: 'snorkelling-gear'
    }));
  });

  it('contentsSections excludes empty categories', () => {
    comp.groupedPosts = [
      { title: 'News', slug: 'news', description: 'x', posts: [makePost('News', 'n')] },
      { title: 'Reviews', slug: 'product-reviews', description: 'y', posts: [] }
    ];
    expect(comp.contentsSections.length).toBe(1);
    expect(comp.contentsSections[0].slug).toBe('news');
  });

});
