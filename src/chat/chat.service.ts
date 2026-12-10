// src/chat/chat.service.ts
import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { db } from '../db';
import { chatRooms, chatRoomMembers, users, messages } from '../db/schema';
import {
  eq,
  and,
  ne,
  inArray,
  sql,
  desc,
  isNotNull,
  isNull,
  gt,
  or,
} from 'drizzle-orm';
import { ChatGateway } from './chat.gateway';

export interface ConversationItem {
  roomId: string;
  partnerId: string;
  partnerName: string;
  partnerAvatar: string | null;
  lastMessage: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
}

@Injectable()
export class ChatService {
  constructor(private readonly chatGateway: ChatGateway) {}

  // 1. ดึงรายชื่อ Users ทั้งหมด (ยกเว้นตัวเอง) เพื่อแสดงเมนูซ้าย
  async getUsersForSidebar(currentUserId: string) {
    const allUsers = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(ne(users.id, currentUserId)); // กรองตัวเองออก

    return allUsers;
  }

  // 2. ดึงห้อง DM หรือสร้างใหม่ถ้ายังไม่มี
  async getOrCreateDmRoom(userId1: string, userId2: string) {
    if (userId1 === userId2) {
      throw new Error('Cannot create DM with yourself');
    }

    // ตรวจสอบว่าผู้ใช้ทั้งสองบัญชียังมีอยู่ในระบบ
    const existingUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, [userId1, userId2]));

    if (existingUsers.length !== 2) {
      throw new NotFoundException('User not found or account has been deleted');
    }

    // หาสมาชิก 2 คนนี้ที่มีห้องร่วมกัน
    const commonRooms = await db
      .select({ roomId: chatRoomMembers.roomId })
      .from(chatRoomMembers)
      .where(inArray(chatRoomMembers.userId, [userId1, userId2]))
      .groupBy(chatRoomMembers.roomId)
      .having(sql`count(*) = 2`);

    if (commonRooms.length > 0) {
      const roomIds = commonRooms.map((r) => r.roomId);

      // กรองให้แน่ใจว่าเป็นห้องประเภท private (DM)
      const privateRooms = await db
        .select()
        .from(chatRooms)
        .where(
          and(inArray(chatRooms.id, roomIds), eq(chatRooms.type, 'private')),
        );

      if (privateRooms.length > 0) {
        const existingRoom = privateRooms[0];

        await db
          .update(chatRoomMembers)
          .set({ hiddenAt: null })
          .where(
            and(
              eq(chatRoomMembers.roomId, existingRoom.id),
              eq(chatRoomMembers.userId, userId1),
            ),
          );

        return existingRoom;
      }
    }

    // ถ้าไม่เจอห้องเลย ให้สร้างใหม่
    return await db.transaction(async (tx) => {
      const [newRoom] = await tx
        .insert(chatRooms)
        .values({
          name: `DM`,
          type: 'private',
        })
        .returning();

      await tx.insert(chatRoomMembers).values([
        { roomId: newRoom.id, userId: userId1 },
        { roomId: newRoom.id, userId: userId2 },
      ]);

      return newRoom;
    });
  }

  // 3. ดึงประวัติข้อความในห้อง DM และอัปเดตเวลาอ่านล่าสุด
  async getMessages(roomId: string, userId: string) {
    // 3.1 ตรวจสอบห้องและสมาชิก
    const [roomInfo] = await db
      .select({
        roomType: chatRooms.type,
        isMember: chatRoomMembers.id,
      })
      .from(chatRooms)
      .leftJoin(
        chatRoomMembers,
        and(
          eq(chatRoomMembers.roomId, chatRooms.id),
          eq(chatRoomMembers.userId, userId),
        ),
      )
      .where(eq(chatRooms.id, roomId))
      .limit(1);

    if (!roomInfo) {
      throw new NotFoundException('Room not found');
    }

    if (roomInfo.roomType !== 'private') {
      throw new BadRequestException(
        'This endpoint is only for private DM rooms',
      );
    }

    if (!roomInfo.isMember) {
      throw new ForbiddenException('You are not a member of this room');
    }

    // 3.2 อัปเดตเวลาอ่านล่าสุดของผู้ใช้ในห้องนี้
    const [updatedMember] = await db
      .update(chatRoomMembers)
      .set({ lastReadAt: sql`now()` })

      .where(
        and(
          eq(chatRoomMembers.roomId, roomId),
          eq(chatRoomMembers.userId, userId),
        ),
      )
      .returning({ lastReadAt: chatRoomMembers.lastReadAt });

    // ดึงข้อมูลสมาชิกอีกฝ่ายเพื่อส่ง lastReadAt กลับไปแสดงสถานะอ่านแล้ว และแจ้งเตือนแบบ Real-time
    const [partnerMember] = await db
      .select({
        userId: chatRoomMembers.userId,
        lastReadAt: chatRoomMembers.lastReadAt,
      })
      .from(chatRoomMembers)
      .where(
        and(
          eq(chatRoomMembers.roomId, roomId),
          ne(chatRoomMembers.userId, userId),
        ),
      )
      .limit(1);

    if (partnerMember?.userId && updatedMember?.lastReadAt) {
      this.chatGateway.emitRoomRead(partnerMember.userId, {
        roomId,
        readerId: userId,
        lastReadAt: updatedMember.lastReadAt.toISOString(),
      });
    }

    // 3.3 ดึงข้อความล่าสุด 50 รายการ
    const history = await db
      .select({
        id: messages.id,
        content: messages.content,
        senderId: messages.senderId,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(eq(messages.roomId, roomId))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(50);

    // 3.4 เรียงจากเก่าไปใหม่ พร้อมเวลาอ่านล่าสุดของคู่สนทนา
    return {
      messages: history.reverse(),
      partnerLastReadAt: partnerMember?.lastReadAt
        ? partnerMember.lastReadAt.toISOString()
        : null,
    };
  }

  // 4. อัปเดตเวลาอ่านล่าสุดของสมาชิกในห้อง DM
  async markRoomAsRead(roomId: string, userId: string) {
    const [roomInfo] = await db
      .select({
        roomType: chatRooms.type,
        memberId: chatRoomMembers.id,
      })
      .from(chatRooms)
      .leftJoin(
        chatRoomMembers,
        and(
          eq(chatRoomMembers.roomId, chatRooms.id),
          eq(chatRoomMembers.userId, userId),
        ),
      )
      .where(eq(chatRooms.id, roomId))
      .limit(1);

    if (!roomInfo) {
      throw new NotFoundException('Room not found');
    }

    if (roomInfo.roomType !== 'private') {
      throw new BadRequestException(
        'This endpoint is only for private DM rooms',
      );
    }

    if (!roomInfo.memberId) {
      throw new ForbiddenException('You are not a member of this room');
    }

    const [updatedMember] = await db
      .update(chatRoomMembers)
      .set({ lastReadAt: sql`now()` })
      .where(
        and(
          eq(chatRoomMembers.roomId, roomId),
          eq(chatRoomMembers.userId, userId),
        ),
      )
      .returning({ lastReadAt: chatRoomMembers.lastReadAt });

    const readAtIso = updatedMember?.lastReadAt
      ? updatedMember.lastReadAt.toISOString()
      : new Date().toISOString();

    const [partnerMember] = await db
      .select({ userId: chatRoomMembers.userId })
      .from(chatRoomMembers)
      .where(
        and(
          eq(chatRoomMembers.roomId, roomId),
          ne(chatRoomMembers.userId, userId),
        ),
      )
      .limit(1);

    if (partnerMember?.userId) {
      this.chatGateway.emitRoomRead(partnerMember.userId, {
        roomId,
        readerId: userId,
        lastReadAt: readAtIso,
      });
    }

    return {
      success: true,
      roomId,
      lastReadAt: readAtIso,
    };
  }

  // 5. ดึงรายการบทสนทนา DM ทั้งหมดของผู้ใช้ปัจจุบันสำหรับ Inbox
  async getConversations(
    userId: string,
    limit = 50,
    offset = 0,
  ): Promise<ConversationItem[]> {
    const myRooms = await db
      .select({
        roomId: chatRooms.id,
        roomCreatedAt: chatRooms.createdAt,
      })
      .from(chatRoomMembers)
      .innerJoin(chatRooms, eq(chatRoomMembers.roomId, chatRooms.id))
      .where(
        and(
          eq(chatRoomMembers.userId, userId),
          eq(chatRooms.type, 'private'),
          isNull(chatRoomMembers.hiddenAt),
        ),
      );

    if (myRooms.length === 0) {
      return [];
    }

    const roomIds = myRooms.map((r) => r.roomId);
    const roomCreatedMap = new Map(
      myRooms.map((r) => [r.roomId, r.roomCreatedAt]),
    );

    const partners = await db
      .select({
        roomId: chatRoomMembers.roomId,
        partnerId: users.id,
        partnerName: users.name,
        partnerAvatar: users.avatarUrl,
      })
      .from(chatRoomMembers)
      .innerJoin(users, eq(chatRoomMembers.userId, users.id))
      .where(
        and(
          inArray(chatRoomMembers.roomId, roomIds),
          ne(chatRoomMembers.userId, userId),
        ),
      );

    const partnerMap = new Map(partners.map((p) => [p.roomId, p]));

    const latestMessages = await db
      .selectDistinctOn([messages.roomId], {
        roomId: messages.roomId,
        content: messages.content,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(inArray(messages.roomId, roomIds))
      .orderBy(messages.roomId, desc(messages.createdAt), desc(messages.id));

    const latestMessageMap = new Map(latestMessages.map((m) => [m.roomId, m]));

    const unreadRows = await db
      .select({
        roomId: messages.roomId,
        unreadCount: sql<number>`count(*)::int`,
      })
      .from(messages)
      .innerJoin(
        chatRoomMembers,
        and(
          eq(chatRoomMembers.roomId, messages.roomId),
          eq(chatRoomMembers.userId, userId),
        ),
      )
      .where(
        and(
          inArray(messages.roomId, roomIds),
          isNotNull(messages.senderId),
          ne(messages.senderId, userId),
          or(
            isNull(chatRoomMembers.lastReadAt),
            gt(messages.createdAt, chatRoomMembers.lastReadAt),
          ),
        ),
      )
      .groupBy(messages.roomId);

    const unreadMap = new Map(
      unreadRows.map((row) => [row.roomId, Number(row.unreadCount ?? 0)]),
    );

    const conversations: ConversationItem[] = [];

    for (const room of myRooms) {
      const partner = partnerMap.get(room.roomId);
      if (!partner) continue;

      const latest = latestMessageMap.get(room.roomId);
      conversations.push({
        roomId: room.roomId,
        partnerId: partner.partnerId,
        partnerName: partner.partnerName,
        partnerAvatar: partner.partnerAvatar ?? null,
        lastMessage: latest?.content ?? null,
        lastMessageAt: latest?.createdAt
          ? latest.createdAt.toISOString()
          : null,
        unreadCount: unreadMap.get(room.roomId) ?? 0,
      });
    }

    conversations.sort((a, b) => {
      const timeA = a.lastMessageAt
        ? new Date(a.lastMessageAt).getTime()
        : (roomCreatedMap.get(a.roomId)?.getTime() ?? 0);
      const timeB = b.lastMessageAt
        ? new Date(b.lastMessageAt).getTime()
        : (roomCreatedMap.get(b.roomId)?.getTime() ?? 0);
      return timeB - timeA;
    });

    const safeLimit = Math.min(Math.max(limit || 50, 1), 100);
    const safeOffset = Math.max(offset || 0, 0);

    return conversations.slice(safeOffset, safeOffset + safeLimit);
  }

  async hideConversation(roomId: string, userId: string) {
    const [roomInfo] = await db
      .select({
        roomType: chatRooms.type,
        memberId: chatRoomMembers.id,
      })
      .from(chatRooms)
      .leftJoin(
        chatRoomMembers,
        and(
          eq(chatRoomMembers.roomId, chatRooms.id),
          eq(chatRoomMembers.userId, userId),
        ),
      )
      .where(eq(chatRooms.id, roomId))
      .limit(1);

    if (!roomInfo) {
      throw new NotFoundException('Room not found');
    }

    if (roomInfo.roomType !== 'private') {
      throw new BadRequestException(
        'This endpoint is only for private DM rooms',
      );
    }

    if (!roomInfo.memberId) {
      throw new ForbiddenException('You are not a member of this room');
    }

    const hiddenAt = new Date();
    await db
      .update(chatRoomMembers)
      .set({ hiddenAt })
      .where(
        and(
          eq(chatRoomMembers.roomId, roomId),
          eq(chatRoomMembers.userId, userId),
        ),
      );

    return {
      success: true,
      roomId,
      hiddenAt: hiddenAt.toISOString(),
    };
  }
}
