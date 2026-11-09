import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  // ตั้งค่า Global CORS สำหรับ REST API (ถ้ามี) ส่วน WS ตั้งใน Gateway แล้ว
  app.enableCors({
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    credentials: true,
  });

  const port = process.env.PORT || 8080;
  await app.listen(port);
  console.log(`🚀 Chat Backend is running on: http://localhost:${port}`);
}
bootstrap();
