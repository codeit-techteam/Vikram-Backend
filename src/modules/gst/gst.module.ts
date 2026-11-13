import { Module } from '@nestjs/common';
import { GstController } from './gst.controller';
import { GstVerifyRateLimitGuard } from './gst-rate-limit.guard';
import { GstService } from './gst.service';
import { SurepassGstService } from './surepass/surepass-gst.service';

@Module({
  controllers: [GstController],
  providers: [GstService, SurepassGstService, GstVerifyRateLimitGuard],
  exports: [GstService, SurepassGstService],
})
export class GstModule {}
