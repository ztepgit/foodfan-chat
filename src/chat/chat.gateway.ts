import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';

import type { Server, Socket } from 'socket.io';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';

interface AuthenticatedUser {
  sub: string;
  [key: string]: unknown;
}

function isTokenAuth(auth: unknown): auth is { token: string } {
  if (typeof auth !== 'object' || auth === null || !('token' in auth)) {
    return false;
  }

  return typeof (auth as Record<string, unknown>).token === 'string';
}

@WebSocketGateway({
  cors: {
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    credentials: true,
  },
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;

  private connectedUsers = new Map<string, AuthenticatedUser>();

  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  async handleConnection(client: Socket): Promise<void> {
    try {
      // 1. อ่าน Token จาก Socket.IO Handshake
      const auth: unknown = client.handshake.auth;

      if (!isTokenAuth(auth)) {
        throw new Error('Invalid or missing token');
      }

      const token = auth.token;

      // 2. ตรวจสอบ Supabase URL
      const supabaseUrl =
        process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;

      if (!supabaseUrl) {
        throw new Error('SUPABASE_URL is not configured');
      }

      const issuer = `${supabaseUrl.replace(/\/$/, '')}/auth/v1`;

      // 3. อ่าน Algorithm จาก JWT Header
      const { alg } = decodeProtectedHeader(token);

      let payload: JWTPayload;

      // 4. Legacy HS256
      if (alg === 'HS256') {
        const secret = process.env.SUPABASE_JWT_SECRET;

        if (!secret) {
          throw new Error('SUPABASE_JWT_SECRET is not configured');
        }

        ({ payload } = await jwtVerify(
          token,
          new TextEncoder().encode(secret),
          {
            algorithms: ['HS256'],
            issuer,
            audience: 'authenticated',
          },
        ));
      }

      // 5. Asymmetric Signing Keys
      else if (alg === 'ES256' || alg === 'RS256') {
        if (!this.jwks) {
          this.jwks = createRemoteJWKSet(
            new URL(`${supabaseUrl}/auth/v1/.well-known/jwks.json`),
          );
        }

        ({ payload } = await jwtVerify(token, this.jwks, {
          algorithms: [alg],
          issuer,
          audience: 'authenticated',
        }));
      } else {
        throw new Error(`Unsupported JWT algorithm: ${alg}`);
      }

      // 6. ตรวจสอบ User ID
      const sub = payload.sub;

      if (typeof sub !== 'string') {
        throw new Error('Invalid JWT payload: missing sub');
      }

      const user: AuthenticatedUser = {
        ...payload,
        sub,
      };

      this.connectedUsers.set(client.id, user);

      console.log(`🟢 Client connected: ${client.id} (User ID: ${user.sub})`);
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      console.log(`🔴 Connection rejected: ${client.id} - ${errorMessage}`);

      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket): void {
    const user = this.connectedUsers.get(client.id);

    if (user) {
      console.log(
        `🔴 Client disconnected: ${client.id} (User ID: ${user.sub})`,
      );

      this.connectedUsers.delete(client.id);
    }
  }

  @SubscribeMessage('ping')
  handlePing(@ConnectedSocket() client: Socket, @MessageBody() data: unknown) {
    const user = this.connectedUsers.get(client.id);

    if (!user) {
      return;
    }

    return {
      event: 'pong',
      data: `Hello User ${user.sub}, received: ${String(data)}`,
    };
  }
}
