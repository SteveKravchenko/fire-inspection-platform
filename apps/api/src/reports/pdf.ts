import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { chromium, type Browser } from 'playwright-core';
import { CONFIG, type Config } from '../config';
import type { Html } from './html';

/** Renders PDFs in one shared headless Chromium. Pages run without JavaScript and without network access. */
@Injectable()
export class PdfRenderer implements OnApplicationShutdown {
  private browser: Promise<Browser> | null = null;
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  private launch(): Promise<Browser> {
    this.browser ??= chromium
      .launch({ executablePath: this.config.CHROMIUM_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
      .then((browser) => {
        browser.on('disconnected', () => (this.browser = null));
        return browser;
      })
      .catch((error: unknown) => {
        this.browser = null;
        throw error;
      });
    return this.browser;
  }

  async render(document: Html, options: { labels?: boolean; footer?: string } = {}): Promise<Buffer> {
    const browser = await this.launch();
    const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
    try {
      const page = await context.newPage();
      await page.setContent(document.text, { waitUntil: 'load' });
      if (options.labels) return await page.pdf({ preferCSSPageSize: true, printBackground: true });
      return await page.pdf({
        format: 'Letter',
        printBackground: true,
        margin: { top: '0.6in', bottom: '0.7in', left: '0.6in', right: '0.6in' },
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: `<div style="width:100%;padding:0 0.6in;font:7pt Arial;color:#666;display:flex;justify-content:space-between"><span>${options.footer ?? ''}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
      });
    } finally {
      await context.close();
    }
  }

  async onApplicationShutdown() {
    await (await this.browser?.catch(() => null))?.close();
  }
}
