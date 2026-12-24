import { Global, Module } from '@nestjs/common';
import { OrderInventoryService } from './order-inventory.service';

@Global()
@Module({
  providers: [OrderInventoryService],
  exports: [OrderInventoryService],
})
export class InventoryModule {}
