/**
 * Mask view: draws a layer's mask as a translucent red tint over the areas the
 * mask hides, so the user can see what a mask removes. Display only; the mask
 * and the layer pixels are never touched.
 */
const HIDDEN_TINT = 'rgba(239, 68, 68, 0.55)';

export class MaskViewOverlay {
  constructor() {
    this._canvas = null;
    this._ctx = null;
  }

  /**
   * Draws the tint for `maskCanvas` (alpha = reveal amount) onto `ctx` at 0,0.
   * Fully revealed pixels stay untinted, fully hidden pixels get the full tint.
   */
  draw(ctx, maskCanvas) {
    const { width, height } = maskCanvas;
    if (!width || !height) return;
    if (!this._canvas) {
      this._canvas = document.createElement('canvas');
      this._ctx = this._canvas.getContext('2d');
    }
    if (this._canvas.width !== width || this._canvas.height !== height) {
      this._canvas.width = width;
      this._canvas.height = height;
    }
    const scratch = this._ctx;
    scratch.globalCompositeOperation = 'source-over';
    scratch.clearRect(0, 0, width, height);
    scratch.fillStyle = HIDDEN_TINT;
    scratch.fillRect(0, 0, width, height);
    // Revealed amount punches the tint out, leaving it where the mask hides.
    scratch.globalCompositeOperation = 'destination-out';
    scratch.drawImage(maskCanvas, 0, 0);
    scratch.globalCompositeOperation = 'source-over';
    ctx.drawImage(this._canvas, 0, 0);
  }
}
