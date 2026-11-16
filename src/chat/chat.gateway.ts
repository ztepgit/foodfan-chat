// src/chat/chat.gateway.ts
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
// 🌟 นำเข้า db และ schema สำหรับบันทึกข้อความและเช็คห้อง
import { db } from '../db';
import { chatRoomMembers, messages } from '../db/schema';
import { eq, and } from 'drizzle-orm';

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
      const auth: unknown = client.handshake.auth;

      if (!isTokenAuth(auth)) throw new Error('Invalid or missing token');
      const token = auth.token;

      const supabaseUrl =
        process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
      if (!supabaseUrl) throw new Error('SUPABASE_URL is not configured');
      const issuer = `${supabaseUrl.replace(/\/$/, '')}/auth/v1`;

      const { alg } = decodeProtectedHeader(token);
      let payload: JWTPayload;

      if (alg === 'HS256') {
        const secret = process.env.SUPABASE_JWT_SECRET;
        if (!secret) throw new Error('SUPABASE_JWT_SECRET is not configured');
        ({ payload } = await jwtVerify(
          token,
          new TextEncoder().encode(secret),
          {
            algorithms: ['HS256'],
            issuer,
            audience: 'authenticated',
          },
        ));
      } else if (alg === 'ES256' || alg === 'RS256') {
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

      const sub = payload.sub;
      if (typeof sub !== 'string')
        throw new Error('Invalid JWT payload: missing sub');

      const user: AuthenticatedUser = { ...payload, sub };
      this.connectedUsers.set(client.id, user);

      console.log(`🟢 Client connected: ${client.id} (User ID: ${user.sub})`);
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      console.error('WebSocket authentication failed:', errorMessage);
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket): void {
    const user = this.connectedUsers.get(client.id);
    if (user) {
      this.connectedUsers.delete(client.id);
    }
  }

  @SubscribeMessage('ping')
  handlePing(@ConnectedSocket() client: Socket, @MessageBody() data: unknown) {
    const user = this.connectedUsers.get(client.id);
    if (!user) return;
    return {
      event: 'pong',
      data: `Hello User ${user.sub}, received: ${String(data)}`,
    };
  }

  // 🌟 เพิ่ม Event: เข้าร่วมห้อง
  @SubscribeMessage('join_room')
  async handleJoinRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() roomId: string,
  ) {
    const user = this.connectedUsers.get(client.id);
    if (!user) return { error: 'Unauthorized' };

    try {
      // ตรวจสอบว่าเป็นสมาชิกของห้องจริง
      const memberInfo = await db
        .select()
        .from(chatRoomMembers)
        .where(
          and(
            eq(chatRoomMembers.roomId, roomId),
            eq(chatRoomMembers.userId, user.sub),
          ),
        )
        .limit(1);

      if (memberInfo.length === 0) return { error: 'Forbidden' };

      client.join(roomId);
      return { success: true, roomId };
    } catch (error: unknown) {
      console.error('Failed to join room:', error);
      return { error: 'Internal server error' };
    }
  }

  // 🌟 เพิ่ม Event: ส่งข้อความ
  @SubscribeMessage('send_message')
  async handleSendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { roomId: string; content: string },
  ) {
    const user = this.connectedUsers.get(client.id);
    if (!user) return { error: 'Unauthorized' };
    if (!payload.roomId || !payload.content?.trim())
      return { error: 'Bad Request' };

    try {
      // 1. ตรวจสอบสิทธิ์ (Security)
      const memberInfo = await db
        .select()
        .from(chatRoomMembers)
        .where(
          and(
            eq(chatRoomMembers.roomId, payload.roomId),
            eq(chatRoomMembers.userId, user.sub),
          ),
        )
        .limit(1);

      if (memberInfo.length === 0) return { error: 'Forbidden' };

      // 2. บันทึกลง Drizzle (Database) ก่อน Broadcast
      const [newMessage] = await db
        .insert(messages)
        .values({
          roomId: payload.roomId,
          senderId: user.sub, // ใช้ ID จาก JWT ห้ามเชื่อใจ Client
          content: payload.content,
        })
        .returning();

      // 3. Broadcast เฉพาะสมาชิกในห้อง
      this.server.to(payload.roomId).emit('new_message', newMessage);

      return { success: true };
    } catch (error) {
      console.error('Failed to send message:', error);
      return { error: 'Failed to send' };
    }
  }
}
