# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Electron process structure (`src/main` / `src/renderer` / `src/preload`) with a
  `src/shared` cross-process contract layer, path aliases (`@main`, `@preload`,
  `@renderer`, `@shared`) wired in both electron-vite and tsconfig, and
  `docs/architecture.md` documenting the boundaries. (#9)
