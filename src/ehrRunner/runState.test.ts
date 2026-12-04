import { describe, expect, it } from 'vitest';
import { EMPTY_RUN_STATE, restoreRunState, type RunState } from './runState';

const state = (over: Partial<RunState> = {}): RunState => ({ ...EMPTY_RUN_STATE, ...over });

describe('restoreRunState', () => {
  it('keeps a watch that has not expired', () => {
    const watching = { id: 'a', tabId: 3, until: 2000 };
    expect(restoreRunState(state({ watching }), 1000).watching).toEqual(watching);
  });
  it('drops an expired watch', () => {
    expect(restoreRunState(state({ watching: { id: 'a', tabId: 3, until: 1000 } }), 1000).watching).toBeNull();
  });
  it('drops an old string watch', () => {
    expect(restoreRunState(state({ watching: 'a' as never }), 1000).watching).toBeNull();
  });
  it('puts the busy request first in the queue and clears busy', () => {
    const r = restoreRunState(state({ queue: ['x', 'b', 'y'], busy: { id: 'b', step: 'Filling' } }), 1000);
    expect(r.queue).toEqual(['b', 'x', 'y']);
    expect(r.busy).toBeNull();
  });
});
