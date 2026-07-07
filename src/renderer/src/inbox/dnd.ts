/**
 * Drag-and-drop contract for moving a message onto a folder (#35.1). A dedicated MIME type — not
 * `text/plain` — so a folder drop target only reacts to a real message-row drag, never to arbitrary
 * dragged text or a file from the desktop. The payload is just the message id; the drop handler
 * resolves the target account from the folder id (the existing #32.3 move path already does this),
 * so cross-account drops need nothing extra here.
 *
 * Pure module: the renderer has no DOM under Vitest, so `parseDragId` is the unit-tested bit and the
 * two DataTransfer wrappers are thin untested glue over it.
 */
export const MESSAGE_DRAG_TYPE = 'application/x-nuvora-message'

/** Stamp a row drag with its message id and mark it a move (sets the cursor to the move affordance). */
export function setMessageDrag(dt: DataTransfer, messageId: number): void {
  dt.setData(MESSAGE_DRAG_TYPE, String(messageId))
  dt.effectAllowed = 'move'
}

/** The dragged message id, or null when the payload isn't a positive integer id. */
export function parseDragId(raw: string): number | null {
  const id = Number(raw)
  return raw !== '' && Number.isInteger(id) && id > 0 ? id : null
}

/** Read a message id off a drop event, or null when this drag isn't a message (foreign/malformed). */
export function readMessageDrag(dt: DataTransfer): number | null {
  return parseDragId(dt.getData(MESSAGE_DRAG_TYPE))
}
