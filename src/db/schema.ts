//foodfan-chat/src/db/schema.ts
import {
  pgTable,
  text,
  timestamp,
  uuid,
  index,
  unique,
  check,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

// ============================================================================
// 1. Reference Table (อ้างอิงตารางเดิมใน foodfan-web ห้ามแก้ไขโครงสร้าง)
// ============================================================================
export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  avatarUrl: text('avatar_url'),
});

// ============================================================================
// 2. Chat Tables (Runtime Schema)
// ============================================================================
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
    // 🌟 ข้อ 1: เพิ่ม CHECK Constraint เพื่อบังคับใช้ค่า enum ในฐานข้อมูลจริง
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
    // 🌟 มี Foreign Key ไปยัง users เพื่อให้ Drizzle รู้จักตอน Join
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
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
    // 🌟 เป็น nullable เพื่อรองรับ SET NULL
    senderId: uuid('sender_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    content: text('content').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [index('messages_room_created_idx').on(t.roomId, t.createdAt)],
);

// ============================================================================
// 3. Relations
// ============================================================================
export const usersRelations = relations(users, ({ many }) => ({
  memberships: many(chatRoomMembers),
  messages: many(messages),
}));

export const chatRoomsRelations = relations(chatRooms, ({ many }) => ({
  members: many(chatRoomMembers),
  messages: many(messages),
}));

export const chatRoomMembersRelations = relations(
  chatRoomMembers,
  ({ one }) => ({
    room: one(chatRooms, {
      fields: [chatRoomMembers.roomId],
      references: [chatRooms.id],
    }),
    user: one(users, {
      fields: [chatRoomMembers.userId],
      references: [users.id],
    }),
  }),
);

export const messagesRelations = relations(messages, ({ one }) => ({
  room: one(chatRooms, {
    fields: [messages.roomId],
    references: [chatRooms.id],
  }),
  sender: one(users, {
    fields: [messages.senderId],
    references: [users.id],
  }),
}));
