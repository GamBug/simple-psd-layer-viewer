import { describe, it, expect, beforeEach } from 'vitest';
import { setActiveToolButtons } from '../src/tool-buttons.js';

describe('setActiveToolButtons', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <button class="tool-btn active" data-tool="select"></button>
      <button class="tool-btn" data-tool="brush"></button>`;
  });

  it('marks only the requested tool as active and pressed', () => {
    setActiveToolButtons('brush');
    const [select, brush] = document.querySelectorAll('.tool-btn');
    expect(select.classList.contains('active')).toBe(false);
    expect(select.getAttribute('aria-pressed')).toBe('false');
    expect(brush.classList.contains('active')).toBe(true);
    expect(brush.getAttribute('aria-pressed')).toBe('true');
  });
});
