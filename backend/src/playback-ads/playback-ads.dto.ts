import { IsArray, IsBoolean, IsInt, IsString, Max, MaxLength, Min } from 'class-validator';

export class PlaybackAdSettingsDto {
  @IsBoolean()
  enabled!: boolean;

  @IsArray()
  @IsString({ each: true })
  @MaxLength(4096, { each: true })
  videoUrls!: string[];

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

export type ActivePlaybackAdsDto = Omit<PlaybackAdSettingsDto, 'enabled'>;
