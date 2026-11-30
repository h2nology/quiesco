// Renders scripts/og-image.html to site/assets/og.png, the social preview card (1200x630).
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';

const src = fileURLToPath(new URL('./og-image.html', import.meta.url));
const out = fileURLToPath(new URL('../site/assets/og.png', import.meta.url));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.goto(pathToFileURL(src).href, { waitUntil: 'networkidle' });
// The callback runs in the page, where `document` exists (this file is linted as Node code).
/* global document */
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: out });
await browser.close();
console.log(`wrote ${out}`);
