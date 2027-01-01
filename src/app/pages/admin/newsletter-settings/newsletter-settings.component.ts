import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { NewsletterAdminView, NewsletterService } from '@shared/services/newsletter.service';
import { ToastService } from '@shared/services/toast.service';

/** Admin: the newsletter's on/off switch, the guide link, and subscriber counts. */
@Component({
  selector: 'app-newsletter-settings',
  standalone: true,
  imports: [FormsModule, RouterLink, DatePipe],
  templateUrl: './newsletter-settings.component.html',
  styleUrl: './newsletter-settings.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewsletterSettingsComponent implements OnInit {
  private _newsletter = inject(NewsletterService);
  private _toaster = inject(ToastService);
  private _cdr = inject(ChangeDetectorRef);

  public view: NewsletterAdminView | null = null;
  public enabled = false;
  public guideUrl = '';
  public loading = false;
  public saving = false;
  public readonly statuses = ['active', 'pending', 'unsubscribed', 'bounced'];

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading = true;
    try {
      this.apply(await this._newsletter.adminView());
    } catch {
      this._toaster.show('Failed to load newsletter settings', 'error');
    } finally {
      this.loading = false;
      this._cdr.markForCheck();
    }
  }

  async save(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      this.apply(await this._newsletter.saveAdmin({ enabled: this.enabled, guideUrl: this.guideUrl.trim() }));
      this._toaster.show(this.enabled ? 'Newsletter switched on' : 'Newsletter settings saved (switched off)', 'success');
    } catch (error: any) {
      const blockers: string[] = error?.error?.blockers ?? [];
      if (this.view && blockers.length) this.view = { ...this.view, blockers };
      this.enabled = false;
      this._toaster.show(error?.error?.message || 'Failed to save newsletter settings', 'error');
    } finally {
      this.saving = false;
      this._cdr.markForCheck();
    }
  }

  private apply(view: NewsletterAdminView): void {
    this.view = view;
    this.enabled = view.enabled;
    this.guideUrl = view.guideUrl;
  }
}
