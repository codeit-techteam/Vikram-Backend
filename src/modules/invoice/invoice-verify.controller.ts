import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { InvoiceService } from './invoice.service';

@ApiTags('Invoice verification')
@Controller({ version: '1', path: 'invoices' })
export class InvoiceVerifyController {
  constructor(private readonly invoiceService: InvoiceService) {}

  @Public()
  @Get('verify/:token')
  @ApiOperation({
    summary: 'Public invoice verification',
    description:
      'Validates a signed invoice token. Does not return customer phone, address, or line items.',
  })
  async verify(@Param('token') token: string) {
    const data = await this.invoiceService.verifyPublicToken(token);
    return { success: true, message: 'Invoice verification result', data };
  }
}
