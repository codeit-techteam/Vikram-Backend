import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SWAGGER_BEARER_AUTH } from '../../common/constants/swagger.constants';
import { ADMIN_PERMISSIONS } from '../constants/admin-rbac.constants';
import { AdminPermissions } from '../decorators/admin-permissions.decorator';
import { CurrentAdmin } from '../decorators/current-admin.decorator';
import type { AuthenticatedAdmin } from '../auth/admin-jwt.strategy';
import { AdminJwtAuthGuard } from '../guards/admin-jwt-auth.guard';
import { AdminPermissionsGuard } from '../guards/admin-permissions.guard';
import { AdminWhatsappService } from './admin-whatsapp.service';
import {
  ArchiveWhatsappRecipientQueryDto,
  ConfirmNotificationActionDto,
  UpdateWhatsappRecipientStatusDto,
  UpsertWhatsappRecipientDto,
} from './dto/admin-whatsapp.dto';

@ApiTags('Admin WhatsApp Notifications')
@Controller({ version: '1', path: 'admin/whatsapp/bulk-procurement' })
@UseGuards(AdminJwtAuthGuard, AdminPermissionsGuard)
@ApiBearerAuth(SWAGGER_BEARER_AUTH)
export class AdminWhatsappController {
  constructor(private readonly whatsapp: AdminWhatsappService) {}

  @Get('configuration')
  @AdminPermissions(ADMIN_PERMISSIONS.WHATSAPP_RECIPIENTS_VIEW)
  @ApiOperation({ summary: 'WhatsApp bulk procurement notification configuration' })
  async configuration() {
    const data = await this.whatsapp.configuration();
    return { success: true, message: 'WhatsApp configuration fetched', data };
  }

  @Get('statistics')
  @AdminPermissions(ADMIN_PERMISSIONS.WHATSAPP_RECIPIENTS_VIEW)
  @ApiOperation({ summary: 'WhatsApp bulk procurement notification statistics' })
  async statistics() {
    const data = await this.whatsapp.statistics();
    return { success: true, message: 'WhatsApp statistics fetched', data };
  }

  @Get('recipients')
  @AdminPermissions(ADMIN_PERMISSIONS.WHATSAPP_RECIPIENTS_VIEW)
  @ApiOperation({ summary: 'List WhatsApp notification recipients' })
  async list() {
    const data = await this.whatsapp.listRecipients();
    return { success: true, message: 'WhatsApp recipients fetched', data };
  }

  @Post('recipients')
  @AdminPermissions(ADMIN_PERMISSIONS.WHATSAPP_RECIPIENTS_CREATE)
  @ApiOperation({ summary: 'Add a WhatsApp notification recipient' })
  async create(
    @Body() dto: UpsertWhatsappRecipientDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.whatsapp.createRecipient(dto, admin);
    return { success: true, message: 'Recipient added', data };
  }

  @Patch('recipients/:id')
  @AdminPermissions(ADMIN_PERMISSIONS.WHATSAPP_RECIPIENTS_UPDATE)
  @ApiOperation({ summary: 'Update a WhatsApp notification recipient' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpsertWhatsappRecipientDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.whatsapp.updateRecipient(id, dto, admin);
    return { success: true, message: 'Recipient updated', data };
  }

  @Patch('recipients/:id/status')
  @AdminPermissions(ADMIN_PERMISSIONS.WHATSAPP_RECIPIENTS_UPDATE)
  @ApiOperation({ summary: 'Activate or deactivate a WhatsApp recipient' })
  async status(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWhatsappRecipientStatusDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.whatsapp.updateStatus(id, dto, admin);
    return { success: true, message: 'Recipient status updated', data };
  }

  @Delete('recipients/:id')
  @AdminPermissions(ADMIN_PERMISSIONS.WHATSAPP_RECIPIENTS_DELETE)
  @ApiOperation({ summary: 'Archive a WhatsApp notification recipient' })
  async archive(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ArchiveWhatsappRecipientQueryDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.whatsapp.archiveRecipient(id, query, admin);
    return { success: true, message: 'Recipient archived', data };
  }

  @Post('recipients/:id/test')
  @AdminPermissions(ADMIN_PERMISSIONS.WHATSAPP_NOTIFICATIONS_TEST)
  @ApiOperation({ summary: 'Send a test WhatsApp notification to one recipient' })
  async test(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmNotificationActionDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.whatsapp.sendTest(id, dto.confirm, admin);
    return { success: true, message: 'Test notification submitted', data };
  }
}
