import { ChangeDetectionStrategy, Component, OnInit, PLATFORM_ID, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { RouterLink } from '@angular/router';
import { NewsletterSignupComponent } from '@shared/components/newsletter-signup/newsletter-signup.component';
import { NewsletterService } from '@shared/services/newsletter.service';

/** /newsletter: the sign-up page linked from Instagram and the footer. */
@Component({
  selector: 'app-newsletter-page',
  standalone: true,
  imports: [RouterLink, NewsletterSignupComponent],
  template: `
    <div class="dynamic-container">
      <h1>Free guide: 10 easy first snorkels in Britain</h1>
      <p class="lead">
        New to snorkelling in Britain, or looking for somewhere easy to start? Our free guide picks ten
        sheltered, shallow sites that are good for a first go.
      </p>

      <h2>What you get</h2>
      <ul class="contents-list">
        <li>The guide, as a PDF to download straight away.</li>
        <li>One email a month with sea conditions, a site to try and something to spot.</li>
        <li>No spam, and you can unsubscribe any time.</li>
      </ul>

      <app-newsletter-signup source="newsletter" [showHeading]="false" />

      @if (checked() && !enabled()) {
        <p>
          Our newsletter isn't open yet. In the meantime, explore the <a routerLink="/map">snorkelling map</a>
          or follow us on <a href="https://www.instagram.com/snorkelology/" target="_blank" rel="noopener noreferrer">Instagram</a>.
        </p>
      }
    </div>
  `,
  styleUrl: './newsletter-pages.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewsletterPageComponent implements OnInit {
  private _newsletter = inject(NewsletterService);
  private _platformId = inject(PLATFORM_ID);
  public readonly checked = signal(false);
  public readonly enabled = signal(false);

  async ngOnInit(): Promise<void> {
    // Only the browser knows the switch's state, so the server renders neither the form nor the notice.
    if (!isPlatformBrowser(this._platformId)) return;
    const status = await this._newsletter.status();
    this.enabled.set(status.enabled);
    this.checked.set(true);
  }
}
