import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';
import {
  DISPLAY_NAME_EMOJI_ERROR,
  DISPLAY_NAME_WITHOUT_EMOJI_PATTERN,
} from '../../users/display-name';
import { EmailDto } from './email.dto';

export class RegisterDto extends EmailDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 50)
  @Matches(DISPLAY_NAME_WITHOUT_EMOJI_PATTERN, { message: DISPLAY_NAME_EMOJI_ERROR })
  displayName!: string;

  @IsString()
  @Length(8, 128)
  password!: string;
}
