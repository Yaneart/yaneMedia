import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth-request';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { ControlDto, CreateRoomDto, InviteDto, JoinDto, PlaybackDto } from './rooms.dto';
import { RoomsService } from './rooms.service';

@Controller('rooms')
@UseGuards(SessionGuard, CsrfGuard)
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateRoomDto) {
    return this.rooms.create(user.id, body);
  }

  @Get(':id')
  state(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rooms.state(id, user.id);
  }

  @Post(':id/invite')
  @HttpCode(200)
  invite(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() body: InviteDto) {
    return this.rooms.invite(id, user.id, body.userId.toLowerCase());
  }

  @Post(':id/join')
  @HttpCode(200)
  join(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() body: JoinDto) {
    return this.rooms.join(id, user.id, body.invitationId);
  }

  @Post(':id/reconnect')
  @HttpCode(200)
  reconnect(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rooms.reconnect(id, user.id);
  }

  @Post(':id/control')
  @HttpCode(200)
  control(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: ControlDto,
  ) {
    return this.rooms.control(id, user.id, body.control);
  }

  @Post(':id/playback')
  @HttpCode(200)
  playback(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: PlaybackDto,
  ) {
    return this.rooms.playback(id, user.id, body);
  }

  @Post(':id/leave')
  @HttpCode(204)
  leave(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    this.rooms.leave(id, user.id);
  }

  @Post(':id/end')
  @HttpCode(204)
  end(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    this.rooms.end(id, user.id);
  }
}
