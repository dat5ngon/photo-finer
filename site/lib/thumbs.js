// Thumbnails, made one at a time and only when scrolled into view: each needs a full decode of its photo.
const WIDTH = 168;
const HEIGHT = 126;

const waiting = new Map(); // canvas -> file
const queue = [];
let busy = false;

const observer = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    observer.unobserve(target);
    queue.push(target);
  }
  next();
});

/** Fills the canvas with a cropped thumbnail of the file once it becomes visible; stays blank if undecodable. */
export function lazyThumbnail(canvas, file) {
  waiting.set(canvas, file);
  observer.observe(canvas);
}

/** Forgets canvases that are gone for good, so their files can be freed. */
export function dropThumbnails(canvases) {
  for (const canvas of canvases) {
    waiting.delete(canvas);
    observer.unobserve(canvas);
  }
}

async function next() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const canvas = queue.shift();
    const file = waiting.get(canvas);
    if (!file) continue;
    waiting.delete(canvas);
    await draw(canvas, file).catch(() => {});
  }
  busy = false;
}

async function draw(canvas, file) {
  const image = await createImageBitmap(file, { resizeHeight: HEIGHT, resizeQuality: 'medium' });
  const scale = Math.max(WIDTH / image.width, HEIGHT / image.height);
  const w = image.width * scale;
  const h = image.height * scale;
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  canvas.getContext('2d').drawImage(image, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
  image.close();
}
