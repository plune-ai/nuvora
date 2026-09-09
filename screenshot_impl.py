import asyncio
from playwright.async_api import async_playwright
from pathlib import Path

async def screenshot_test():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        page = await browser.new_page(viewport={"width": 1440, "height": 900})
        
        url = f"file:///{Path('test-screenshots/invite-card.html').resolve().as_posix()}"
        await page.goto(url, wait_until="networkidle", timeout=30000)
        await asyncio.sleep(1)
        
        output_dir = Path("test-screenshots")
        output_dir.mkdir(exist_ok=True)
        await page.screenshot(path=str(output_dir / "invite-card-impl.png"), full_page=True)
        print(f"Saved: {output_dir / 'invite-card-impl.png'}")
        
        await browser.close()

if __name__ == "__main__":
    asyncio.run(screenshot_test())
