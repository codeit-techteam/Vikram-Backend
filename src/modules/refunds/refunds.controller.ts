import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { CurrentCustomer } from '../../common/decorators/current-customer.decorator';
import type { AuthenticatedCustomer } from '../../auth/jwt/jwt-payload.interface';
import { R2StorageService } from '../../storage/r2.service';
import { MEDIA_FOLDERS } from '../../storage/media-folders';
import {
  CreateRefundRequestDto,
  CustomerRefundInfoDto,
} from './dto/refunds.dto';
import { RefundsService } from './refunds.service';

const EVIDENCE_MIME =
  /^(image\/(jpeg|jpg|png|webp)|video\/(mp4|quicktime|webm))$/i;
const MAX_EVIDENCE_BYTES = 12 * 1024 * 1024;

@ApiTags('Refunds')
@ApiBearerAuth()
@Controller({ version: '1' })
export class RefundsController {
  constructor(
    private readonly refundsService: RefundsService,
    private readonly storage: R2StorageService,
  ) {}

  @Get('refunds/policy')
  @ApiOperation({ summary: 'Customer-visible refund and return policy' })
  async policy() {
    const data = await this.refundsService.getPolicyForCustomer();
    return { success: true, message: 'Refund policy fetched', data };
  }

  @Post('refunds/evidence')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_EVIDENCE_BYTES },
    }),
  )
  async uploadEvidence(
    @CurrentCustomer() _customer: AuthenticatedCustomer,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException('Evidence file is required.');
    if (!EVIDENCE_MIME.test(file.mimetype || '')) {
      throw new BadRequestException(
        'Upload a JPEG, PNG, WEBP, MP4, MOV, or WEBM file.',
      );
    }
    const uploaded = await this.storage.uploadMulterFile(
      file,
      MEDIA_FOLDERS.REFUND_EVIDENCE,
    );
    return {
      success: true,
      message: 'Evidence uploaded',
      data: {
        url: uploaded.publicUrl,
        storageKey: uploaded.storageKey,
        mimeType: uploaded.mimeType,
        size: uploaded.size,
      },
    };
  }

  @Get('orders/:orderId/refund-eligibility')
  async eligibility(
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    const data = await this.refundsService.getEligibility(customer.id, orderId);
    return { success: true, message: 'Refund eligibility fetched', data };
  }

  @Post('orders/:orderId/refund-requests')
  async create(
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CreateRefundRequestDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const data = await this.refundsService.createCustomerRequest(
      customer.id,
      orderId,
      dto,
      idempotencyKey,
    );
    return { success: true, message: 'Refund request submitted', data };
  }

  @Get('refunds')
  async list(@CurrentCustomer() customer: AuthenticatedCustomer) {
    const data = await this.refundsService.listCustomerRequests(customer.id);
    return { success: true, message: 'Refund requests fetched', data };
  }

  @Get('refunds/:id')
  async detail(
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const data = await this.refundsService.getCustomerRequest(customer.id, id);
    return { success: true, message: 'Refund request fetched', data };
  }

  @Post('refunds/:id/info')
  async additionalInfo(
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CustomerRefundInfoDto,
  ) {
    const data = await this.refundsService.submitAdditionalInfo(
      customer.id,
      id,
      dto,
    );
    return { success: true, message: 'Additional information submitted', data };
  }

  @Post('refunds/:id/destination')
  async destination(
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CustomerRefundInfoDto,
  ) {
    const data = await this.refundsService.saveRefundDestination(
      customer.id,
      id,
      dto.refundDestination,
    );
    return { success: true, message: 'Refund destination saved', data };
  }
}
