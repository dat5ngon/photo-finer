// The ruler on phones: a scale that slides under a fixed mark. It drives a range input, which keeps the value and
// tells the rest of the app; the input itself is hidden there.

/** Pixels for the whole scale, so a long value range does not need a long drag. */
const LENGTH = 480;
const TAP_PX = 6;

export class Ruler {
  #el;
  #scale;
  #input = null;
  #describe = String;
  #drag = null;

  /** @param {HTMLElement} el with one child, the scale */
  constructor(el) {
    this.#el = el;
    this.#scale = el.firstElementChild;
    this.#scale.style.width = `${LENGTH}px`;
    el.setAttribute('role', 'slider');
    el.tabIndex = 0;
    el.addEventListener('pointerdown', (event) => this.#start(event));
    el.addEventListener('pointermove', (event) => this.#move(event));
    el.addEventListener('pointerup', (event) => this.#end(event));
    el.addEventListener('pointercancel', () => this.#end());
    el.addEventListener('keydown', (event) => this.#key(event));
  }

  /**
   * @param {HTMLInputElement} input the range input to drive
   * @param {{ label: string, ticks?: number, major?: number, describe?: (value: number) => string }} options major: every how many ticks is a long one
   */
  use(input, { label, ticks = 40, major = 10, describe = String }) {
    this.#input = input;
    this.#describe = describe;
    this.#el.setAttribute('aria-label', label);
    this.#el.setAttribute('aria-valuemin', input.min);
    this.#el.setAttribute('aria-valuemax', input.max);
    this.#scale.style.setProperty('--tick', `${LENGTH / ticks}px`);
    this.#scale.style.setProperty('--major', `${(LENGTH / ticks) * major}px`);
    this.show();
  }

  /** Call after the input's value was set by the app. */
  show() {
    if (!this.#input) return;
    const value = Number(this.#input.value);
    this.#scale.style.transform = `translateX(${-this.#share(value) * LENGTH}px)`;
    this.#el.setAttribute('aria-valuenow', String(value));
    this.#el.setAttribute('aria-valuetext', this.#describe(value));
    this.#el.setAttribute('aria-disabled', String(this.#input.disabled));
  }

  #range() {
    const min = Number(this.#input.min);
    return { min, span: Number(this.#input.max) - min };
  }

  #share(value) {
    const { min, span } = this.#range();
    return (value - min) / span;
  }

  #set(value) {
    const before = this.#input.value;
    this.#input.value = String(value); // the input keeps it on its steps and within its limits
    if (this.#input.value === before) return;
    this.show();
    this.#input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  #commit() {
    this.#input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  #start(event) {
    if (!this.#input || this.#input.disabled || event.button !== 0) return;
    this.#el.setPointerCapture(event.pointerId);
    this.#drag = { x: event.clientX, value: Number(this.#input.value), moved: false };
  }

  #move(event) {
    if (!this.#drag) return;
    const dx = event.clientX - this.#drag.x;
    if (!this.#drag.moved && Math.abs(dx) < TAP_PX) return;
    this.#drag.moved = true;
    const { min, span } = this.#range();
    let value = this.#drag.value - (dx / LENGTH) * span;
    // Holds on to zero a little, so it is easy to hit.
    if (min < 0 && Math.abs(value) < span * 0.012) value = 0;
    this.#set(value);
  }

  /** Without a drag: a tap beside the mark moves one tick that way. */
  #end(event) {
    const drag = this.#drag;
    this.#drag = null;
    if (!drag) return;
    if (!drag.moved) {
      if (!event) return;
      const box = this.#el.getBoundingClientRect();
      this.#step(event.clientX > box.left + box.width / 2 ? 1 : -1, 2);
    }
    this.#commit();
  }

  /** @param {number} times of a hundredth of the scale, or of the input's step when that is larger */
  #step(direction, times) {
    const size = Math.max(Number(this.#input.step), (this.#range().span / 100) * times);
    this.#set(Number(this.#input.value) + direction * size);
  }

  #key(event) {
    if (!this.#input || this.#input.disabled) return;
    const { min, span } = this.#range();
    const { key } = event;
    if (key === 'ArrowRight' || key === 'ArrowUp') this.#step(1, 1);
    else if (key === 'ArrowLeft' || key === 'ArrowDown') this.#step(-1, 1);
    else if (key === 'PageUp') this.#step(1, 10);
    else if (key === 'PageDown') this.#step(-1, 10);
    else if (key === 'Home') this.#set(min);
    else if (key === 'End') this.#set(min + span);
    else return;
    event.preventDefault();
    this.#commit();
  }
}
