import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { playbackAdOutcomes, playbackAdPlacements } from './playback-ad-statistics.entity';

export class PlaybackAdSettingsDto {
  @IsBoolean()
  enabled!: boolean;

  @IsArray()
  @IsString({ each: true })
  @MaxLength(4096, { each: true })
  videoUrls!: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  clickUrls?: (string | null)[];

  @IsBoolean()
  prerollEnabled!: boolean;

  @IsBoolean()
  midrollEnabled!: boolean;

  @IsInt()
  @Min(0)
  @Max(3600)
  skipAfterSeconds!: number;

  @IsInt()
  @Min(1)
  @Max(1440)
  midrollIntervalMinutes!: number;
}

export type ActivePlaybackAdsDto = Omit<PlaybackAdSettingsDto, 'enabled'> & {
  clipIds: string[];
};

const playbackAdEvents = ['start', ...playbackAdOutcomes] as const;

export class PlaybackAdStatisticsParamsDto {
  @Matches(/^[0-9a-f]{64}$/)
  clipId!: string;

  @IsIn(playbackAdPlacements)
  placement!: (typeof playbackAdPlacements)[number];
}

export class PlaybackAdEventDto extends PlaybackAdStatisticsParamsDto {
  @IsUUID('4')
  impressionId!: string;

  @IsIn(playbackAdEvents)
  event!: (typeof playbackAdEvents)[number];
}
