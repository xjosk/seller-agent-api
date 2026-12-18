import type { IncomingHttpHeaders } from 'node:http';
import { fromNodeHeaders } from 'better-auth/node';
import type { Auth } from '../../auth.js';

export type AdminAuthenticationResult =
  | { readonly status: 'authenticated'; readonly actor: string }
  | { readonly status: 'unauthenticated' }
  | { readonly status: 'forbidden' };

function isAdmin(role: string | null | undefined): boolean {
  return role?.split(',').some((assignedRole) => assignedRole.trim() === 'admin') ?? false;
}

export class AdminAuthService {
  constructor(private readonly auth: Auth) {}

  async authenticate(headers: IncomingHttpHeaders): Promise<AdminAuthenticationResult> {
    const session = await this.auth.api.getSession({ headers: fromNodeHeaders(headers) });
    if (!session) {
      return { status: 'unauthenticated' };
    }
    if (!isAdmin(session.user.role)) {
      return { status: 'forbidden' };
    }
    return { status: 'authenticated', actor: session.user.email };
  }
}
