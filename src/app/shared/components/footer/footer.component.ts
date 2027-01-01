import { Component, ChangeDetectionStrategy, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { YoutubeSvgComponent } from '@shared/svg/youtube/youtube.component';
import { FacebookSvgComponent } from '@shared/svg/facebook/facebook.component';
import { InstagramSvgComponent } from '@shared/svg/instagram/instagram.component';
import { EmailSvgComponent } from '@shared/svg/email/email.component';
import { NewsletterService } from '@shared/services/newsletter.service';

@Component({
  standalone: true,
  imports: [RouterLink, YoutubeSvgComponent, FacebookSvgComponent, InstagramSvgComponent, EmailSvgComponent],
  selector: 'app-footer',
  templateUrl: './footer.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./footer.component.css']
})
export class FooterComponent implements OnInit {
  private _newsletter = inject(NewsletterService);
  public fullYear = new Date().getFullYear();
  public readonly newsletterEnabled = signal(false);

  async ngOnInit(): Promise<void> {
    this.newsletterEnabled.set((await this._newsletter.status()).enabled);
  }
}
