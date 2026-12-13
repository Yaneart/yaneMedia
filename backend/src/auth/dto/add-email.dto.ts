import { IsString, Length } from 'class-validator';
import { EmailDto } from './email.dto';

export class AddEmailDto extends EmailDto {
  @IsString()
  @Length(8, 128)
  password!: string;
}
