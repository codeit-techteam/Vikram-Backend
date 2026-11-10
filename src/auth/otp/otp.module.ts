import { Module } from '@nestjs/common';
import { Msg91OtpService } from './msg91/msg91-otp.service';
import { OtpService } from './otp.service';

@Module({
  providers: [Msg91OtpService, OtpService],
  exports: [Msg91OtpService, OtpService],
})
export class OtpModule {}
