import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedCustomer } from '../../auth/jwt/jwt-payload.interface';
import {
  SWAGGER_BEARER_AUTH,
  SWAGGER_TAGS,
} from '../../common/constants/swagger.constants';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponseDto } from '../../common/dto/api-response.dto';
import {
  CreateGstAccountDto,
  GstAccountResponseDto,
  GstVerificationResponseDto,
  UpdateGstAccountDto,
  VerifyGstinDto,
} from './dto/gst.dto';
import { GstVerifyRateLimitGuard } from './gst-rate-limit.guard';
import { GstService } from './gst.service';

@ApiTags(SWAGGER_TAGS.CUSTOMER)
@ApiBearerAuth(SWAGGER_BEARER_AUTH)
@Controller({ version: '1', path: 'customer/gst' })
export class GstController {
  constructor(private readonly gstService: GstService) {}

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @UseGuards(GstVerifyRateLimitGuard)
  @ApiOperation({
    summary: 'Verify GSTIN via Surepass production API (does not save)',
  })
  @ApiResponse({ status: 200, type: GstVerificationResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 429, type: ApiErrorResponseDto })
  @ApiResponse({ status: 503, type: ApiErrorResponseDto })
  async verify(
    @CurrentUser() user: AuthenticatedCustomer,
    @Body() dto: VerifyGstinDto,
  ): Promise<{
    success: boolean;
    message: string;
    data: GstVerificationResponseDto;
  }> {
    const data = await this.gstService.verifyGstin(user.id, dto.gstin);
    return {
      success: true,
      message: 'GSTIN verified successfully',
      data,
    };
  }

  @Get('accounts')
  @ApiOperation({ summary: 'List active GST accounts for the customer' })
  @ApiResponse({ status: 200, type: [GstAccountResponseDto] })
  async list(
    @CurrentUser() user: AuthenticatedCustomer,
  ): Promise<{
    success: boolean;
    message: string;
    data: GstAccountResponseDto[];
  }> {
    const data = await this.gstService.listAccounts(user.id);
    return {
      success: true,
      message: 'GST accounts fetched successfully',
      data,
    };
  }

  @Get('accounts/:id')
  @ApiOperation({ summary: 'Get GST account details' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: 200, type: GstAccountResponseDto })
  @ApiResponse({ status: 404, type: ApiErrorResponseDto })
  async getOne(
    @CurrentUser() user: AuthenticatedCustomer,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{
    success: boolean;
    message: string;
    data: GstAccountResponseDto;
  }> {
    const data = await this.gstService.getAccount(user.id, id);
    return {
      success: true,
      message: 'GST account fetched successfully',
      data,
    };
  }

  @Post('accounts')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Save a GST account using a trusted verificationToken from /verify',
  })
  @ApiResponse({ status: 201, type: GstAccountResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async create(
    @CurrentUser() user: AuthenticatedCustomer,
    @Body() dto: CreateGstAccountDto,
  ): Promise<{
    success: boolean;
    message: string;
    data: GstAccountResponseDto;
  }> {
    const data = await this.gstService.createAccount(user.id, dto);
    return {
      success: true,
      message: 'GST account saved successfully',
      data,
    };
  }

  @Patch('accounts/:id')
  @ApiOperation({
    summary:
      'Update permitted GST account fields (GSTIN change requires re-verify)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: 200, type: GstAccountResponseDto })
  async update(
    @CurrentUser() user: AuthenticatedCustomer,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateGstAccountDto,
  ): Promise<{
    success: boolean;
    message: string;
    data: GstAccountResponseDto;
  }> {
    const data = await this.gstService.updateAccount(user.id, id, dto);
    return {
      success: true,
      message: 'GST account updated successfully',
      data,
    };
  }

  @Patch('accounts/:id/default')
  @ApiOperation({ summary: 'Set default GST account' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: 200, type: GstAccountResponseDto })
  async setDefault(
    @CurrentUser() user: AuthenticatedCustomer,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{
    success: boolean;
    message: string;
    data: GstAccountResponseDto;
  }> {
    const data = await this.gstService.setDefault(user.id, id);
    return {
      success: true,
      message: 'Default GST account updated',
      data,
    };
  }

  @Delete('accounts/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Archive (soft-delete) a GST account' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: 200, type: GstAccountResponseDto })
  async archive(
    @CurrentUser() user: AuthenticatedCustomer,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{
    success: boolean;
    message: string;
    data: GstAccountResponseDto;
  }> {
    const data = await this.gstService.archiveAccount(user.id, id);
    return {
      success: true,
      message: 'GST account archived successfully',
      data,
    };
  }
}
