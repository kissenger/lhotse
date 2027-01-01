import { ChangeDetectionStrategy, Component, OnInit, PLATFORM_ID, inject, signal } from '@angular/core';
import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { Router } from '@angular/router';
import { NewsletterSignupComponent } from '@shared/components/newsletter-signup/newsletter-signup.component';
import { NewsletterError, NewsletterService } from '@shared/services/newsletter.service';

type ConfirmState = 'waiting' | 'confirming' | 'retry' | 'invalid' | 'expired' | 'missing';

/**
 * /newsletter/confirm#<token>: the link in the confirmation email. Loading the page changes nothing
 * (email scanners open links); the browser reads the token after # (which never reaches the server)
 * and posts it, with a Confirm button in case that fails.
 */
@Component({
  selector: 'app-newsletter-confirm',
  standalone: true,
  imports: [NewsletterSignupComponent],
  template: `
    <div class="dynamic-container">
      <h1>Confirm your email</h1>
      @switch (state()) {
        @case ('invalid') {
          <p class="notice notice-error" role="alert">This confirmation link isn't valid. It may have been used already, or copied incompletely. Sign up again below and we'll send a new one.</p>
          <app-newsletter-signup source="newsletter" [showHeading]="false" [alwaysShow]="true" />
        }
        @case ('expired') {
          <p class="notice notice-error" role="alert">This confirmation link has expired. Sign up again below and we'll send a new one.</p>
          <app-newsletter-signup source="newsletter" [showHeading]="false" [alwaysShow]="true" />
        }
        @case ('missing') {
          <p class="notice notice-error" role="alert">This link is incomplete. Open the link from our email again, or sign up below.</p>
          <app-newsletter-signup source="newsletter" [showHeading]="false" [alwaysShow]="true" />
        }
        @default {
          <p class="notice" role="status" aria-live="polite">{{ message() }}</p>
          <div class="action-row">
            <button type="button" class="action-button" (click)="confirm()" [disabled]="state() === 'confirming'">Confirm</button>
          </div>
        }
      }
    </div>
  `,
  styleUrl: './newsletter-pages.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewsletterConfirmComponent implements OnInit {
  private _newsletter = inject(NewsletterService);
  private _router = inject(Router);
  private _document = inject(DOCUMENT);
  private _platformId = inject(PLATFORM_ID);
  private _token = '';

  public readonly state = signal<ConfirmState>('waiting');
  public readonly message = signal('Confirming your email address…');

  ngOnInit(): void {
    if (!isPlatformBrowser(this._platformId)) return;
    this._token = decodeURIComponent((this._document.location.hash || '').replace(/^#/, ''));
    if (!this._token) {
      this.state.set('missing');
      return;
    }
    void this.confirm();
  }

  async confirm(): Promise<void> {
    if (!this._token || this.state() === 'confirming') return;
    this.state.set('confirming');
    this.message.set('Confirming your email address…');
    try {
      await this._newsletter.confirm(this._token);
      await this._router.navigateByUrl('/welcome', { replaceUrl: true });
    } catch (error) {
      const code = error as NewsletterError;
      if (code === 'invalid_token') this.state.set('invalid');
      else if (code === 'expired_token') this.state.set('expired');
      else {
        this.state.set('retry');
        this.message.set('Sorry, that didn\'t work. Press Confirm to try again.');
      }
    }
  }
}
