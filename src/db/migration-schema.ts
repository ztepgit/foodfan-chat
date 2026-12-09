// src/db/migration-schema.ts
import {
  pgTable,
  text,
  timestamp,
  uuid,
  index,
  unique,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// 🌟 สร้าง Schema เฉพาะกิจสำหรับ Migration โดยห้าม .references() ไปยัง users เด็ดขาด

export const chatRooms = pgTable(
  'chat_rooms',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    type: text('type', { enum: ['global', 'private'] })
      .default('global')
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    check('chat_rooms_type_check', sql`${t.type} IN ('global', 'private')`),
  ],
);

export const chatRoomMembers = pgTable(
  'chat_room_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    roomId: uuid('room_id')
      .references(() => chatRooms.id, { onDelete: 'cascade' })
      .notNull(),
    // 🌟 ประกาศชนิดข้อมูลเฉยๆ ห้ามใส่ .references()
    userId: uuid('user_id').notNull(),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
    lastReadAt: timestamp('last_read_at'),
    hiddenAt: timestamp('hidden_at'),
  },
  (t) => [
    unique('chat_room_members_room_user_unique').on(t.roomId, t.userId),
    index('chat_room_members_room_id_idx').on(t.roomId),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    roomId: uuid('room_id')
      .references(() => chatRooms.id, { onDelete: 'cascade' })
      .notNull(),
    // 🌟 ประกาศชนิดข้อมูลเฉยๆ ห้ามใส่ .references()
    senderId: uuid('sender_id'),
    content: text('content').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [index('messages_room_created_idx').on(t.roomId, t.createdAt)],
);
