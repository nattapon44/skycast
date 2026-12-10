// Run with node --test and Playwright on Node's module path. Uses installed Chrome.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

const origin = 'http://127.0.0.1:8800';
const assets = new Set(['index.html', 'style.css', 'i18n.js', 'app.js', 'globe.js', 'ask-sky.js', 'solar.js']);
const time = '2026-12-10T12:00';
const forecast = {
  timezone: 'Asia/Bangkok',
  current: { time, temperature_2m: 27 },
  hourly: { time: [time] },
  daily: { time: ['2026-12-10'] }
};

for (const [pointer, language] of [['click', 'en'], ['tap', 'th']]) {
  test('compact Ask SKY submits and retries once with ' + pointer, async t => {
    const browser = await chromium.launch({ channel: 'chrome' });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: pointer === 'tap',
      reducedMotion: 'reduce'
    });
    const requests = [];
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        if (assets.has(file)) {
          return route.fulfill({ path: path.join(__dirname, '..', file) });
        }
      }
      if (url.hostname === 'api.open-meteo.com' && url.searchParams.get('forecast_days') === '16') {
        return route.fulfill({ json: forecast });
      }
      if (url.href === 'https://skycast-ask-sky.nattapon-su.workers.dev/ask') {
        requests.push(route.request().postDataJSON());
        return requests.length === 1
          ? route.fulfill({ status: 504, json: { error: 'ai_timeout' } })
          : route.fulfill({ json: { answer: '27 °C' } });
      }
      return route.abort();
    });

    await page.goto(origin);
    await page.locator('[data-language="' + language + '"]').click();
    await page.locator('.daily-row').first().waitFor();
    const press = selector => page.locator(selector)[pointer]();
    await press('#ask-launcher');
    const question = language === 'en' ? 'What is the temperature?' : 'อุณหภูมิเท่าไร?';
    await page.locator('#ask-question').fill(question);
    await press('#ask-send');
    await page.locator('#ask-retry').waitFor({ timeout: 3000 });
    assert.equal(requests.length, 1);
    const error = await page.locator('#ask-status').innerText();
    assert.match(error, language === 'en' ? /temporarily unavailable/ : /ใช้งานไม่ได้ชั่วคราว/);

    await press('#ask-retry');
    await page.locator('.ask-bubble.assistant').waitFor();
    assert.equal(await page.locator('.ask-bubble.assistant').innerText(), '27 °C');
    assert.equal(await page.locator('.ask-bubble.user').count(), 1);
    assert.deepEqual(requests.map(r => [r.language, r.question]), [
      [language, question], [language, question]
    ]);
  });
}
