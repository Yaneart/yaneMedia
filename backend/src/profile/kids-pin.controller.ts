import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { IsEmail, IsString, Length, Matches, MaxLength } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/auth-request';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { StrictBodyFields, StrictBodyFieldsGuard } from '../platform/http/strict-body-fields.guard';
import { KidsPinService } from './kids-pin.service';

class KidsPinPasswordDto {
  @IsString()
  @Length(8, 128)
  password!: string;
}

class SetKidsPinDto extends KidsPinPasswordDto {
  @IsString()
  @Matches(/^[0-9]{4}$/)
  pin!: string;
}

class VerifyKidsPinDto {
  @IsString()
  @Matches(/^[0-9]{4}$/)
  pin!: string;

  @IsEmail()
  @MaxLength(254)
  email!: string;
}

@Controller('profile/kids-pin')
@UseGuards(SessionGuard, CsrfGuard)
export class KidsPinController {
  constructor(private readonly kidsPin: KidsPinService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  status(@CurrentUser() user: AuthenticatedUser) {
    return this.kidsPin.status(user);
  }

  @Put()
  @UseGuards(ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('pin', 'password')
  set(@CurrentUser() user: AuthenticatedUser, @Body() dto: SetKidsPinDto) {
    return this.kidsPin.set(user, dto.pin, dto.password);
  }

  @Delete()
  @UseGuards(ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('password')
  remove(@CurrentUser() user: AuthenticatedUser, @Body() dto: KidsPinPasswordDto) {
    return this.kidsPin.remove(user, dto.password);
  }

  @Post('verify')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('pin', 'email')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  verify(@CurrentUser() user: AuthenticatedUser, @Body() dto: VerifyKidsPinDto) {
    return this.kidsPin.verify(user, dto.pin, dto.email);
  }
}
