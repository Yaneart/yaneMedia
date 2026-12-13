import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Post,
  Put,
  UnauthorizedException,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { IsEmail, IsString, Length, Matches, MaxLength } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/auth-request';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { hashPassword, verifyPassword } from '../auth/password';
import { ProfileRepository } from './profile.repository';

const validation = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true });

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
  constructor(private readonly profiles: ProfileRepository) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async status(@CurrentUser() user: AuthenticatedUser) {
    return {
      configured: Boolean((await this.profiles.findById(user.id))?.kidsPinHash),
      email: user.email,
    };
  }

  @Put()
  @UseGuards(ThrottlerGuard)
  async set(@CurrentUser() user: AuthenticatedUser, @Body(validation) dto: SetKidsPinDto) {
    await this.requirePassword(user.id, dto.password);
    await this.profiles.setKidsPin(user.id, await hashPassword(dto.pin));
    return { configured: true, email: user.email };
  }

  @Delete()
  @UseGuards(ThrottlerGuard)
  async remove(@CurrentUser() user: AuthenticatedUser, @Body(validation) dto: KidsPinPasswordDto) {
    await this.requirePassword(user.id, dto.password);
    await this.profiles.setKidsPin(user.id, null);
    return { configured: false, email: user.email };
  }

  @Post('verify')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async verify(@CurrentUser() user: AuthenticatedUser, @Body(validation) dto: VerifyKidsPinDto) {
    if (user.email !== dto.email) throw new UnauthorizedException();
    const hash = (await this.profiles.findById(user.id))?.kidsPinHash;
    if (!hash) {
      throw new NotFoundException({ code: 'KIDS_PIN_NOT_CONFIGURED', message: 'PIN-код не задан' });
    }
    if (!(await verifyPassword(hash, dto.pin))) {
      throw new ForbiddenException({ code: 'KIDS_PIN_INVALID', message: 'Неверный PIN-код' });
    }
    return { verified: true };
  }

  private async requirePassword(userId: string, password: string) {
    const profile = await this.profiles.findById(userId);
    if (!profile?.passwordHash || !(await verifyPassword(profile.passwordHash, password))) {
      throw new ForbiddenException({ code: 'KIDS_PASSWORD_INVALID', message: 'Неверный пароль' });
    }
  }
}
