# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Secure main `BrowserWindow` defaults: `contextIsolation`, `sandbox`,
  `webSecurity` on and `nodeIntegration` off via a tested `secureWebPreferences`
  factory; navigation guards (`will-navigate` blocks cross-origin loads,
  `setWindowOpenHandler` denies popups, external links open in the OS browser);
  and a header-delivered baseline Content-Security-Policy (strict in prod, HMR
  relaxations dev-only). (#10)
- Electron process structure (`src/main` / `src/renderer` / `src/preload`) with a
  `src/shared` cross-process contract layer, path aliases (`@main`, `@preload`,
  `@renderer`, `@shared`) wired in both electron-vite and tsconfig, and
  `docs/architecture.md` documenting the boundaries. (#9)
