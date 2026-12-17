import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { IsArray, IsBoolean, IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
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

class VisibilityBody {
  @IsBoolean()
  visible!: boolean;
}

class ReadBody {
  @IsArray()
  @IsUUID('4', { each: true })
  ids!: string[];
}

class ActionQuery {
  @IsOptional()
  @IsUUID()
  notificationId?: string;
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

  @Get('inbox')
  inbox(@CurrentUser() user: AuthenticatedUser) {
    return this.friends.inbox(user.id);
  }

  @Post('visibility')
  @HttpCode(204)
  visibility(@CurrentUser() user: AuthenticatedUser, @Body() body: VisibilityBody) {
    return this.friends.visibility(user.id, body.visible);
  }

  @Post('watching')
  @HttpCode(204)
  watching(@CurrentUser() user: AuthenticatedUser, @Body() body: VisibilityBody) {
    return this.friends.shareWatching(user.id, body.visible);
  }

  @Post('read')
  @HttpCode(204)
  read(@CurrentUser() user: AuthenticatedUser, @Body() body: ReadBody) {
    return this.friends.read(user.id, body.ids);
  }

  @Post(':userId/:action')
  @HttpCode(204)
  change(
    @CurrentUser() user: AuthenticatedUser,
    @Param() params: FriendActionParams,
    @Query() query: ActionQuery,
  ) {
    return this.friends.change(
      user.id,
      params.userId.toLowerCase(),
      params.action,
      query.notificationId,
    );
  }
}
