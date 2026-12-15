import { Type } from 'class-transformer';
import {
  IsDefined,
  IsIn,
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

export class ControlDto {
  @IsIn(['owner', 'all'])
  control!: 'owner' | 'all';
}

export class CreateRoomDto extends ControlDto {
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

export class JoinDto {
  @IsUUID('4')
  invitationId!: string;
}

export class PlaybackDto {
  @IsIn(['play', 'pause', 'seek'])
  action!: 'play' | 'pause' | 'seek';

  @IsNumber()
  @Min(0)
  positionSeconds!: number;
}
