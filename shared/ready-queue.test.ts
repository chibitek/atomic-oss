import { describe, expect, it } from 'vitest';
import { readyQueue, readyStatus } from './ready-queue';
const base = { title: 'Report', createdAt: 1 };
describe('ready queue', () => {
  it('orders waiting and unreviewed results ahead of running and old conversations', () => {
    const tasks = [
      { ...base, threadId: 'old', updatedAt: 100 },
      { ...base, threadId: 'working', busy: true },
      { ...base, threadId: 'ready', readyResult: { id: 'r1', at: 20 } },
      { ...base, threadId: 'waiting', activity: 'waiting-on-you', reviewedResultId: 'r1' },
    ];
    expect(readyQueue(tasks).map(t => t.threadId)).toEqual(['waiting', 'ready', 'working', 'old']);
    expect(tasks[0].threadId).toBe('old');
  });
  it('reviewing one response never clears a newer result or a waiting approval', () => {
    const task = { ...base, threadId: 'one', readyResult: { id: 'r1', at: 20 }, reviewedResultId: 'r1' };
    expect(readyStatus(task)).toBe('other');
    expect(readyStatus({ ...task, readyResult: { id: 'r2', at: 21 } })).toBe('ready');
    expect(readyStatus({ ...task, activity: 'waiting-on-you' })).toBe('waiting');
  });
  it('keeps internal operations and detached routine executions out', () => {
    expect(readyQueue(['Team incidents', 'Primary Bot sweeps'].map(title => ({ ...base, threadId: title, title })))).toEqual([]);
    expect(readyQueue([{ ...base, threadId: 'run', routineRunId: 'internal' }])).toEqual([]);
  });
});
