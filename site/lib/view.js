/**
 * The part of an image to show at 100%, centered on (centerX, centerY) in image pixels but kept inside it.
 * Whole pixels only, so every image pixel lands on exactly one screen pixel.
 */
export function visibleArea(centerX, centerY, screenWidth, screenHeight, imageWidth, imageHeight) {
  const w = Math.max(1, Math.min(imageWidth, Math.floor(screenWidth)));
  const h = Math.max(1, Math.min(imageHeight, Math.floor(screenHeight)));
  const x = Math.round(Math.min(imageWidth - w, Math.max(0, centerX - w / 2)));
  const y = Math.round(Math.min(imageHeight - h, Math.max(0, centerY - h / 2)));
  return { x, y, w, h };
}
