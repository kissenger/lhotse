import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { HttpService } from './http.service';
import { PLATFORM_ID, REQUEST_CONTEXT, TransferState, makeStateKey } from '@angular/core';

describe('HttpService', () => {
  let service: HttpService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [HttpService]
    });
    service = TestBed.inject(HttpService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  describe('getAvailablePublishedPosts', () => {
    const KEY = makeStateKey<any>('publishedPosts');
    const cards: any = [{ slug: 'a', title: 'A' }];

    function serviceFor(platform: string, context: unknown = null) {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        imports: [HttpClientTestingModule],
        providers: [HttpService, { provide: PLATFORM_ID, useValue: platform }, { provide: REQUEST_CONTEXT, useValue: context }]
      });
      return TestBed.inject(HttpService);
    }

    it('on the server returns the cards from the request context and hands them to the browser', () => {
      const svc = serviceFor('server', { publishedPosts: cards });
      expect(svc.getAvailablePublishedPosts()).toEqual(cards);
      expect(TestBed.inject(TransferState).get(KEY, null)).toEqual(cards);
    });

    it('on the server returns null without request-context cards', () => {
      expect(serviceFor('server').getAvailablePublishedPosts()).toBeNull();
    });

    it('in the browser returns the handed-over cards and then serves them without a request', async () => {
      const svc = serviceFor('browser');
      TestBed.inject(TransferState).set(KEY, cards);
      expect(svc.getAvailablePublishedPosts()).toEqual(cards);
      expect(await svc.getPublishedPosts()).toEqual(cards);
      TestBed.inject(HttpTestingController).expectNone('/api/article/get-published-posts/');
    });

    it('in the browser returns null when nothing was handed over or fetched', () => {
      expect(serviceFor('browser').getAvailablePublishedPosts()).toBeNull();
    });
  });

  it('getPublishedPosts should call backend and return data', async () => {
    const mock: any = [{ title: 'b' }];
    const p = service.getPublishedPosts();
    const expectedUrl = `/api/article/get-published-posts/`;
    const req = httpMock.expectOne(expectedUrl);
    expect(req.request.method).toBe('GET');
    req.flush(mock);
    const res = await p;
    expect(res).toEqual(mock);
  });

  it('getPostBySlug should call backend and return data', async () => {
    const mock: any = { article: { title: 'c' }, nextSlug: 'n', lastSlug: 'l' };
    const p = service.getPostBySlug('slug');
    const expectedUrl = `/api/article/get-post-by-slug/slug`;
    const req = httpMock.expectOne(expectedUrl);
    expect(req.request.method).toBe('GET');
    req.flush(mock);
    const res = await p;
    expect(res).toEqual(mock);
  });

  it('getAllSlugs should call backend and return data', async () => {
    const mock = ['a','b'];
    const p = service.getAllSlugs();
    const expectedUrl = `/api/article/get-all-slugs/`;
    const req = httpMock.expectOne(expectedUrl);
    expect(req.request.method).toBe('GET');
    req.flush(mock);
    const res = await p;
    expect(res).toEqual(mock);
  });

  it('upsertPost should call backend and return data', async () => {
    const mock: any = [{ title: 'd' }];
    const p = service.upsertPost({ title: 'd' } as any, { preserveUpdatedAt: true });
    const expectedUrl = `/api/article/upsert-post/`;
    const req = httpMock.expectOne(expectedUrl);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ title: 'd', preserveUpdatedAt: true });
    req.flush(mock);
    const res = await p;
    expect(res).toEqual(mock);
  });

  it('deletePost should call backend and return data', async () => {
    const mock: any = [{ title: 'e' }];
    const p = service.deletePost('id');
    const expectedUrl = `/api/article/delete-post/id`;
    const req = httpMock.expectOne(expectedUrl);
    expect(req.request.method).toBe('DELETE');
    req.flush(mock);
    const res = await p;
    expect(res).toEqual(mock);
  });

  afterEach(() => {
    httpMock.verify();
  });

  // Additional tests from http.service.extra.spec.ts
  it('getPublishedPosts should GET published posts (extra)', async () => {
    const mock: any = [{ title: 'p' }];
    const p = service.getPublishedPosts();
    const req = httpMock.expectOne(`/api/article/get-published-posts/`);
    expect(req.request.method).toBe('GET');
    req.flush(mock);
    const res = await p;
    expect(res).toEqual(mock);
  });

  it('getPostBySlug should GET post and return article (extra)', async () => {
    const slug = 'post-1';
    const mock: any = { article: { title: 'x' }, nextSlug: '', lastSlug: '' };
    const p = service.getPostBySlug(slug);
    const req = httpMock.expectOne(`/api/article/get-post-by-slug/${slug}`);
    expect(req.request.method).toBe('GET');
    req.flush(mock);
    const res = await p;
    expect(res.article.title).toEqual('x');
  });

  it('createPaypalOrder and capturePaypalPayment should POST to backend', async () => {
    const order = { amount: 1 } as any;
    const create = service.createPaypalOrder(null, order);
    const req = httpMock.expectOne(`/api/shop/create-paypal-order/`);
    expect(req.request.method).toBe('POST');
    req.flush({ id: 'ok' });
    const res = await create;
    expect(res.id).toEqual('ok');

    const capture = service.capturePaypalPayment('ON', 'PAYID');
    const req2 = httpMock.expectOne(`/api/shop/capture-paypal-payment/`);
    expect(req2.request.method).toBe('POST');
    req2.flush({ status: 'captured' });
    const cres = await capture;
    expect(cres.status).toEqual('captured');
  });

  it('getAllPosts should call backend and return data', async () => {
    const mock: any = [{ title: 'a' }];
    const p = service.getAllPosts();
    const expectedUrl = `/api/article/get-all-posts/`;
    const req = httpMock.expectOne(expectedUrl);
    expect(req.request.method).toBe('GET');
    req.flush(mock);
    const res = await p;
    expect(res).toEqual(mock);
  });
});
