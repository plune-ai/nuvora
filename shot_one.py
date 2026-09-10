import asyncio
from playwright.async_api import async_playwright
from pathlib import Path

async def shot(name):
    url = f"file:///{Path(f'test-screenshots/{name}.html').resolve().as_posix()}"
    await page.goto(url, wait_until="networkidle", timeout=30000)
    await asyncio.sleep(1)
    await page.screenshot(path=f"test-screenshots/{name}-impl.png", full_page=True)
    print(f"Saved: test-screenshots/{name}-impl.png")

async def main():
    global page
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        page = await browser.new_page(viewport={"width": 1440, "height": 900})
        for n in ["accounts-panel"]:
            await shot(n)
        await browser.close()

asyncio.run(main())
