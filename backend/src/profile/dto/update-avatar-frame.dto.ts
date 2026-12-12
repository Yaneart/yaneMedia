import { IsDefined, ValidateIf, IsIn } from 'class-validator';
import { SPONSOR_FRAMES, type SponsorFrame } from '../../users/sponsorship';

export class UpdateAvatarFrameDto {
  @ValidateIf((_object: unknown, value: unknown) => value !== null)
  @IsDefined()
  @IsIn(SPONSOR_FRAMES)
  frame!: SponsorFrame | null;
}
