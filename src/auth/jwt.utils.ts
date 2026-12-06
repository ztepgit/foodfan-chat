import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';
import { UnauthorizedException } from '@nestjs/common';

export interface AuthenticatedUser {
  sub: string;
  [key: string]: unknown;
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

export async function verifySupabaseToken(
  token: string,
): Promise<AuthenticatedUser> {
  const supabaseUrl =
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;

  if (!supabaseUrl) {
    throw new Error('Backend config error: missing SUPABASE_URL');
  }

  const normalizedUrl = supabaseUrl.replace(/\/$/, '');
  const issuer = `${normalizedUrl}/auth/v1`;

  try {
    const { alg } = decodeProtectedHeader(token);
    let payload: JWTPayload;

    if (alg === 'HS256') {
      const secret = process.env.SUPABASE_JWT_SECRET;
      if (!secret) {
        throw new Error('Backend config error: missing SUPABASE_JWT_SECRET');
      }

      ({ payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
        algorithms: ['HS256'],
        issuer,
        audience: 'authenticated',
      }));
    } else if (alg === 'ES256' || alg === 'RS256') {
      if (!jwks) {
        jwks = createRemoteJWKSet(
          new URL(`${normalizedUrl}/auth/v1/.well-known/jwks.json`),
        );
      }

      ({ payload } = await jwtVerify(token, jwks, {
        algorithms: [alg],
        issuer,
        audience: 'authenticated',
      }));
    } else {
      throw new Error(`Unsupported JWT algorithm: ${String(alg)}`);
    }

    if (typeof payload.sub !== 'string') {
      throw new Error('Invalid JWT payload structure');
    }

    return {
      ...payload,
      sub: payload.sub,
    };
  } catch {
    throw new UnauthorizedException('Invalid or expired token');
  }
}
