import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { SWAGGER_BEARER_AUTH } from '../../common/constants/swagger.constants';
import type { AuthenticatedAdmin } from '../auth/admin-jwt.strategy';
import { AuditService } from '../audit/audit.service';
import { ROLE_GROUPS } from '../constants/admin-rbac.constants';
import { ApiAdminRoles } from '../decorators/api-admin-roles.decorator';
import { AdminRoles } from '../decorators/admin-roles.decorator';
import { CurrentAdmin } from '../decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../guards/admin-jwt-auth.guard';
import { AdminRolesGuard } from '../guards/admin-roles.guard';
import { AdminPaymentsService } from './admin-payments.service';
import {
  AdminCreatePaymentRefundDto,
  AdminPaymentsQueryDto,
} from './dto/admin-payments.dto';

@ApiTags('Admin Payments')
@Controller({ version: '1', path: 'admin/payments' })
@UseGuards(AdminJwtAuthGuard, AdminRolesGuard)
@ApiBearerAuth(SWAGGER_BEARER_AUTH)
export class AdminPaymentsController {
  constructor(
    private readonly paymentsService: AdminPaymentsService,
    private readonly auditService: AuditService,
  ) {}

  @Get()
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiAdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'List Razorpay gateway payments',
    description:
      'Online payment attempts with status summary. Never returns Key Secret.',
  })
  async list(@Query() query: AdminPaymentsQueryDto) {
    const result = await this.paymentsService.list(query);
    return {
      success: true,
      message: 'Payments fetched',
      data: result.data,
      summary: result.summary,
      meta: result.meta,
    };
  }

  @Get(':id')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiAdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Payment detail with refund and webhook history',
  })
  @ApiParam({ name: 'id', description: 'Internal payment UUID' })
  async getById(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.paymentsService.getById(id);
    return { success: true, message: 'Payment detail fetched', data };
  }

  @Post(':id/reconcile')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiAdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Reconcile payment status with Razorpay',
  })
  @ApiParam({ name: 'id', description: 'Internal payment UUID' })
  async reconcile(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.paymentsService.reconcile(id);
    await this.auditService.log({
      adminUserId: admin.id,
      adminEmail: admin.email,
      action: 'RECONCILE',
      resource: 'Payment',
      resourceId: id,
    });
    return { success: true, message: 'Payment reconciled', data };
  }

  @Post(':id/refund')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiAdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Issue a Razorpay refund for a captured payment',
    description:
      'Full or partial refund via Razorpay. Idempotent when the same key/amount is reused.',
  })
  @ApiParam({ name: 'id', description: 'Internal payment UUID' })
  async refund(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminCreatePaymentRefundDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.paymentsService.refund(id, dto, admin.id);
    await this.auditService.log({
      adminUserId: admin.id,
      adminEmail: admin.email,
      action: 'REFUND',
      resource: 'Payment',
      resourceId: id,
      newValue: {
        amountPaise: dto.amountPaise ?? null,
        reason: dto.reason,
      },
    });
    return { success: true, message: 'Refund initiated', data };
  }
}
