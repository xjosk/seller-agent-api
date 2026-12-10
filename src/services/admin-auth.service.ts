import { createHash, timingSafeEqual } from 'node:crypto';

const ACTOR_PATTERN = /^[a-z0-9._-]{1,64}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

interface ActorCredentials {
  readonly actor: string;
  readonly tokenDigest: Buffer;
}

function digest(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function validToken(token: string): boolean {
  return (
    BASE64URL_PATTERN.test(token) &&
    Buffer.from(token, 'base64url').toString('base64url') === token &&
    Buffer.from(token, 'base64url').length >= 32
  );
}

export class AdminAuthService {
  private readonly credentials: readonly ActorCredentials[];

  constructor(configuration: string | undefined) {
    this.credentials = AdminAuthService.parseConfiguration(configuration);
  }

  authenticate(authorization: string | undefined): string | null {
    const match = authorization ? /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization) : null;
    const receivedDigest = match?.[1] ? digest(match[1]) : null;
    let authenticatedActor: string | null = null;

    for (const credential of this.credentials) {
      const valid =
        receivedDigest !== null && timingSafeEqual(receivedDigest, credential.tokenDigest);
      if (valid) {
        authenticatedActor = credential.actor;
      }
    }

    return authenticatedActor;
  }

  private static parseConfiguration(configuration: string | undefined): ActorCredentials[] {
    try {
      if (!configuration?.trim()) {
        throw new Error('Missing configuration');
      }

      const actors = new Set<string>();
      const tokens = new Set<string>();
      const credentials = configuration.split(',').map((entry) => {
        const parts = entry.split('=');
        const actor = parts[0] ?? '';
        const token = parts[1] ?? '';
        if (
          parts.length !== 2 ||
          !ACTOR_PATTERN.test(actor) ||
          !validToken(token) ||
          actors.has(actor) ||
          tokens.has(token)
        ) {
          throw new Error('Invalid actor credentials');
        }

        actors.add(actor);
        tokens.add(token);
        return { actor, tokenDigest: digest(token) };
      });

      return credentials;
    } catch (error) {
      throw new Error('Invalid ADMIN_API_KEYS configuration', { cause: error });
    }
  }
}
