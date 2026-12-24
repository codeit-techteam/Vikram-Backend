import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AdminJwtAuthGuard } from '../guards/admin-jwt-auth.guard';
import { AdminRolesGuard } from '../guards/admin-roles.guard';
import { AdminPermissionsGuard } from '../guards/admin-permissions.guard';
import { AdminPermissions } from '../decorators/admin-permissions.decorator';
import { ADMIN_PERMISSIONS } from '../constants/admin-rbac.constants';
import { CurrentAdmin } from '../decorators/current-admin.decorator';
import type { AuthenticatedAdmin } from '../auth/admin-jwt.strategy';
import { BusinessConfigService } from '../../modules/business/business-config.service';

@ApiTags('Admin Business Config')
@ApiBearerAuth()
@Controller({ version: '1', path: 'admin/business' })
@UseGuards(AdminJwtAuthGuard, AdminRolesGuard, AdminPermissionsGuard)
export class AdminBusinessController {
  constructor(private readonly businessConfig: BusinessConfigService) {}

  @Get()
  @AdminPermissions(ADMIN_PERMISSIONS.SETTINGS_VIEW)
  async get() {
    const profile = await this.businessConfig.getSellerProfile();
    return {
      success: true,
      message: 'Business profile fetched',
      data: {
        ...profile,
        gstIssues: this.businessConfig.gstConfigIssues(profile),
        gstCompliant: this.businessConfig.isGstCompliant(profile),
      },
    };
  }

  @Patch()
  @AdminPermissions(ADMIN_PERMISSIONS.SETTINGS_MANAGE)
  async update(
    @Body() body: Record<string, string>,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    await this.businessConfig.upsertSellerProfile({
      ...body,
      updatedBy: admin.email ?? admin.id,
    });
    return this.get();
  }
}
