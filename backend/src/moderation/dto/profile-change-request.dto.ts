import { Transform } from 'class-transformer';
import { IsIn, IsString, IsUUID, Length, Matches, MaxLength, ValidateIf } from 'class-validator';
import { PROFILE_IDENTITY_FIELDS, type ProfileIdentityField } from '../../users/profile-identity';
import { ModerationDecisionDto, normalizePlainText } from './moderation.dto';

export class CreateProfileChangeRequestDto {
  @IsIn(PROFILE_IDENTITY_FIELDS)
  field!: ProfileIdentityField;

  @IsString()
  @MaxLength(50)
  value!: string;

  @Transform(({ value }: { value: unknown }) => normalizePlainText(value))
  @IsString()
  @Length(1, 1000)
  @Matches(/^[^<>]*$/u)
  reason!: string;
}

export class AdminProfileIdentityDto extends ModerationDecisionDto {
  @IsIn(PROFILE_IDENTITY_FIELDS)
  field!: ProfileIdentityField;

  @IsIn(['edit', 'grant', 'unlimited', 'reject'])
  action!: 'edit' | 'grant' | 'unlimited' | 'reject';

  @ValidateIf((dto: AdminProfileIdentityDto) => dto.action === 'edit' || dto.value !== undefined)
  @IsString()
  @MaxLength(50)
  value?: string;

  @ValidateIf(
    (dto: AdminProfileIdentityDto) => dto.action === 'grant' || dto.attempts !== undefined,
  )
  @IsIn([1, 2, 3])
  attempts?: 1 | 2 | 3;

  @ValidateIf(
    (dto: AdminProfileIdentityDto) => dto.action === 'reject' || dto.requestId !== undefined,
  )
  @IsUUID()
  requestId?: string;
}
