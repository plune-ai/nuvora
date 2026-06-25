/**
 * Cross-process contract for IPC.
 *
 * Lives in `src/shared` because the same channel names must be referenced from
 * three different processes — main (`ipcMain`), preload (`ipcRenderer` bridge)
 * and, transitively, the renderer. Keeping them here is the single source of
 * truth that keeps the boundaries in sync.
 *
 * Keep this module free of `electron`, Node and DOM imports: it is compiled into
 * every target (node + web).
 */

/** IPC channel names. Reference these constants instead of bare strings. */
export const IpcChannel = {
  /** Renderer → main liveness ping (wiring smoke; real channels land in #10/#11). */
  Ping: 'app:ping'
} as const

/** Union of all known IPC channel names. */
export type IpcChannelName = (typeof IpcChannel)[keyof typeof IpcChannel]
