import { Module } from '@nestjs/common';
import { NotificationModule } from '../notification/notification.module';
import { AisensyClient } from './notifications/aisensy.client';
import { AisensyWebhookController } from './notifications/aisensy-webhook.controller';
import { BulkNotificationProcessor } from './notifications/bulk-notification.processor';
import { BulkNotificationService } from './notifications/bulk-notification.service';
import { BulkController } from './bulk.controller';
import { BulkService } from './bulk.service';

@Module({
  imports: [NotificationModule],
  controllers: [BulkController, AisensyWebhookController],
  providers: [
    BulkService,
    BulkNotificationService,
    BulkNotificationProcessor,
    AisensyClient,
  ],
  exports: [BulkService, BulkNotificationService],
})
export class BulkModule {}
