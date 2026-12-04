import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AdminPermission } from '../constants/admin-rbac.constants';
import { hasAdminPermission } from '../constants/admin-rbac.constants';
import type { AuthenticatedAdmin } from '../auth/admin-jwt.strategy';

export const ADMIN_PERMISSIONS_KEY = 'admin_permissions';

@Injectable()
export class AdminPermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<AdminPermission[]>(
      ADMIN_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || required.length === 0) return true;

    const request = context
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedAdmin }>();
    const admin = request.user;
    if (!admin) throw new ForbiddenException('Access denied');

    const allowed = required.every((permission) =>
      hasAdminPermission(admin.role, permission),
    );
    if (!allowed) {
      throw new ForbiddenException(
        'You do not have permission to perform this action',
      );
    }
    return true;
  }
}
