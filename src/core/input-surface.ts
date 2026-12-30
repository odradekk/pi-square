/**
 * Session-owned input-surface tracking.
 *
 * pi-square surfaces that capture input (managers, wizards, secret inputs,
 * confirmations) bracket their modal here. The counter is process-global by
 * design: one Pi process hosts one interactive session at a time.
 */
let ownedInputSurfaces = 0;

/**
 * Runs one modal-owning action with the owned-input-surface marker held.
 * The marker releases when the action settles, even on rejection; a modal
 * whose promise never settles keeps the marker raised.
 */
export async function withOwnedInputSurface<T>(action: () => Promise<T>): Promise<T> {
  ownedInputSurfaces += 1;
  try {
    return await action();
  } finally {
    ownedInputSurfaces = Math.max(0, ownedInputSurfaces - 1);
  }
}
