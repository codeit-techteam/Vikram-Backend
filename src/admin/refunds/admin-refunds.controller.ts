import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AdminJwtAuthGuard } from '../guards/admin-jwt-auth.guard';
import { AdminRolesGuard } from '../guards/admin-roles.guard';
import { AdminPermissionsGuard } from '../guards/admin-permissions.guard';
import { AdminPermissions } from '../decorators/admin-permissions.decorator';
import { ADMIN_PERMISSIONS } from '../constants/admin-rbac.constants';
import { CurrentAdmin } from '../decorators/current-admin.decorator';
import type { AuthenticatedAdmin } from '../auth/admin-jwt.strategy';
import { RefundsService } from '../../modules/refunds/refunds.service';
import {
  AdminRefundActionDto,
  AdminRefundQueryDto,
} from '../../modules/refunds/dto/refunds.dto';
import { BusinessConfigService } from '../../modules/business/business-config.service';

@ApiTags('Admin Refunds')
@ApiBearerAuth()
@Controller({ version: '1', path: 'admin/refunds' })
@UseGuards(AdminJwtAuthGuard, AdminRolesGuard, AdminPermissionsGuard)
export class AdminRefundsController {
  constructor(
    private readonly refundsService: RefundsService,
    private readonly businessConfig: BusinessConfigService,
  ) {}

  @Get('dashboard')
  @AdminPermissions(ADMIN_PERMISSIONS.FINANCE_VIEW)
  async dashboard() {
    const data = await this.refundsService.adminDashboard();
    return { success: true, message: 'Refund dashboard fetched', data };
  }

  @Get()
  @AdminPermissions(ADMIN_PERMISSIONS.FINANCE_VIEW)
  async list(@Query() query: AdminRefundQueryDto) {
    const data = await this.refundsService.adminList(query);
    return { success: true, message: 'Refund requests fetched', data };
  }

  @Get('policy')
  @AdminPermissions(ADMIN_PERMISSIONS.FINANCE_VIEW)
  async policy() {
    const data = await this.businessConfig.getRefundPolicy();
    return { success: true, message: 'Refund policy fetched', data };
  }

  @Patch('policy')
  @AdminPermissions(ADMIN_PERMISSIONS.FINANCE_MANAGE)
  async updatePolicy(
    @Body() body: Record<string, unknown>,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.businessConfig.upsertRefundPolicy({
      ...body,
      updatedBy: admin.email ?? admin.id,
    });
    return { success: true, message: 'Refund policy updated', data };
  }

  @Get(':id')
  @AdminPermissions(ADMIN_PERMISSIONS.FINANCE_VIEW)
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.refundsService.adminDetail(id);
    return { success: true, message: 'Refund request fetched', data };
  }

  @Post(':id/:action')
  @AdminPermissions(ADMIN_PERMISSIONS.FINANCE_MANAGE)
  async act(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('action') action: string,
    @Body() dto: AdminRefundActionDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.refundsService.adminAct(id, action, dto, {
      id: admin.id,
      name: admin.email ?? admin.id,
      role: admin.role,
    });
    return { success: true, message: 'Refund action recorded', data };
  }
}
