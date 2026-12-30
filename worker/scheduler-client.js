import { HttpError } from './http.js';

export const SCHEDULER_INSTANCE_NAME = 'global';
const INTERNAL_ORIGIN = 'https://scheduler.internal';

export function getSchedulerStub(env) {
  if (!env?.SCHEDULER) return null;
  try {
    const id = env.SCHEDULER.idFromName(SCHEDULER_INSTANCE_NAME);
    return env.SCHEDULER.get(id);
  } catch (err) {
    console.error('[scheduler] unable to get Durable Object stub:', err?.message || err);
    return null;
  }
}

/**
 * Ask the Scheduler Durable Object to recompute its next alarm from D1.
 * A sync failure must not fail the account write; /status on the overview
 * endpoint reconciles the alarm again on the next visit.
 */
export async function syncScheduler(env) {
  const stub = getSchedulerStub(env);
  if (!stub) return null;
  try {
    const res = await stub.fetch(`${INTERNAL_ORIGIN}/sync`, { method: 'POST' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.error('[scheduler] sync failed:', err?.message || err);
    return null;
  }
}

export async function fetchSchedulerStatus(env) {
  const stub = getSchedulerStub(env);
  if (!stub) return null;
  try {
    const res = await stub.fetch(`${INTERNAL_ORIGIN}/status`, { method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.error('[scheduler] status failed:', err?.message || err);
    return null;
  }
}

/**
 * Manual "run due now" goes through the same Durable Object instance so it is
 * serialized with Alarm invocations and reschedules the next alarm afterwards.
 */
export async function triggerSchedulerRun(env) {
  const stub = getSchedulerStub(env);
  if (!stub) {
    throw new HttpError(
      503,
      'scheduler_unavailable',
      '调度器未配置（缺少 SCHEDULER Durable Object 绑定），请重新部署 Worker',
    );
  }
  let res;
  try {
    res = await stub.fetch(`${INTERNAL_ORIGIN}/run-due`, { method: 'POST' });
  } catch (err) {
    throw new HttpError(502, 'scheduler_error', '调度器暂时不可用，请稍后重试');
  }
  if (!res.ok) {
    throw new HttpError(502, 'scheduler_error', '调度器执行失败，请稍后重试');
  }
  return res.json();
}
