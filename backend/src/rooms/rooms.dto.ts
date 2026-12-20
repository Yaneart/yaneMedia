import { Type } from 'class-transformer';
import {
  IsDefined,
  IsIn,
  IsInt,
  Max,
  IsNumber,
  IsString,
  Length,
  IsObject,
  IsUUID,
  Matches,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { SaveContinueWatchingEpisodeDto } from '../continue-watching/dto/save-continue-watching.dto';
import { MEDIA_REF_PATTERN } from '../media/media-ref';

const ROOM_BINDING =
  /^(?:torrent:[a-f0-9]{40}:[1-9]\d{0,8}:[1-9]\d{0,11}|ani:[1-9]\d{0,9}:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;

export const statuses = ['selecting', 'loading', 'ad', 'ready', 'watching', 'error'] as const;
export class ReactionDto {
  @IsIn([
    '👍',
    '❤️',
    '😂',
    '😮',
    '😢',
    '🔥',
    '🍿',
    '👏',
    '😱',
    '😡',
    '😴',
    '😎',
    '🤯',
    '😍',
    '👀',
    '🤡',
    'yane-star',
    'yane-love',
  ])
  emoji!: string;
}

export class WatchlistDto {
  @IsIn(['add', 'remove']) action!: 'add' | 'remove';
  @Matches(/^work_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  mediaRef!: string;
}

export class ChatDto {
  @IsString() @Length(1, 500) @Matches(/\S/) text!: string;
}

export class StatusDto {
  @IsInt() @Min(0) generation!: number;
  @IsIn(statuses) status!: (typeof statuses)[number];
}
export class WaitingDto {
  @IsIn(['continue', 'wait', 'skip', 'pause']) action!: 'continue' | 'wait' | 'skip' | 'pause';
  @IsInt() @Min(0) version!: number;
}

export class ControlDto {
  @IsIn(['owner', 'all'])
  control!: 'owner' | 'all';
}

export class CreateRoomDto extends ControlDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID('4')
  replaceRoomId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(ROOM_BINDING)
  binding?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Length(1, 300)
  title?: string;

  @Matches(MEDIA_REF_PATTERN)
  mediaRef!: string;

  @ValidateIf((_, value) => value !== null)
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => SaveContinueWatchingEpisodeDto)
  episode!: SaveContinueWatchingEpisodeDto | null;
}

export class InviteDto {
  @IsUUID()
  userId!: string;
}

export class RequestWatchDto extends InviteDto {
  @IsUUID('4') watchId!: string;
}

export class JoinDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID('4')
  replaceRoomId?: string;

  @IsUUID('4')
  invitationId!: string;
}

export class PlaybackDto {
  @ValidateIf((_, value) => value !== undefined)
  @Matches(ROOM_BINDING)
  binding?: string;

  @IsInt()
  @Min(0)
  version!: number;

  @IsIn(['play', 'pause', 'seek', 'episode', 'timeline'])
  action!: 'play' | 'pause' | 'seek' | 'episode' | 'timeline';

  @ValidateIf((body: PlaybackDto) => body.action === 'episode')
  @IsObject()
  @ValidateNested()
  @Type(() => SaveContinueWatchingEpisodeDto)
  episode?: SaveContinueWatchingEpisodeDto;

  @ValidateIf((body: PlaybackDto) => body.action !== 'episode')
  @Matches(/^[a-zA-Z0-9_.-]{1,64}$/)
  provider!: string;

  @ValidateIf((body: PlaybackDto) => body.action !== 'episode')
  @IsString()
  @Length(1, 300)
  edition!: string;

  @ValidateIf((body: PlaybackDto) => body.action !== 'episode')
  @IsNumber()
  @Min(0.01)
  @Max(604800)
  durationSeconds!: number;

  @ValidateIf((body: PlaybackDto) => body.action !== 'episode' && body.action !== 'timeline')
  @IsNumber()
  @Min(0)
  positionSeconds!: number;
}
