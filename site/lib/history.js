// Undo and redo for the edits: the settings all photos share, and each photo's own (sliders, filter, crop and title).
const MAX_STEPS = 100;

/** @typedef {{ settings: string, photos: Map<object, string> }} Snapshot both as JSON, so they compare and never change later */

export class EditHistory {
  /** @type {Snapshot[]} */
  #steps = [];
  #at = 0;

  /** Starts over from this snapshot, or empty. @param {Snapshot | null} snapshot */
  reset(snapshot) {
    this.#steps = snapshot ? [snapshot] : [];
    this.#at = 0;
  }

  /** Adds a step unless nothing changed. What was undone is gone then. */
  note(snapshot) {
    const current = this.#steps[this.#at];
    if (current && !changed(current, snapshot)) {
      this.#steps[this.#at] = snapshot; // knows photos added since
      return;
    }
    this.#steps.length = Math.min(this.#steps.length, this.#at + 1);
    this.#steps.push(snapshot);
    if (this.#steps.length > MAX_STEPS) this.#steps.shift();
    this.#at = this.#steps.length - 1;
  }

  get canUndo() {
    return this.#at > 0;
  }

  get canRedo() {
    return this.#at < this.#steps.length - 1;
  }

  /** The snapshot to go back to, or null. */
  undo() {
    return this.canUndo ? this.#steps[--this.#at] : null;
  }

  redo() {
    return this.canRedo ? this.#steps[++this.#at] : null;
  }
}

/** Photos that only one of them knows were added or removed, which is not an edit. */
function changed(a, b) {
  if (a.settings !== b.settings) return true;
  for (const [photo, own] of b.photos) if (a.photos.has(photo) && a.photos.get(photo) !== own) return true;
  return false;
}
