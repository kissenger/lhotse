import { ChangeDetectionStrategy, Component, Input, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NewsletterError, NewsletterService } from '@shared/services/newsletter.service';
import { CONSENT_TEXTS, CONSENT_VERSION, normaliseEmail } from '../../../../server-newsletter-utils';

type FormState = 'idle' | 'sending' | 'accepted' | 'error';

const MESSAGES: Record<'accepted' | NewsletterError, string> = {
  accepted: 'Check your inbox. Click the link in our email to confirm and get your guide. It can take a few minutes, so check your spam folder too.',
  invalid_email: 'Please check your email address.',
  rate_limited: 'Too many attempts. Please try again in a few minutes.',
  unavailable: 'Sorry, that didn\'t work. Please try again shortly.',
  invalid_token: 'Sorry, that didn\'t work. Please try again shortly.',
  expired_token: 'Sorry, that didn\'t work. Please try again shortly.',
};

let nextId = 0;

/**
 * The newsletter sign-up form. Shows nothing until the browser knows the newsletter is switched on
 * (admin setting), so it is safe to place on any page.
 */
@Component({
  selector: 'app-newsletter-signup',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './newsletter-signup.component.html',
  styleUrl: './newsletter-signup.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewsletterSignupComponent implements OnInit {
  /** Which placement this is: newsletter, map, article, shop or home. */
  @Input({ required: true }) source!: string;
  /** A smaller layout, for the ends of pages. */
  @Input() compact = false;
  /** Hide the heading where the page already has one. */
  @Input() showHeading = true;
  /** Show even before the status is known, e.g. on pages that are only reached from our own emails. */
  @Input() alwaysShow = false;

  private _newsletter = inject(NewsletterService);

  public readonly id = `newsletter-${nextId++}`;
  public readonly enabled = signal(false);
  public readonly state = signal<FormState>('idle');
  public readonly message = signal('');
  public readonly invalid = signal(false);
  public email = '';
  public website = '';
  public readonly smallPrint = CONSENT_TEXTS[CONSENT_VERSION].replace(/\s*See our privacy policy\.$/, '');

  async ngOnInit(): Promise<void> {
    if (this.alwaysShow) this.enabled.set(true);
    const status = await this._newsletter.status();
    this.enabled.set(status.enabled || this.alwaysShow);
  }

  onInput(field: 'email' | 'website', event: Event): void {
    this[field] = (event.target as HTMLInputElement).value;
  }

  async submit(event?: Event): Promise<void> {
    event?.preventDefault();
    if (this.state() === 'sending') return;
    if (!normaliseEmail(this.email)) {
      this.fail('invalid_email');
      return;
    }
    this.state.set('sending');
    this.invalid.set(false);
    this.message.set('');
    try {
      await this._newsletter.signup(this.email, this.source, this.website);
      this.state.set('accepted');
      this.message.set(MESSAGES.accepted);
    } catch (error) {
      this.fail((typeof error === 'string' ? error : 'unavailable') as NewsletterError);
    }
  }

  private fail(error: NewsletterError): void {
    // What the visitor typed stays in the field.
    this.state.set('error');
    this.invalid.set(error === 'invalid_email');
    this.message.set(MESSAGES[error] ?? MESSAGES.unavailable);
  }
}
