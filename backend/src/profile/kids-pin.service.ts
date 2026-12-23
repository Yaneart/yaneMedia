import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth-request';
import { hashPassword, verifyPassword } from '../auth/password';
import { ProfileRepository } from './profile.repository';

type PinOwner = Pick<AuthenticatedUser, 'id' | 'email'>;

@Injectable()
export class KidsPinService {
  constructor(private readonly profiles: ProfileRepository) {}

  async status(user: PinOwner) {
    return {
      configured: Boolean((await this.profiles.findById(user.id))?.kidsPinHash),
      email: user.email,
    };
  }

  async set(user: PinOwner, pin: string, password: string) {
    await this.requirePassword(user.id, password);
    await this.profiles.setKidsPin(user.id, await hashPassword(pin));
    return { configured: true, email: user.email };
  }

  async remove(user: PinOwner, password: string) {
    await this.requirePassword(user.id, password);
    await this.profiles.setKidsPin(user.id, null);
    return { configured: false, email: user.email };
  }

  async verify(user: PinOwner, pin: string, email: string) {
    if (user.email !== email) throw new UnauthorizedException();
    const hash = (await this.profiles.findById(user.id))?.kidsPinHash;
    if (!hash) {
      throw new NotFoundException({ code: 'KIDS_PIN_NOT_CONFIGURED', message: 'PIN-код не задан' });
    }
    if (!(await verifyPassword(hash, pin))) {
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
