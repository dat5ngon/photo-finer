// The crop zone over the photo: drag a corner or an edge to resize it, or the inside to move it.
import { moveCrop, resizeCrop } from './crop.js';

const HANDLES = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'];
const KEY_STEP = 0.01;

export class CropBox {
  #area;
  #zone;
  #crop = { x: 0, y: 0, w: 1, h: 1 };
  #ratio = 0;
  #drag = null;
  #onChange;

  /**
   * @param {HTMLElement} area an empty element that covers the photo, see place()
   * @param {(crop: import('./crop.js').Crop, dragging: boolean) => void} onChange
   */
  constructor(area, onChange) {
    this.#area = area;
    this.#onChange = onChange;
    this.#zone = document.createElement('div');
    this.#zone.className = 'crop-zone';
    this.#zone.tabIndex = 0;
    this.#zone.setAttribute('role', 'group');
    this.#zone.setAttribute('aria-label', 'Crop zone. Arrow keys move it, Shift and arrow keys resize it.');
    for (const name of HANDLES) {
      const handle = document.createElement('span');
      handle.className = `crop-handle ${name.length === 1 ? 'edge' : 'corner'} ${name}`;
      handle.dataset.handle = name;
      this.#zone.append(handle);
    }
    const shade = document.createElement('div');
    shade.className = 'crop-shade';
    shade.append(document.createElement('div'));
    area.append(shade, this.#zone);

    this.#zone.addEventListener('pointerdown', (event) => this.#start(event));
    this.#zone.addEventListener('pointermove', (event) => this.#move(event));
    for (const type of ['pointerup', 'pointercancel']) this.#zone.addEventListener(type, () => this.#end());
    this.#zone.addEventListener('keydown', (event) => this.#key(event));
  }

  /** Puts the area exactly over the photo. @param {DOMRect} photo @param {DOMRect} parent */
  place(photo, parent) {
    const { style } = this.#area;
    style.left = `${photo.left - parent.left}px`;
    style.top = `${photo.top - parent.top}px`;
    style.width = `${photo.width}px`;
    style.height = `${photo.height}px`;
  }

  /** @param {number} ratio see shapeRatio */
  show(crop, ratio) {
    this.#crop = crop ?? { x: 0, y: 0, w: 1, h: 1 };
    this.#ratio = ratio;
    const { x, y, w, h } = this.#crop;
    for (const el of [this.#zone, this.#area.querySelector('.crop-shade > div')]) {
      el.style.left = `${x * 100}%`;
      el.style.top = `${y * 100}%`;
      el.style.width = `${w * 100}%`;
      el.style.height = `${h * 100}%`;
    }
  }

  #change(crop, dragging) {
    this.show(crop, this.#ratio);
    this.#onChange(crop, dragging);
  }

  #start(event) {
    if (event.button !== 0 || this.#drag) return;
    event.preventDefault();
    this.#zone.focus({ preventScroll: true });
    this.#zone.setPointerCapture(event.pointerId);
    const box = this.#area.getBoundingClientRect();
    this.#drag = { id: event.pointerId, x: event.clientX, y: event.clientY, box, crop: this.#crop, handle: event.target.dataset.handle ?? '', moved: false };
  }

  #move(event) {
    const drag = this.#drag;
    if (!drag || event.pointerId !== drag.id) return;
    const dx = (event.clientX - drag.x) / drag.box.width;
    const dy = (event.clientY - drag.y) / drag.box.height;
    if (!dx && !dy) return;
    drag.moved = true;
    this.#change(drag.handle ? resizeCrop(drag.crop, drag.handle, dx, dy, this.#ratio) : moveCrop(drag.crop, dx, dy), true);
  }

  #end() {
    const drag = this.#drag;
    this.#drag = null;
    if (drag?.moved) this.#onChange(this.#crop, false);
  }

  #key(event) {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault();
    const [dx, dy] = step.map((n) => n * KEY_STEP);
    this.#change(event.shiftKey ? resizeCrop(this.#crop, dx ? 'e' : 's', dx, dy, this.#ratio) : moveCrop(this.#crop, dx, dy), false);
  }
}
