# 0002 — All renderer↔main traffic through a typed contextBridge contract

**Status:** Accepted · **Details:** architecture.md → Communication flow

## Context

A mail client renders untrusted HTML; the renderer must never have Node or the
app's powers. At the same time the IPC surface grows with every feature, and an
untyped surface drifts: channel names rot, payloads diverge between sides.

## Decision

The renderer talks **only** through `window.mailAPI`, a thin preload bridge over
a single shared contract (`src/shared/ipc.ts`): every channel is a constant typed
in `IpcRequestMap`/`IpcEventMap`, with a compile-time guard that fails typecheck
if a channel exists without a typed payload. Push channels are allow-listed at
the preload. Expected failures cross as **data** (`{ ok: false, … }`), unexpected
ones as a uniform `IpcError` envelope.

## Consequences

- A payload/channel mismatch is a compile error, not a production surprise; the
  bridge object itself is typed as the published interface, so the bridge and its
  declaration cannot drift either.
- Every new feature pays the contract tax up front — the price of an honest
  boundary.
- The preload stays thin by rule: wiring, never business logic.
