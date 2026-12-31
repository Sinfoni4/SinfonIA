import {
  authorize,
  type Grant,
  type Principal,
} from '../../../core/authz/authorization.service.js';
import { getRequestContext } from '../middleware/request-context.js';

import { AuthError } from './auth.errors.js';

import type { AuthContext } from './auth.types.js';
import type { Permission } from '../../../core/authz/permissions.js';
import type { PlatformPrincipal } from '../../../core/authz/platform.js';
import type { FastifyRequest } from 'fastify';

export function requireAuthContext(req: FastifyRequest): AuthContext {
  const ctx = getRequestContext(req);
  if (!ctx?.tenantId || !ctx.userId || !ctx.role) {
    throw new AuthError('Authentication required', 'MISSING_TOKEN');
  }

  return {
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    role: ctx.role,
  };
}

export function requirePrincipal(req: FastifyRequest): Principal {
  const ctx = getRequestContext(req);
  return {
    ...requireAuthContext(req),
    extraPermissions: ctx?.extraPermissions,
    disabledFeatures: ctx?.disabledFeatures,
    customPermissions: ctx?.customPermissions ?? null,
  };
}

/** Grants the permission to the authenticated caller, or throws PermissionDeniedError (403). */
export function requirePermission(req: FastifyRequest, permission: Permission): Grant {
  return authorize(requirePrincipal(req), permission);
}

/** Who uses the console (G1); the hook has already checked the person and the route's role. */
export function requirePlatform(req: FastifyRequest): PlatformPrincipal {
  const platform = getRequestContext(req)?.platform;
  if (!platform) throw new AuthError('Platform authentication required', 'MISSING_TOKEN');
  return platform;
}
