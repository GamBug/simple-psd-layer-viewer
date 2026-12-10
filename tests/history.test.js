import { describe, it, expect, beforeEach } from 'vitest';
import { HistoryManager } from '../src/history.js';

describe('HistoryManager Unit Tests', () => {
  let history;

  beforeEach(() => {
    history = new HistoryManager(10, 100 * 1024 * 1024);
  });

  it('should initialize with empty undo and redo stacks', () => {
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
    expect(history.undoStack.length).toBe(0);
    expect(history.redoStack.length).toBe(0);
  });

  it('should push and pop undo entry', () => {
    const entry = { type: 'draw', layerId: 'l1', imageData: null };
    history.push(entry);

    expect(history.canUndo).toBe(true);
    expect(history.canRedo).toBe(false);

    const popped = history.popUndo();
    expect(popped.type).toBe('draw');
    expect(history.canUndo).toBe(false);
  });

  it('should clear redo stack when a new action is pushed', () => {
    history.pushRedo({ type: 'draw', layerId: 'l1' });
    expect(history.canRedo).toBe(true);

    history.push({ type: 'draw', layerId: 'l2' });
    expect(history.canRedo).toBe(false);
  });

  it('should push and pop redo entry', () => {
    const entry = { type: 'resize', layerId: 'l1' };
    history.pushRedo(entry);

    expect(history.canRedo).toBe(true);

    const popped = history.popRedo();
    expect(popped.type).toBe('resize');
    expect(history.canRedo).toBe(false);
  });

  it('should skip undo entries that fail the applicability check', () => {
    history.push({ type: 'draw', layerId: 'l1' });
    history.push({ type: 'draw', layerId: 'deleted' });
    history.push({ type: 'draw', layerId: 'deleted-too' });

    const applicable = (entry) => entry.layerId === 'l1';
    const popped = history.popUndoWhere(applicable);

    expect(popped.layerId).toBe('l1');
    expect(history.canUndo).toBe(false);
  });

  it('should return null and empty the stack when no undo entry is applicable', () => {
    history.push({ type: 'draw', layerId: 'deleted' });

    expect(history.popUndoWhere(() => false)).toBeNull();
    expect(history.canUndo).toBe(false);
    expect(history.estimatedMemoryBytes).toBe(0);
  });

  it('should return the top applicable entry without skipping when it already passes', () => {
    history.push({ type: 'draw', layerId: 'l1' });
    history.push({ type: 'draw', layerId: 'l2' });

    const popped = history.popUndoWhere((entry) => entry.layerId === 'l2');

    expect(popped.layerId).toBe('l2');
    expect(history.undoStack.length).toBe(1);
  });

  it('should skip redo entries that fail the applicability check', () => {
    history.pushRedo({ type: 'draw', layerId: 'l1' });
    history.pushRedo({ type: 'draw', layerId: 'deleted' });
    history.pushRedo({ type: 'draw', layerId: 'deleted-too' });

    const popped = history.popRedoWhere((entry) => entry.layerId === 'l1');

    expect(popped.layerId).toBe('l1');
    expect(history.canRedo).toBe(false);
  });

  it('should return null and empty the redo stack when no redo entry is applicable', () => {
    history.pushRedo({ type: 'draw', layerId: 'deleted' });

    expect(history.popRedoWhere(() => false)).toBeNull();
    expect(history.canRedo).toBe(false);
    expect(history.estimatedMemoryBytes).toBe(0);
  });

  it('should return the top applicable redo entry without skipping when it already passes', () => {
    history.pushRedo({ type: 'draw', layerId: 'l1' });
    history.pushRedo({ type: 'draw', layerId: 'l2' });

    const popped = history.popRedoWhere((entry) => entry.layerId === 'l2');

    expect(popped.layerId).toBe('l2');
    expect(history.redoStack.length).toBe(1);
  });

  it('should return null when the redo stack is empty', () => {
    expect(history.popRedoWhere(() => true)).toBeNull();
  });

  it('should clear all stacks on clear()', () => {
    history.push({ type: 'draw' });
    history.pushRedo({ type: 'draw' });

    history.clear();
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
  });
});
