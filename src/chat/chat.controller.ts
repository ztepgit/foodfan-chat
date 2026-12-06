import {
  Controller,
  Get,
  Post,
  Param,
  Req,
  UnauthorizedException,
} from '@nestjs/common';

import { ChatService } from './chat.service';
import type { Request } from 'express';
import { verifySupabaseToken } from '../auth/jwt.utils';

@Controller('chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  private async getUserIdFromRequest(req: Request): Promise<string> {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing or invalid token');
    }

    const token = authHeader.split(' ')[1];

    try {
      const user = await verifySupabaseToken(token);
      return user.sub;
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
  }

  // ดึงรายชื่อ Users
  @Get('users')
  async getUsers(@Req() req: Request) {
    const userId = await this.getUserIdFromRequest(req);

    return this.chatService.getUsersForSidebar(userId);
  }

  // เปิดหรือสร้างห้อง DM
  @Post('dm/:targetUserId')
  async openDmRoom(
    @Req() req: Request,
    @Param('targetUserId') targetUserId: string,
  ) {
    const userId = await this.getUserIdFromRequest(req);

    return this.chatService.getOrCreateDmRoom(userId, targetUserId);
  }

  // โหลดประวัติข้อความ
  @Get('messages/:roomId')
  async getMessages(@Req() req: Request, @Param('roomId') roomId: string) {
    const userId = await this.getUserIdFromRequest(req);

    return this.chatService.getMessages(roomId, userId);
  }
}
