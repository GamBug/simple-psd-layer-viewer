import { describe, it, expect, beforeEach } from 'vitest';
import { ResizeApp } from '../src/resize-app.js';

function fixture() {
  document.body.innerHTML = `
    <div id="app"></div>
    <section id="resize-app" class="hidden">
      <button id="resize-open"></button>
      <button id="resize-paste"></button>
      <button id="resize-copy" disabled></button>
      <button id="resize-download" disabled></button>
      <span id="resize-source-info"></span>
      <input type="number" id="standalone-resize-w" value="4">
      <input type="number" id="standalone-resize-h" value="4">
      <select id="standalone-resize-quality">
        <option value="high" selected>Cao</option>
        <option value="medium">Trung bình</option>
        <option value="low">Thấp</option>
      </select>
      <input type="checkbox" id="standalone-resize-pixelated">
      <button id="standalone-aspect-lock"></button>
      <input type="file" id="resize-file-input">
      <section id="resize-preview-area">
        <div id="resize-empty-state"></div>
        <canvas id="resize-preview" class="hidden"></canvas>
      </section>
    </section>`;
}

function loadedApp() {
  const app = new ResizeApp();
  app.sourceCanvas.width = 8;
  app.sourceCanvas.height = 8;
  app.sourceWidth = 8;
  app.sourceHeight = 8;
  return app;
}

describe('ResizeApp render smoothing', () => {
  beforeEach(fixture);

  it('applies the chosen smoothing quality when pixel art is off', () => {
    const app = loadedApp();
    app.qualitySelect.value = 'low';

    expect(app.render()).toBe(true);

    const ctx = app.preview.getContext('2d');
    expect(ctx.imageSmoothingEnabled).toBe(true);
    expect(ctx.imageSmoothingQuality).toBe('low');
  });

  it('disables smoothing for pixel art regardless of the quality level', () => {
    const app = loadedApp();
    app.qualitySelect.value = 'high';
    app.pixelatedInput.checked = true;

    expect(app.render()).toBe(true);

    const ctx = app.preview.getContext('2d');
    expect(ctx.imageSmoothingEnabled).toBe(false);
  });
});
