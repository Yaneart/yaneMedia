import { Transform } from 'class-transformer';
import { IsIn, IsString, IsUUID, Matches, NotContains, ValidateIf } from 'class-validator';
import { PROFILE_IDENTITY_FIELDS, type ProfileIdentityField } from '../../users/profile-identity';
import { MODERATION_TEXT, ModerationDecisionDto, normalizePlainText } from './moderation.dto';

export class CreateProfileChangeRequestDto {
  @IsIn(PROFILE_IDENTITY_FIELDS)
  field!: ProfileIdentityField;

  @IsString()
  @NotContains('\0')
  @Matches(/^.{0,50}$/su)
  value!: string;

  @Transform(({ value }: { value: unknown }) => normalizePlainText(value))
  @IsString()
  @NotContains('\0')
  @Matches(MODERATION_TEXT)
  reason!: string;
}

export class AdminProfileIdentityDto extends ModerationDecisionDto {
  @IsIn(PROFILE_IDENTITY_FIELDS)
  field!: ProfileIdentityField;

  @IsIn(['edit', 'grant', 'unlimited', 'reject'])
  action!: 'edit' | 'grant' | 'unlimited' | 'reject';

  @ValidateIf((dto: AdminProfileIdentityDto) => dto.action === 'edit' || dto.value !== undefined)
  @IsString()
  @NotContains('\0')
  @Matches(/^.{0,50}$/su)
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
