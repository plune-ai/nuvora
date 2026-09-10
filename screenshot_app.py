from playwright.sync_api import sync_playwright
from pathlib import Path

def screenshot_app():
    output_dir = Path("app-screenshots")
    output_dir.mkdir(exist_ok=True)
    
    with sync_playwright() as p:
        # Launch Electron app
        electron_path = str(Path("node_modules/electron/dist/electron.exe").resolve())
        
        electron = p.electron.launch(executable_path=electron_path, args=["out/main/index.js"])
        
        # Wait for window to appear
        page = electron.wait_for_event("window")
        page.set_viewport_size({"width": 1440, "height": 900})
        
        import time
        time.sleep(3)
        
        # Take screenshot
        page.screenshot(path=str(output_dir / "app.png"))
        print(f"Saved: {output_dir / 'app.png'}")
        
        electron.close()

if __name__ == "__main__":
    screenshot_app()
