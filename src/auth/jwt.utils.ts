import * as jwt from 'jsonwebtoken';
import { UnauthorizedException } from '@nestjs/common';

export interface AuthenticatedUser {
  sub: string;
  [key: string]: unknown;
}

export function verifySupabaseToken(token: string): AuthenticatedUser {
  const secret = process.env.SUPABASE_JWT_SECRET;

  if (!secret) {
    throw new Error('Backend config error: missing SUPABASE_JWT_SECRET');
  }

  try {
    const decoded = jwt.verify(token, secret);

    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      typeof decoded.sub !== 'string'
    ) {
      throw new Error('Invalid JWT payload structure');
    }

    return {
      ...decoded,
      sub: decoded.sub,
    };
  } catch {
    throw new UnauthorizedException('Invalid or expired token');
  }
}
