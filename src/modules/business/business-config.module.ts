import { Global, Module } from '@nestjs/common';
import { BusinessConfigService } from './business-config.service';

@Global()
@Module({
  providers: [BusinessConfigService],
  exports: [BusinessConfigService],
})
export class BusinessConfigModule {}
