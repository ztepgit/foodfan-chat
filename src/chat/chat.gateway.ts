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
import { chatRooms, chatRoomMembers, messages, users } from '../db/schema';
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

      // เข้า Personal Room ด้วย User ID จาก JWT ที่ Verify แล้วเท่านั้น (รองรับหลาย Tab / อุปกรณ์)
      await client.join(`user:${user.sub}`);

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
    if (typeof roomId !== 'string' || !roomId.trim()) {
      return { error: 'Bad Request' };
    }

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

      await client.join(roomId);
      return { success: true, roomId };
    } catch (error: unknown) {
      console.error('Failed to join room:', error);
      return { error: 'Internal server error' };
    }
  }

  @SubscribeMessage('leave_room')
  async handleLeaveRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() roomId: string,
  ) {
    if (typeof roomId === 'string' && roomId.trim()) {
      await client.leave(roomId);
    }
    return { success: true };
  }

  // 🌟 เพิ่ม Event: ส่งข้อความ
  @SubscribeMessage('send_message')
  async handleSendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { roomId: string; content: string },
  ) {
    const user = this.connectedUsers.get(client.id);
    if (!user) return { error: 'Unauthorized' };
    if (!payload?.roomId || !payload?.content?.trim())
      return { error: 'Bad Request' };

    try {
      // 1. ตรวจสอบประเภทห้องและสมาชิกทั้งหมดจาก Database (Security)
      const [room] = await db
        .select({
          id: chatRooms.id,
          type: chatRooms.type,
        })
        .from(chatRooms)
        .where(eq(chatRooms.id, payload.roomId))
        .limit(1);

      if (!room) return { error: 'Not Found' };

      const members = await db
        .select({
          userId: chatRoomMembers.userId,
          senderName: users.name,
        })
        .from(chatRoomMembers)
        .innerJoin(users, eq(chatRoomMembers.userId, users.id))
        .where(eq(chatRoomMembers.roomId, payload.roomId));

      const senderMember = members.find((m) => m.userId === user.sub);
      if (!senderMember) return { error: 'Forbidden' };

      // 2. บันทึกลง Drizzle (Database) ก่อน Broadcast
      const [newMessage] = await db
        .insert(messages)
        .values({
          roomId: payload.roomId,
          senderId: user.sub, // ใช้ ID จาก JWT ห้ามเชื่อใจ Client
          content: payload.content,
        })
        .returning();

      // 3. Broadcast เฉพาะสมาชิกที่ Join ห้อง DM อยู่ตามเดิม
      this.server.to(payload.roomId).emit('new_message', newMessage);

      // 4. หากเป็นห้อง Private (DM) ส่ง Incoming Notification เข้า Personal Room ของผู้รับ
      if (room.type === 'private') {
        const receivers = members.filter((m) => m.userId !== user.sub);

        for (const receiver of receivers) {
          await db
            .update(chatRoomMembers)
            .set({ hiddenAt: null })
            .where(
              and(
                eq(chatRoomMembers.roomId, payload.roomId),
                eq(chatRoomMembers.userId, receiver.userId),
              ),
            );

          this.server.to(`user:${receiver.userId}`).emit('incoming_message', {
            id: newMessage.id,
            roomId: newMessage.roomId,
            senderId: user.sub,
            senderName: senderMember.senderName,
            receiverId: receiver.userId,
            content: newMessage.content,
            createdAt: newMessage.createdAt,
          });
        }
      }

      return { success: true };
    } catch (error) {
      console.error('Failed to send message:', error);
      return { error: 'Failed to send' };
    }
  }

  emitRoomRead(
    recipientUserId: string,
    payload: { roomId: string; readerId: string; lastReadAt: string },
  ) {
    if (!this.server) return;
    this.server.to(`user:${recipientUserId}`).emit('room_read', payload);
  }
}
