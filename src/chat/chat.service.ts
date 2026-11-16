//src/chat/chat.service.ts
import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { db } from '../db';
import { chatRooms, chatRoomMembers, users, messages } from '../db/schema';
import { eq, and, ne, inArray, sql, desc } from 'drizzle-orm';

@Injectable()
export class ChatService {
  // 1. ดึงรายชื่อ Users ทั้งหมด (ยกเว้นตัวเอง) เพื่อแสดงเมนูซ้าย
  async getUsersForSidebar(currentUserId: string) {
    const allUsers = await db
      .select({ id: users.id, name: users.name }) // ดึงเฉพาะ id และ name (หาก schema คุณไม่มี name ให้ดึงแค่ id หรือปรับตามจริง)
      .from(users)
      .where(ne(users.id, currentUserId)); // กรองตัวเองออก

    return allUsers;
  }

  // 2. ดึงห้อง DM หรือสร้างใหม่ถ้ายังไม่มี
  async getOrCreateDmRoom(userId1: string, userId2: string) {
    if (userId1 === userId2) {
      throw new Error('Cannot create DM with yourself');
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
        return privateRooms[0]; // เจอห้องเดิม คืนค่ากลับไปเลย
      }
    }

    // ถ้าไม่เจอห้องเลย ให้สร้างใหม่ (ใช้ Transaction ป้องกันการสร้างซ้ำพร้อมกัน)
    return await db.transaction(async (tx) => {
      // สร้างห้อง
      const [newRoom] = await tx
        .insert(chatRooms)
        .values({
          name: `DM`,
          type: 'private',
        })
        .returning();

      // เพิ่มสมาชิกทั้ง 2 คน
      await tx.insert(chatRoomMembers).values([
        { roomId: newRoom.id, userId: userId1 },
        { roomId: newRoom.id, userId: userId2 },
      ]);

      return newRoom;
    });
  }

  // 3. ดึงประวัติข้อความในห้อง DM
  // โหลดประวัติข้อความ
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

    // 3.2 ดึงข้อความล่าสุด 50 รายการ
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

    // 3.3 เรียงจากเก่าไปใหม่
    return history.reverse();
  }
}
