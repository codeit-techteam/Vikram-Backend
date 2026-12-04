import { SetMetadata } from '@nestjs/common';
import type { AdminPermission } from '../constants/admin-rbac.constants';
import { ADMIN_PERMISSIONS_KEY } from '../guards/admin-permissions.guard';

export const AdminPermissions = (...permissions: AdminPermission[]) =>
  SetMetadata(ADMIN_PERMISSIONS_KEY, permissions);
