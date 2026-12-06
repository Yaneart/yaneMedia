import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { and, desc, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { UpdateProfileDto } from '../profile/dto/update-profile.dto';
import { rethrowProfileWriteError } from '../profile/profile-write-error';
import { users } from '../users/entities/user.entity';
import { remainingIdentityChanges, type ProfileIdentityField } from '../users/profile-identity';
import type {
  AdminProfileIdentityDto,
  CreateProfileChangeRequestDto,
} from './dto/profile-change-request.dto';
import { moderationEvents } from './entities/moderation.entity';
import { profileChangeRequests } from './entities/profile-change-request.entity';
import type { ModerationTransaction } from './moderation-targets';

const fieldLabels = { displayName: 'Имя', handle: 'Адрес профиля' };
const actions = {
  edit: 'profile_identity_edit',
  grant: 'profile_identity_grant',
  unlimited: 'profile_identity_unlimited',
  reject: 'profile_change_request_reject',
} as const;

@Injectable()
export class ProfileChangeRequestsRepository {
  constructor(private readonly database: DatabaseService) {}

  listForUser(userId: string) {
    return this.database.db
      .selectDistinctOn([profileChangeRequests.field], {
        id: profileChangeRequests.id,
        field: profileChangeRequests.field,
        value: profileChangeRequests.value,
        status: profileChangeRequests.status,
        decision: profileChangeRequests.decision,
        createdAt: profileChangeRequests.createdAt,
      })
      .from(profileChangeRequests)
      .where(eq(profileChangeRequests.userId, userId))
      .orderBy(
        profileChangeRequests.field,
        desc(profileChangeRequests.createdAt),
        desc(profileChangeRequests.id),
      );
  }

  listOpen(offset: number, limit: number) {
    return this.database.db
      .select({
        id: profileChangeRequests.id,
        userId: profileChangeRequests.userId,
        field: profileChangeRequests.field,
        value: profileChangeRequests.value,
        reason: profileChangeRequests.reason,
        createdAt: profileChangeRequests.createdAt,
        handle: users.handle,
        displayName: users.displayName,
      })
      .from(profileChangeRequests)
      .innerJoin(users, eq(profileChangeRequests.userId, users.id))
      .where(eq(profileChangeRequests.status, 'open'))
      .orderBy(profileChangeRequests.createdAt, profileChangeRequests.id)
      .offset(offset)
      .limit(limit);
  }

  create(userId: string, input: CreateProfileChangeRequestDto) {
    const { field, reason } = input;
    const value = validateIdentityValue(field, input.value);
    return this.database.db.transaction(async (tx) => {
      const user = await lockUser(tx, userId);
      if (remainingIdentityChanges(user)[field] !== 0) {
        throw new ConflictException('Это поле ещё можно изменить самостоятельно.');
      }
      if (value === user[field]) throw new BadRequestException('Укажите новое значение.');
      const [created] = await tx
        .insert(profileChangeRequests)
        .values({ userId, field, value, reason })
        .onConflictDoNothing()
        .returning({ id: profileChangeRequests.id });
      if (!created) throw new ConflictException('Заявка по этому полю уже на рассмотрении.');
    });
  }

  async decide(userId: string, administratorUserId: string, input: AdminProfileIdentityDto) {
    const { action, field, requestId, decision, attempts } = input;
    if (
      (action === 'edit') !== (input.value !== undefined) ||
      (action === 'grant') !== (attempts !== undefined) ||
      (action === 'reject' && !requestId)
    ) {
      throw new BadRequestException('Параметры не подходят для выбранного действия.');
    }
    try {
      await this.database.db.transaction(async (tx) => {
        const user = await lockUser(tx, userId);
        if (user.role === 'admin')
          throw new ConflictException(
            'Администратор может редактировать свой профиль самостоятельно.',
          );
        const now = new Date();
        if (requestId) {
          const [request] = await tx
            .update(profileChangeRequests)
            .set({
              status: action === 'reject' ? 'rejected' : 'resolved',
              decision,
              decidedAt: now,
            })
            .where(
              and(
                eq(profileChangeRequests.id, requestId),
                eq(profileChangeRequests.userId, userId),
                eq(profileChangeRequests.field, field),
                eq(profileChangeRequests.status, 'open'),
              ),
            )
            .returning({ id: profileChangeRequests.id });
          if (!request)
            throw new ConflictException('Заявка уже рассмотрена или не относится к этому полю.');
        }

        let detail = fieldLabels[field];
        if (action === 'edit') {
          const value = validateIdentityValue(field, input.value);
          if (value === user[field]) throw new BadRequestException('Укажите новое значение.');
          await tx
            .update(users)
            .set({ [field]: value, updatedAt: now })
            .where(eq(users.id, userId));
          detail += ` → ${field === 'handle' ? '@' : ''}${value}`;
        } else if (action === 'grant' && attempts) {
          if (user.profileChangesUnlimited) {
            throw new ConflictException('У аккаунта уже есть безлимитный доступ.');
          }
          const limit = field === 'displayName' ? 'displayNameChangeLimit' : 'handleChangeLimit';
          await tx
            .update(users)
            .set({ [limit]: user[limit] + attempts })
            .where(eq(users.id, userId));
          detail += ` · +${attempts}`;
        } else if (action === 'unlimited') {
          await tx.update(users).set({ profileChangesUnlimited: true }).where(eq(users.id, userId));
          await tx
            .update(profileChangeRequests)
            .set({ status: 'resolved', decision, decidedAt: now })
            .where(
              and(
                eq(profileChangeRequests.userId, userId),
                eq(profileChangeRequests.status, 'open'),
              ),
            );
          detail = 'Имя и адрес профиля';
        }

        await tx.insert(moderationEvents).values({
          administratorUserId,
          subjectUserId: userId,
          entityId: requestId ?? userId,
          decision,
          action: actions[action],
          detail,
        });
      });
    } catch (error: unknown) {
      rethrowProfileWriteError(error);
    }
  }
}

async function lockUser(tx: ModerationTransaction, userId: string) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new NotFoundException('Пользователь не найден');
  return user;
}

function validateIdentityValue(field: ProfileIdentityField, value: string | undefined): string {
  const normalized = plainToInstance(UpdateProfileDto, { [field]: value });
  if (normalized[field] === undefined || validateSync(normalized).length) {
    throw new BadRequestException(
      field === 'handle'
        ? 'Введите незарезервированный адрес из 3–30 латинских букв, цифр или знаков подчёркивания.'
        : 'Введите имя от 2 до 50 символов без угловых скобок, эмодзи.',
    );
  }
  return normalized[field];
}
