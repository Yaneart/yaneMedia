import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Res,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-request';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import {
  WatchlistDto,
  RequestWatchDto,
  StatusDto,
  ChatDto,
  ReactionDto,
  WaitingDto,
  ControlDto,
  CreateRoomDto,
  InviteDto,
  JoinDto,
  PlaybackDto,
} from './rooms.dto';
import { FriendsService } from '../friends/friends.service';
import { RoomsService } from './rooms.service';

function checkLimit(response: Response, seconds?: number) {
  if (!seconds) return;
  response.setHeader('Retry-After', seconds);
  throw new HttpException('Rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
}

@Controller('rooms')
@UseGuards(SessionGuard, CsrfGuard)
export class RoomsController {
  constructor(
    private readonly rooms: RoomsService,
    private readonly friends: FriendsService,
  ) {}

  @Get('watchlist/:peer')
  watchlist(@CurrentUser() user: AuthenticatedUser, @Param('peer', ParseUUIDPipe) peer: string) {
    return this.friends.watchlist(user.id, peer.toLowerCase());
  }

  @Post('watchlist/:peer')
  @HttpCode(200)
  updateWatchlist(
    @CurrentUser() user: AuthenticatedUser,
    @Param('peer', ParseUUIDPipe) peer: string,
    @Body() body: WatchlistDto,
  ) {
    return this.friends.watchlist(user.id, peer.toLowerCase(), body);
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateRoomDto) {
    return this.rooms.create(user.id, body);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.rooms.list(user.id);
  }

  @Post('requests')
  @HttpCode(204)
  requestWatch(@CurrentUser() user: AuthenticatedUser, @Body() body: RequestWatchDto) {
    return this.rooms.requestWatch(user.id, body.userId.toLowerCase(), body.watchId);
  }

  @Post('requests/:id/approve')
  @HttpCode(204)
  approve(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rooms.approve(user.id, id);
  }

  @Post('requests/:id/reject')
  @HttpCode(204)
  reject(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    this.rooms.reject(user.id, id);
  }

  @Post(':id/decline')
  @HttpCode(204)
  decline(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() body: JoinDto) {
    this.rooms.decline(id, user.id, body.invitationId);
  }

  @Post(':id/link')
  @HttpCode(200)
  link(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rooms.link(id, user.id);
  }

  @Post(':id/revoke')
  @HttpCode(204)
  revoke(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    this.rooms.revokeLink(id, user.id);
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
    return this.rooms.join(id, user.id, body.invitationId, body.replaceRoomId);
  }

  @Post(':id/reconnect')
  @HttpCode(200)
  reconnect(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rooms.reconnect(id, user.id);
  }

  @Get(':id/chat')
  chat(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.rooms.chat(id, user.id);
  }

  @Post(':id/reactions')
  @HttpCode(204)
  react(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
    @Body() body: ReactionDto,
  ) {
    checkLimit(response, this.rooms.react(id, user.id, body.emoji));
  }

  @Post(':id/chat')
  @HttpCode(204)
  send(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
    @Body() body: ChatDto,
  ) {
    checkLimit(response, this.rooms.send(id, user.id, body.text));
  }

  @Post(':id/status')
  @HttpCode(204)
  status(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() body: StatusDto) {
    this.rooms.status(id, user.id, body);
  }
  @Post(':id/waiting')
  @HttpCode(204)
  waiting(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: WaitingDto,
  ) {
    this.rooms.waiting(id, user.id, body);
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
