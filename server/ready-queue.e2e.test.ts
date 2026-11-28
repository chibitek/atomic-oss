import { expect, it } from 'vitest';
import { launchVerificationServer, runControlOmb } from '../scripts/control-omb.ts';
it('records completed results and refuses a stale review after a newer response', async () => {
  const fixture = await launchVerificationServer();
  const { url } = fixture.info;
  const call = (path: string, body: unknown) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const { bot } = await runControlOmb(['new-bot', '--name', 'Sample Reviewer', '--url', url]) as any;
    bot.threadId = ((await (await fetch(url + '/api/bots')).json()) as any).bots.find((b: any) => b.id === bot.id).threadId;
    const task = async () => ((await (await fetch(url + '/api/bots')).json()) as any).bots.find((b: any) => b.id === bot.id).tasks.find((t: any) => t.threadId === bot.threadId);
    await runControlOmb(['send', '--bot', bot.id, '--text', 'Write a short greeting.', '--url', url]);
    await expect.poll(async () => Boolean((await task()).readyResult), { timeout: 30_000 }).toBe(true);
    const first = (await task()).readyResult.id;
    const route = `/api/bots/${bot.id}/tasks/${bot.threadId}/review`;
    expect((await call(route, { resultId: first })).status).toBe(200);
    expect((await task()).reviewedResultId).toBe(first);
    await runControlOmb(['send', '--bot', bot.id, '--text', 'Write another greeting.', '--url', url]);
    await expect.poll(async () => (await task()).readyResult.id, { timeout: 30_000 }).not.toBe(first);
    expect((await call(route, { resultId: first })).status).toBe(409);
    expect((await task()).reviewedResultId).toBe(first);
    expect((await call(route, { resultId: 3 })).status).toBe(409);
  } finally { await fixture.close(); }
}, 90_000);
