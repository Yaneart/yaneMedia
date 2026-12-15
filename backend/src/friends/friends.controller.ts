import { Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import type { AuthenticatedUser } from '../auth/auth-request';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { friendActions, FriendsService } from './friends.service';

class DirectoryQuery {
  @IsOptional()
  @Matches(/^[a-z0-9_]{3,30}(,[a-z0-9_]{3,30}){0,19}$/)
  handles?: string;
}

class FriendActionParams {
  @IsUUID()
  userId!: string;

  @IsIn(friendActions)
  action!: (typeof friendActions)[number];
}

@Controller('friends')
@UseGuards(SessionGuard, CsrfGuard)
export class FriendsController {
  constructor(private readonly friends: FriendsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.friends.list(user.id);
  }

  @Get('directory')
  directory(@CurrentUser() user: AuthenticatedUser, @Query() query: DirectoryQuery) {
    return this.friends.directory(user.id, query.handles?.split(','));
  }

  @Post(':userId/:action')
  @HttpCode(204)
  change(@CurrentUser() user: AuthenticatedUser, @Param() params: FriendActionParams) {
    return this.friends.change(user.id, params.userId.toLowerCase(), params.action);
  }
}
