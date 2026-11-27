/**
 * Calibration is stored in *monitor* coordinates, not page coordinates.
 *
 * Why: your gaze doesn't care where the browser window is. If we calibrated in
 * page (client) coordinates, then going fullscreen, resizing the window or
 * dragging it to another spot would silently invalidate the calibration.
 * Converting page <-> monitor space at the moment of use keeps it valid.
 *
 * `outerHeight - innerHeight` is the height of the browser chrome above the
 * page (tabs, address bar); it is 0 in fullscreen.
 */
const chromeTop = () => Math.max(0, (window.outerHeight || 0) - (window.innerHeight || 0));
const winX = () => window.screenX ?? window.screenLeft ?? 0;
const winY = () => window.screenY ?? window.screenTop ?? 0;

export function clientToScreen(x, y) {
  return { x: winX() + x, y: winY() + chromeTop() + y };
}

export function screenToClient(x, y) {
  return { x: x - winX(), y: y - winY() - chromeTop() };
}
