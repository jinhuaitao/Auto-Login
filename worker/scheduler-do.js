import { ensureSchema } from './schema.js';
import { errorResponse, json, HttpError } from './http.js';
import { MAX_DUE_PER_TICK, runScheduler } from './service.js';

const MAX_BATCHES_PER_WAKE = 8;
const RETRY_DELAY_MS = 60_000;

/**
 * Single global Durable Object that owns the scheduling alarm.
 *
 * D1 `accounts.next_run_at` is the source of truth. After every account
 * mutation the Worker calls /sync; the object stores an Alarm at the earliest
 * next_run_at. When the Alarm fires it processes due accounts, advances their
 * schedules and sets the next Alarm. No Cloudflare Cron Trigger is involved.
 */
export class Scheduler {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    // Tests can inject a fake fetch implementation; production uses global fetch.
    this.fetchImpl = undefined;
  }

  async earliestNextRun() {
    const row = await this.env.DB.prepare(
      'SELECT MIN(next_run_at) AS next_run_at FROM accounts WHERE enabled = 1 AND next_run_at IS NOT NULL',
    ).first();
    return row?.next_run_at ?? null;
  }

  /**
   * Align the stored Alarm with the earliest next_run_at in D1.
   */
  async reconcile() {
    await ensureSchema(this.env);
    const nextRunAt = await this.earliestNextRun();
    if (nextRunAt === null) {
      await this.state.storage.deleteAlarm();
      return { alarmAt: null, nextRunAt: null };
    }
    const current = await this.state.storage.getAlarm();
    if (current !== nextRunAt) {
      await this.state.storage.setAlarm(nextRunAt);
    }
    return { alarmAt: nextRunAt, nextRunAt };
  }

  async status() {
    const state = await this.reconcile();
    return { ...state, now: Date.now() };
  }

  /**
   * Process due accounts in bounded batches (25 accounts per batch, up to
   * 8 batches per wake), then set the Alarm for the next earliest account.
   * If more accounts remain due after the batch cap, the new Alarm timestamp
   * is in the past and Cloudflare delivers it again immediately.
   */
  async runDue() {
    const startedAt = Date.now();
    const totals = {
      locked: false,
      due: 0,
      executed: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      errors: [],
      batches: 0,
      durationMs: 0,
      nextAlarmAt: null,
    };

    for (let batch = 0; batch < MAX_BATCHES_PER_WAKE; batch += 1) {
      const summary = await runScheduler(this.env, {
        now: Date.now(),
        fetchImpl: this.fetchImpl,
      });
      totals.batches += 1;
      totals.errors.push(...(summary.errors || []));

      if (summary.locked) {
        totals.locked = true;
        break;
      }

      totals.due += summary.due;
      totals.executed += summary.executed;
      totals.succeeded += summary.succeeded;
      totals.failed += summary.failed;
      totals.skipped += summary.skipped;

      if (summary.due < MAX_DUE_PER_TICK) break;
      if (summary.executed === 0) break;
    }

    if (totals.locked) {
      // Another run holds the lease. Do not reschedule into the past (that
      // would cause an immediate Alarm hot loop); retry shortly instead.
      const nextRunAt = await this.earliestNextRun();
      const retryAt = nextRunAt === null ? null : Math.max(nextRunAt, Date.now() + 15_000);
      if (retryAt === null) await this.state.storage.deleteAlarm();
      else await this.state.storage.setAlarm(retryAt);
      totals.nextAlarmAt = retryAt;
      totals.durationMs = Date.now() - startedAt;
      return totals;
    }

    const next = await this.reconcile();
    totals.nextAlarmAt = next.alarmAt;
    totals.durationMs = Date.now() - startedAt;
    return totals;
  }

  async alarm() {
    try {
      const summary = await this.runDue();
      console.log(
        '[alarm]',
        JSON.stringify({
          due: summary.due,
          executed: summary.executed,
          succeeded: summary.succeeded,
          failed: summary.failed,
          batches: summary.batches,
          nextAlarmAt: summary.nextAlarmAt,
        }),
      );
    } catch (err) {
      console.error('[alarm] failed:', err?.message || err);
      // Never leave the object without an alarm after a failed run.
      try {
        const nextRunAt = await this.earliestNextRun();
        if (nextRunAt === null) {
          await this.state.storage.deleteAlarm();
        } else {
          const retryAt = Math.max(nextRunAt, Date.now() + RETRY_DELAY_MS);
          await this.state.storage.setAlarm(retryAt);
        }
      } catch (retryErr) {
        console.error('[alarm] reschedule failed:', retryErr?.message || retryErr);
        try {
          await this.state.storage.setAlarm(Date.now() + RETRY_DELAY_MS);
        } catch {
          /* storage unavailable; next account mutation will resync */
        }
      }
    }
  }

  async fetch(request) {
    try {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();

      if (url.pathname === '/sync' && method === 'POST') {
        return json(await this.status());
      }
      if (url.pathname === '/status' && method === 'GET') {
        return json(await this.status());
      }
      if (url.pathname === '/run-due' && method === 'POST') {
        return json(await this.runDue());
      }
      throw new HttpError(404, 'not_found', '调度器接口不存在');
    } catch (err) {
      return errorResponse(err);
    }
  }
}
