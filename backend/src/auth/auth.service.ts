import { UsersService } from './../users/users.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { RegisterDto } from './dto/register.dto';
import { AuthUserDto } from './dto/auth-user.dto';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from './password';
import { isUniqueViolation } from '../database/is-unique-violation';
import { AuthRepository } from './auth.repository';
import { generateToken, hashToken, isToken } from './token';
import { LoginDto } from './dto/login.dto';
import { ConfigService } from '@nestjs/config';
import { MailRejected, MailService } from '../mail/mail.service';
import type { User } from '../users/entities/user.entity';
import { AddEmailDto } from './dto/add-email.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly authRepository: AuthRepository,
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
  ) {}

  async register(dto: RegisterDto): Promise<{ user: AuthUserDto }> {
    this.mailService.ensureConfigured();
    const existingUser = await this.usersService.findByEmail(dto.email);

    if (existingUser) {
      throw this.registrationConflict(existingUser);
    }

    const passwordHash = await hashPassword(dto.password);

    let user: User;
    try {
      user = await this.usersService.create({
        displayName: dto.displayName,
        email: dto.email,
        passwordHash,
      });
    } catch (error: unknown) {
      if (isUniqueViolation(error, 'users_email_unique')) {
        throw this.registrationConflict(await this.usersService.findByEmail(dto.email));
      }
      throw error;
    }

    await this.sendVerificationEmail(user.id, dto.email);

    return {
      user: {
        displayName: user.displayName,
        email: user.email,
        createdAt: user.createdAt.toISOString(),
      },
    };
  }

  private registrationConflict(user?: User): ConflictException {
    if (user?.emailVerifiedAt === null) {
      return new ConflictException({
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Этот адрес ещё не подтверждён. Отправьте письмо ещё раз.',
      });
    }

    return new ConflictException('Этот email уже занят');
  }

  async login(dto: LoginDto): Promise<{
    user: AuthUserDto;
    token: string;
    expiresAt: Date;
  }> {
    const user = await this.usersService.findByEmail(dto.email);
    const passwordValid = await verifyPassword(
      user?.passwordHash ?? DUMMY_PASSWORD_HASH,
      dto.password,
    );

    if (!user?.passwordHash || !passwordValid) {
      throw new UnauthorizedException('Неверный email или пароль');
    }

    if (!user.emailVerifiedAt) {
      throw new ForbiddenException('Подтвердите email перед входом');
    }

    return this.createSession(user);
  }

  async createSession(user: User): Promise<{ user: AuthUserDto; token: string; expiresAt: Date }> {
    const token = generateToken();
    const ttlDays = this.configService.getOrThrow<number>('SESSION_TTL_DAYS');
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);

    await this.authRepository.create({
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt,
    });

    return {
      user: {
        displayName: user.displayName,
        email: user.email,
        ...(user.registeredWithTelegram ? { accountKey: user.id } : {}),
        createdAt: user.createdAt.toISOString(),
        ...(user.role === 'admin' ? { canManagePlaybackAds: true } : {}),
      },
      token,
      expiresAt,
    };
  }

  async logout(token: unknown): Promise<void> {
    if (!isToken(token)) {
      return;
    }

    await this.authRepository.deleteByTokenHash(hashToken(token));
  }

  private async sendVerificationEmail(
    userId: string,
    email: string,
    pendingPasswordHash?: string,
  ): Promise<void> {
    const token = generateToken();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const url = new URL('/verify-email', this.configService.getOrThrow<string>('FRONTEND_ORIGIN'));
    if (pendingPasswordHash) url.searchParams.set('add', '1');
    url.hash = new URLSearchParams({ token }).toString();
    const tokenHash = hashToken(token);

    const saved = await this.authRepository.saveVerificationToken({
      userId,
      tokenHash,
      expiresAt,
      ...(pendingPasswordHash ? { pendingEmail: email, pendingPasswordHash } : {}),
    });

    if (!saved) {
      if (pendingPasswordHash) {
        throw new HttpException('Повторите запрос через минуту.', HttpStatus.TOO_MANY_REQUESTS);
      }
      return;
    }

    try {
      await this.mailService.sendVerificationEmail(email, url.toString());
    } catch (error) {
      if (pendingPasswordHash) await this.authRepository.deleteVerificationToken(tokenHash);
      throw error;
    }
  }

  async addEmail(userId: string, dto: AddEmailDto): Promise<{ success: true }> {
    const user = await this.usersService.findById(userId);
    if (!user?.telegramSubject || user.email) {
      throw new ConflictException('Добавление почты недоступно для этого аккаунта.');
    }
    this.mailService.ensureConfigured();
    if (await this.usersService.findByEmail(dto.email)) {
      throw new ConflictException('Эта почта уже привязана к другому аккаунту.');
    }
    await this.sendVerificationEmail(userId, dto.email, await hashPassword(dto.password));
    return { success: true };
  }

  async confirmAddedEmail(userId: string, token: string): Promise<{ success: true }> {
    try {
      if (
        isToken(token) &&
        (await this.authRepository.verifyEmailByTokenHash(hashToken(token), new Date(), userId))
      ) {
        return { success: true };
      }
    } catch (error) {
      if (!isUniqueViolation(error, 'users_email_unique')) throw error;
      throw new ConflictException('Эта почта уже привязана к другому аккаунту.');
    }
    throw new BadRequestException('Ссылка недействительна или срок её действия истёк.');
  }

  async verifyEmail(token: string): Promise<{ success: true }> {
    if (!isToken(token) || !(await this.authRepository.verifyEmailByTokenHash(hashToken(token)))) {
      throw new BadRequestException('Ссылка недействительна или срок её действия истёк');
    }

    return { success: true };
  }

  async resendVerification(email: string): Promise<{ success: true }> {
    this.mailService.ensureConfigured();
    const user = await this.usersService.findByEmail(email);

    if (user?.email && !user.emailVerifiedAt) {
      await this.sendVerificationEmail(user.id, user.email);
    }

    return { success: true };
  }

  async requestPasswordReset(email: string): Promise<{ success: true }> {
    const startedAt = Date.now();
    const user = await this.usersService.findByEmail(email);

    if (user?.email) {
      try {
        this.mailService.ensureConfigured();
        const token = generateToken();
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
        const undo = await this.authRepository.savePasswordResetToken({
          userId: user.id,
          tokenHash: hashToken(token),
          expiresAt,
        });

        if (undo) {
          const url = new URL(
            '/reset-password',
            this.configService.getOrThrow<string>('FRONTEND_ORIGIN'),
          );
          url.hash = new URLSearchParams({ token }).toString();
          try {
            await this.mailService.sendPasswordResetEmail(user.email, url.toString());
          } catch (error) {
            if (error instanceof MailRejected) await undo();
            throw error;
          }
        }
      } catch {
        // The public result must not reveal whether this email belongs to an account.
        this.logger.error('Password reset delivery failed');
      }
    }

    const minimumResponseMs = this.configService.getOrThrow<number>(
      'PASSWORD_RESET_MIN_RESPONSE_MS',
    );
    const remainingDelayMs = minimumResponseMs - (Date.now() - startedAt);
    if (remainingDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, remainingDelayMs));
    }

    return { success: true };
  }

  async resetPassword(token: string, password: string): Promise<{ success: true }> {
    if (!isToken(token)) {
      throw new BadRequestException('Ссылка недействительна или срок её действия истёк');
    }

    const passwordHash = await hashPassword(password);
    const reset = await this.authRepository.resetPasswordByTokenHash(
      hashToken(token),
      passwordHash,
    );

    if (!reset) {
      throw new BadRequestException('Ссылка недействительна или срок её действия истёк');
    }

    return { success: true };
  }
}
