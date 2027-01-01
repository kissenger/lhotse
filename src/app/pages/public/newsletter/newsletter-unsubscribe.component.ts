import { ChangeDetectionStrategy, Component, OnInit, PLATFORM_ID, inject, signal } from '@angular/core';
import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { NewsletterService } from '@shared/services/newsletter.service';

type UnsubscribeState = 'ready' | 'sending' | 'done' | 'invalid' | 'retry';

/** /newsletter/unsubscribe#<token>: one button, no login and no questions. */
@Component({
  selector: 'app-newsletter-unsubscribe',
  standalone: true,
  template: `
    <div class="dynamic-container">
      @if (state() === 'done') {
        <h1>You're unsubscribed</h1>
        <p role="status">We won't send you any more emails. Thanks for having been with us.</p>
      } @else {
        <h1>Unsubscribe</h1>
        @if (state() === 'invalid') {
          <p class="notice notice-error" role="alert">
            This unsubscribe link isn't complete. Email us at
            <a href="&#109;&#97;&#105;&#108;&#116;&#111;&#58;%68%65%6C%6C%6F%40%73%6E%6F%72%6B%65%6C%6F%6C%6F%67%79%2E%63%6F%2E%75%6B">hello&#64;snorkelology.co.uk</a>
            and we'll take you off the list.
          </p>
        } @else {
          <p>Stop getting the Snorkelology monthly email.</p>
          <div class="action-row">
            <button type="button" class="action-button" (click)="unsubscribe()" [disabled]="state() === 'sending'">
              {{ state() === 'sending' ? 'Unsubscribing…' : 'Unsubscribe' }}
            </button>
          </div>
          <p class="notice notice-error" role="status" aria-live="polite">{{ state() === 'retry' ? 'Sorry, that didn\\'t work. Please try again shortly.' : '' }}</p>
        }
      }
    </div>
  `,
  styleUrl: './newsletter-pages.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewsletterUnsubscribeComponent implements OnInit {
  private _newsletter = inject(NewsletterService);
  private _document = inject(DOCUMENT);
  private _platformId = inject(PLATFORM_ID);
  private _token = '';

  public readonly state = signal<UnsubscribeState>('ready');

  ngOnInit(): void {
    if (!isPlatformBrowser(this._platformId)) return;
    this._token = decodeURIComponent((this._document.location.hash || '').replace(/^#/, ''));
    if (!this._token) this.state.set('invalid');
  }

  async unsubscribe(): Promise<void> {
    if (this.state() === 'sending') return;
    this.state.set('sending');
    try {
      await this._newsletter.unsubscribe(this._token);
      this.state.set('done');
    } catch (error) {
      this.state.set(error === 'invalid_token' ? 'invalid' : 'retry');
    }
  }
}
