import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NewsletterService } from '@shared/services/newsletter.service';

/** /welcome: where a confirmed subscriber lands, with the guide download. */
@Component({
  selector: 'app-welcome',
  standalone: true,
  imports: [RouterLink],
  template: `
    <div class="dynamic-container">
      <h1>You're in</h1>
      <p class="lead">Thanks for confirming. Here's your guide to 10 easy first snorkels in Britain, and we've emailed you a copy of the link too.</p>
      @if (guideUrl()) {
        <div class="action-row">
          <a class="action-button suppress-external-link" [href]="guideUrl()" target="_blank" rel="noopener">Download the guide (PDF)</a>
        </div>
      }
      <p>You'll hear from us once a month. In the meantime:</p>
      <ul class="contents-list">
        <li>Explore more sites on our <a routerLink="/map">snorkelling map of Britain</a>.</li>
        <li>Follow us on <a href="https://www.instagram.com/snorkelology/" target="_blank" rel="noopener noreferrer">Instagram</a>.</li>
      </ul>
    </div>
  `,
  styleUrl: './newsletter-pages.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WelcomeComponent implements OnInit {
  private _newsletter = inject(NewsletterService);
  public readonly guideUrl = signal('');

  async ngOnInit(): Promise<void> {
    this.guideUrl.set((await this._newsletter.status()).guideUrl);
  }
}
