const { chromium } = require('@playwright/test');

(async () => {
  console.log('Launching browser with Chrome channel...');
  try {
    const browser = await chromium.launch({
      channel: 'chrome',
      headless: true
    });
    const page = await browser.newPage();
    
    page.on('console', msg => {
      console.log(`[CONSOLE] ${msg.type()}: ${msg.text()}`);
    });

    page.on('pageerror', err => {
      console.error(`[PAGE ERROR] ${err.toString()}`);
    });

    console.log('Navigating to http://127.0.0.1:5001...');
    await page.goto('http://127.0.0.1:5001', { waitUntil: 'domcontentloaded', timeout: 10000 });
    
    // Wait an additional 3 seconds for React to mount/fail
    await new Promise(resolve => setTimeout(resolve, 3000));
    
    const content = await page.content();
    console.log('DOM Content length:', content.length);
    
    await browser.close();
  } catch (err) {
    console.error('Test execution error:', err.message);
  }
})();
