import { Module, forwardRef } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { NotificationModule } from '../notification/notification.module';
import { RefundsController } from './refunds.controller';
import { RefundsService } from './refunds.service';

@Module({
  imports: [forwardRef(() => PaymentsModule), NotificationModule],
  controllers: [RefundsController],
  providers: [
    RefundsService,
    { provide: 'RefundsService', useExisting: RefundsService },
  ],
  exports: [RefundsService, 'RefundsService'],
})
export class RefundsModule {}
