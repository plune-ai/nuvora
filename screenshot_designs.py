import asyncio
from playwright.async_api import async_playwright
from pathlib import Path

async def screenshot_designs():
    design_dir = Path("docs/Nuvora-design")
    output_dir = Path("design-screenshots")
    output_dir.mkdir(exist_ok=True)
    
    files = [
        "01 Dark Theme.dc.html",
        "02 Calendar Panel.dc.html", 
        "03 Invitation Card RSVP.dc.html",
        "04 First Run Onboarding.dc.html",
        "05 Accounts Reconnect.dc.html"
    ]
    
    base_url = f"file:///{Path.cwd().as_posix()}/docs/Nuvora-design/"
    
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        
        for file in files:
            page = await browser.new_page(viewport={"width": 1440, "height": 900})
            url = base_url + file.replace(' ', '%20')
            try:
                await page.goto(url, wait_until="networkidle", timeout=30000)
                # Wait a bit for JS to render
                await asyncio.sleep(2)
                
                # Scroll to capture full page
                height = await page.evaluate("document.body.scrollHeight")
                await page.set_viewport_size({"width": 1440, "height": max(height, 900)})
                await asyncio.sleep(0.5)
                
                output_path = output_dir / f"{file.replace('.dc.html', '.png')}"
                await page.screenshot(path=str(output_path), full_page=True)
                print(f"Saved: {output_path}")
            except Exception as e:
                print(f"Error with {file}: {e}")
            finally:
                await page.close()
        
        await browser.close()

if __name__ == "__main__":
    asyncio.run(screenshot_designs())
