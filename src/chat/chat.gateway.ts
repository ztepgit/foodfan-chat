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
import * as jwt from 'jsonwebtoken';

interface AuthenticatedUser {
  sub: string;
  [key: string]: unknown;
}

function isTokenAuth(auth: unknown): auth is { token: string } {
  if (typeof auth !== 'object' || auth === null) {
    return false;
  }

  if (!('token' in auth)) {
    return false;
  }

  return typeof (auth as Record<string, unknown>).token === 'string';
}

@WebSocketGateway({
  cors: {
    origin: process.env.FRONTEND_URL || 'http://localhost:8080',
    credentials: true,
  },
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;

  private connectedUsers = new Map<string, AuthenticatedUser>();

  handleConnection(client: Socket): void {
    try {
      // 1. อ่าน token และใช้ Type Guard ตรวจสอบ
      const auth: unknown = client.handshake.auth;

      if (!isTokenAuth(auth)) {
        throw new Error('Invalid or missing token');
      }

      // 🌟 TS จะรู้ทันทีว่า auth มี property 'token' ที่เป็น string
      const token = auth.token;

      // 2. ตรวจสอบ JWT Secret
      const secret = process.env.SUPABASE_JWT_SECRET;

      if (!secret) {
        throw new Error('SUPABASE_JWT_SECRET is not configured');
      }

      // 3. Verify JWT
      const decoded = jwt.verify(token, secret);

      if (
        typeof decoded !== 'object' ||
        decoded === null ||
        typeof decoded.sub !== 'string'
      ) {
        throw new Error('Invalid JWT payload');
      }

      const user: AuthenticatedUser = {
        ...decoded,
        sub: decoded.sub,
      };

      this.connectedUsers.set(client.id, user);

      console.log(`🟢 Client connected: ${client.id} (User ID: ${user.sub})`);
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      console.log(`🔴 Connection rejected: ${client.id} - ${errorMessage}`);

      client.disconnect();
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

    return {
      event: 'pong',
      data: `Hello User ${user?.sub}, received: ${String(data)}`,
    };
  }
}
