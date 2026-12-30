import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SWAGGER_BEARER_AUTH } from '../../common/constants/swagger.constants';
import { AdminJwtAuthGuard } from '../guards/admin-jwt-auth.guard';
import { AdminRolesGuard } from '../guards/admin-roles.guard';
import { AdminRoles } from '../decorators/admin-roles.decorator';
import { ROLE_GROUPS } from '../constants/admin-rbac.constants';
import { CurrentAdmin } from '../decorators/current-admin.decorator';
import type { AuthenticatedAdmin } from '../auth/admin-jwt.strategy';
import { AdminHubsService } from './admin-hubs.service';
import { AdminHubOrdersService } from './admin-hub-orders.service';
import {
  AdminHubOrdersExportQueryDto,
  AdminHubOrdersQueryDto,
  AdminHubQueryDto,
  AddHubDriversDto,
  AddHubInventoryDto,
  AssignHubManagerDto,
  CreateAdminHubDto,
  CreateHubManagerDto,
  ProvisionHubDto,
  UpdateAdminHubDto,
  UpdateHubCoverageDto,
  UpdateHubStatusDto,
} from './dto/admin-hubs.dto';

@ApiTags('Admin Hubs')
@Controller({ version: '1', path: 'admin/hubs' })
@UseGuards(AdminJwtAuthGuard, AdminRolesGuard)
@ApiBearerAuth(SWAGGER_BEARER_AUTH)
export class AdminHubsController {
  constructor(
    private readonly hubsService: AdminHubsService,
    private readonly hubOrdersService: AdminHubOrdersService,
  ) {}

  @Get()
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'List all hubs',
    description:
      'Paginated hub list with search, filters (status, city, state, manager), and sort. SUPER_ADMIN and WAREHOUSE_MANAGER (read-only).',
  })
  @ApiResponse({ status: 200, description: 'Hubs fetched successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — CUSTOMER_EXECUTIVE has no access',
  })
  async findAll(@Query() query: AdminHubQueryDto) {
    const data = await this.hubsService.findAll(query);
    return { success: true, message: 'Hubs fetched', data };
  }

  @Post()
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Create a hub',
    description: 'SUPER_ADMIN only. Creates a new hub in the network.',
  })
  @ApiResponse({ status: 201, description: 'Hub created successfully' })
  @ApiResponse({ status: 409, description: 'Hub code already exists' })
  async create(
    @Body() dto: CreateAdminHubDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.create(dto, admin.id, admin.email);
    return { success: true, message: 'Hub created', data };
  }

  @Post('provision')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Provision hub with manager, inventory, and coverage',
    description:
      'Atomic create: hub + hub manager credentials + inventory + optional drivers/vehicles. Returns one-time plaintext password.',
  })
  @ApiResponse({ status: 201, description: 'Hub provisioned successfully' })
  @ApiResponse({
    status: 409,
    description: 'Hub code or manager already exists',
  })
  async provision(
    @Body() dto: ProvisionHubDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Headers('idempotency-key') idempotencyHeader?: string,
    @Headers('x-request-id') requestId?: string,
  ) {
    const data = await this.hubsService.provision(dto, admin.id, admin.email, {
      idempotencyKey: dto.idempotencyKey || idempotencyHeader,
      requestId,
    });
    return { success: true, message: 'Hub provisioned', data };
  }

  @Get('provision/:operationId')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Get hub provisioning operation status',
    description:
      'Returns the durable status of a hub creation operation for timeout recovery.',
  })
  async getProvisionStatus(@Param('operationId') operationId: string) {
    const data = await this.hubsService.getProvisionStatus(operationId);
    return { success: true, message: 'Hub provision status fetched', data };
  }

  @Get('inventory')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Network hub inventory',
    description:
      'Paginated inventory across hubs. Pass hubId to scope to one hub.',
  })
  async listNetworkInventory(
    @Query('hubId') hubId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('category') category?: string,
  ) {
    const data = await this.hubsService.listNetworkInventory({
      hubId: hubId || undefined,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 50,
      search,
      category,
    });
    return { success: true, message: 'Hub inventory fetched', data };
  }

  @Get('dispatch-logs')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Network hub → customer dispatch logs',
    description: 'Last-mile dispatches. Pass hubId to scope to one hub.',
  })
  async listNetworkDispatchLogs(
    @Query('hubId') hubId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('date') date?: string,
  ) {
    const data = await this.hubsService.listNetworkDispatchLogs({
      hubId: hubId || undefined,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
      search,
      status,
      date,
    });
    return { success: true, message: 'Hub dispatch logs fetched', data };
  }

  @Get(':id/inventory')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Hub inventory summary',
    description:
      'Returns total products, stock value, low stock and out-of-stock counts. Pass paginated=true for item listing.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getInventory(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('category') category?: string,
    @Query('paginated') paginated?: string,
  ) {
    if (paginated === 'true' || page || search || category) {
      const data = await this.hubsService.listInventory(id, {
        page: page ? Number(page) : 1,
        limit: limit ? Number(limit) : 50,
        search,
        category,
      });
      return { success: true, message: 'Hub inventory fetched', data };
    }
    const data = await this.hubsService.getInventorySummary(id);
    return { success: true, message: 'Hub inventory summary fetched', data };
  }

  @Get(':id/summary')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Hub operational summary for network cards',
    description:
      'Returns hub, inventory health, stock, pending orders, requisitions, and transfer counters.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getSummary(@Param('id') id: string) {
    const data = await this.hubsService.getSummary(id);
    return { success: true, message: 'Hub summary fetched', data };
  }

  @Get(':id/dispatch-logs')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Hub → customer dispatch logs',
    description:
      'Last-mile dispatches for the selected hub (orders + hub dispatch records).',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getDispatchLogs(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('date') date?: string,
  ) {
    const data = await this.hubsService.listDispatchLogs(id, {
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
      search,
      status,
      date,
    });
    return { success: true, message: 'Hub dispatch logs fetched', data };
  }

  @Get(':id/orders/dashboard')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Hub order dashboard KPIs',
    description:
      'Returns order counts, revenue, delivery metrics with today vs yesterday trends for a hub.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getOrdersDashboard(@Param('id') id: string) {
    const data = await this.hubOrdersService.getDashboard(id);
    return { success: true, message: 'Hub order dashboard fetched', data };
  }

  @Get(':id/orders/analytics')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Hub order analytics',
    description:
      'Returns weekly/monthly order stats, top products/categories, repeat customers, and pending COD.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getOrdersAnalytics(@Param('id') id: string) {
    const data = await this.hubOrdersService.getAnalytics(id);
    return { success: true, message: 'Hub order analytics fetched', data };
  }

  @Get(':id/orders/active')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({ summary: 'Active hub orders' })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getActiveOrders(
    @Param('id') id: string,
    @Query() query: AdminHubOrdersQueryDto,
  ) {
    const data = await this.hubOrdersService.listActiveOrders(id, query);
    return { success: true, message: 'Active hub orders fetched', data };
  }

  @Get(':id/orders/completed')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({ summary: 'Completed hub orders' })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getCompletedOrders(
    @Param('id') id: string,
    @Query() query: AdminHubOrdersQueryDto,
  ) {
    const data = await this.hubOrdersService.listCompletedOrders(id, query);
    return { success: true, message: 'Completed hub orders fetched', data };
  }

  @Get(':id/orders/cancelled')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({ summary: 'Cancelled hub orders' })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getCancelledOrders(
    @Param('id') id: string,
    @Query() query: AdminHubOrdersQueryDto,
  ) {
    const data = await this.hubOrdersService.listCancelledOrders(id, query);
    return { success: true, message: 'Cancelled hub orders fetched', data };
  }

  @Get(':id/orders/export')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({ summary: 'Export hub orders (CSV, Excel, PDF)' })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async exportOrders(
    @Param('id') id: string,
    @Query() query: AdminHubOrdersExportQueryDto,
    @Res() res: Response,
  ) {
    const file = await this.hubOrdersService.exportOrders(id, query);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename}"`,
    );
    res.send(file.body);
  }

  @Get(':id/orders')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Hub orders',
    description:
      'Paginated hub orders with filters for tab, date range, payment, status, and search.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getOrders(
    @Param('id') id: string,
    @Query() query: AdminHubOrdersQueryDto,
  ) {
    const data = await this.hubOrdersService.listOrders(id, query);
    return { success: true, message: 'Hub orders fetched', data };
  }

  @Get(':id/performance')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Hub performance metrics',
    description:
      "Returns today's orders, monthly orders, revenue, average dispatch time, and fulfillment percentage.",
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async getPerformance(@Param('id') id: string) {
    const data = await this.hubsService.getPerformance(id);
    return { success: true, message: 'Hub performance fetched', data };
  }

  @Patch(':id/status')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Update hub operational status',
    description: 'Enable, disable, or suspend a hub. SUPER_ADMIN only.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateHubStatusDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.updateStatus(
      id,
      dto,
      admin.id,
      admin.email,
    );
    return { success: true, message: 'Hub status updated', data };
  }

  @Patch(':id/manager')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Assign warehouse manager to hub',
    description:
      'Assigns a hub manager to this hub. Deactivates any other active manager on the hub. Only one active manager per hub.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async assignManager(
    @Param('id') id: string,
    @Body() dto: AssignHubManagerDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.assignManager(
      id,
      dto,
      admin.id,
      admin.email,
    );
    return { success: true, message: 'Hub manager assigned', data };
  }

  @Post(':id/manager')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Create hub manager with login credentials',
    description:
      'Creates a Hub Manager user, hashes password, and assigns them exclusively to this hub.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async createManager(
    @Param('id') id: string,
    @Body() dto: CreateHubManagerDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.createManagerForHub(
      id,
      dto,
      admin.id,
      admin.email,
    );
    return { success: true, message: 'Hub manager created', data };
  }

  @Post(':id/inventory')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Add or upsert hub inventory from catalog products',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async addInventory(
    @Param('id') id: string,
    @Body() dto: AddHubInventoryDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.addInventory(
      id,
      dto.items,
      admin.id,
      admin.email,
    );
    return { success: true, message: 'Hub inventory saved', data };
  }

  @Post(':id/drivers')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({ summary: 'Add drivers (and optional vehicles) to a hub' })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async addDrivers(
    @Param('id') id: string,
    @Body() dto: AddHubDriversDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.addDrivers(
      id,
      dto.drivers,
      admin.id,
      admin.email,
    );
    return { success: true, message: 'Drivers added', data };
  }

  @Patch(':id/coverage')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({ summary: 'Update hub coverage radius, coords, and polygon' })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async updateCoverage(
    @Param('id') id: string,
    @Body() dto: UpdateHubCoverageDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.updateCoverage(
      id,
      dto,
      admin.id,
      admin.email,
    );
    return { success: true, message: 'Hub coverage updated', data };
  }

  @Put(':id')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Update hub (PUT alias)',
    description: 'Same as PATCH /admin/hubs/:id',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async replace(
    @Param('id') id: string,
    @Body() dto: UpdateAdminHubDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.update(id, dto, admin.id, admin.email);
    return { success: true, message: 'Hub updated', data };
  }

  @Get(':id')
  @AdminRoles(...ROLE_GROUPS.WAREHOUSE)
  @ApiOperation({
    summary: 'Get hub details',
    description:
      'Returns hub info, manager, inventory summary, pending/completed orders, drivers, vehicles, and performance.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async findOne(@Param('id') id: string) {
    const data = await this.hubsService.findOne(id);
    return { success: true, message: 'Hub fetched', data };
  }

  @Patch(':id')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Update hub',
    description: 'Update any editable hub field. SUPER_ADMIN only.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateAdminHubDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.update(id, dto, admin.id, admin.email);
    return { success: true, message: 'Hub updated', data };
  }

  @Delete(':id')
  @AdminRoles(...ROLE_GROUPS.SUPER_ADMIN_ONLY)
  @ApiOperation({
    summary: 'Soft delete hub',
    description: 'Marks hub as deleted. Never hard deletes. SUPER_ADMIN only.',
  })
  @ApiParam({ name: 'id', description: 'Hub UUID' })
  async remove(
    @Param('id') id: string,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ) {
    const data = await this.hubsService.remove(id, admin.id, admin.email);
    return { success: true, message: 'Hub deleted', data };
  }
}
