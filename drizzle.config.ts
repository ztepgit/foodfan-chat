// foodfan-chat/drizzle.config.ts
import { defineConfig } from 'drizzle-kit';
import 'dotenv/config'; // 🌟 แก้ไข: ใช้แบบนี้แทน โค้ดจะสั้นลงและแก้ Error ESLint ได้เลย

export default defineConfig({
  schema: './src/db/migration-schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
  // 🌟 จุดสำคัญ: เปลี่ยนชื่อตารางเก็บประวัติ Migration เพื่อไม่ให้ชนกับฝั่ง Web
  migrations: {
    table: 'drizzle_migrations_chat',
    schema: 'public',
  },
  verbose: true,
  strict: true,
});
