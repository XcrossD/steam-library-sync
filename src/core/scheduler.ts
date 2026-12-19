import cron, { type ScheduledTask } from 'node-cron';
import { logger } from './logger.js';

export interface SchedulerStatus {
  enabled: boolean;
  expression: string;
  valid: boolean;
  nextRun: string | null;
}

export class SyncScheduler {
  private task: ScheduledTask | null = null;
  private enabled = false;
  private expression = '0 3 * * *';

  constructor(private readonly onTick: () => Promise<void>) {}

  reschedule(enabled: boolean, expression: string): SchedulerStatus {
    this.stop();
    this.expression = expression.trim();
    const valid = cron.validate(this.expression);

    if (!enabled) {
      this.enabled = false;
      return this.getStatus();
    }

    if (!valid) {
      this.enabled = false;
      throw new Error(`Invalid cron expression: "${this.expression}"`);
    }

    this.enabled = true;
    this.task = cron.schedule(this.expression, () => {
      logger.info(`Running scheduled sync (${this.expression})`);
      this.onTick().catch((err) => {
        logger.error('Scheduled sync failed', err);
      });
    });

    logger.info(`Scheduled automatic sync with cron "${this.expression}"`);
    return this.getStatus();
  }

  stop(): void {
    if (this.task) {
      this.task.stop();
      this.task = null;
    }
  }

  getStatus(): SchedulerStatus {
    let nextRun: string | null = null;
    if (this.task) {
      try {
        const next = this.task.getNextRun();
        nextRun = next ? next.toISOString() : null;
      } catch {
        nextRun = null;
      }
    }
    return {
      enabled: this.enabled,
      expression: this.expression,
      valid: cron.validate(this.expression),
      nextRun,
    };
  }
}
