import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { BulkNotificationService } from './bulk-notification.service';

const POLL_MS = 5000;

/**
 * Database-backed worker. BullMQ is disabled in this deployment, so the
 * outbox rows themselves are the durable queue and survive restarts.
 */
@Injectable()
export class BulkNotificationProcessor
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(BulkNotificationProcessor.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(private readonly notifications: BulkNotificationService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.kick();
    }, POLL_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    this.logger.log(`Bulk notification outbox polling every ${POLL_MS}ms`);
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  kick(): Promise<void> {
    return this.tick();
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const count = await this.notifications.processDue();
      if (count > 0) {
        this.logger.log(`Processed ${count} bulk notification job(s)`);
      }
    } catch (error) {
      this.logger.warn(
        `Bulk notification poll failed: ${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    } finally {
      this.running = false;
    }
  }
}
