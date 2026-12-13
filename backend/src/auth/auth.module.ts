import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { UsersModule } from '../users/users.module';
import { DatabaseModule } from '../database/database.module';
import { AuthRepository } from './auth.repository';
import { AppConfigModule } from '../config/config.module';
import { SessionGuard } from './guards/session.guard';
import { CsrfGuard } from './guards/csrf.guard';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { MailModule } from '../mail/mail.module';
import { AdminGuard } from './guards/admin.guard';
import { TelegramLoginController } from './telegram-login.controller';
import { TelegramLoginService } from './telegram-login.service';

@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 10 }],
      errorMessage: 'Слишком много запросов. Попробуйте позже.',
    }),
    UsersModule,
    DatabaseModule,
    AppConfigModule,
    MailModule,
  ],
  controllers: [AuthController, TelegramLoginController],
  providers: [
    AuthService,
    AuthRepository,
    SessionGuard,
    CsrfGuard,
    AdminGuard,
    ThrottlerGuard,
    TelegramLoginService,
  ],
  exports: [AuthRepository, SessionGuard, CsrfGuard, AdminGuard],
})
export class AuthModule {}
