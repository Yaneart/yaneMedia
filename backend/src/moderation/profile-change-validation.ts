import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdateProfileDto } from '../profile/dto/update-profile.dto';
import type { ProfileIdentityField } from '../users/profile-identity';
import type { AdminProfileIdentityDto } from './dto/profile-change-request.dto';

export function validateProfileDecision(input: AdminProfileIdentityDto): void {
  const { action, requestId, attempts } = input;
  if (
    (action === 'edit') !== (input.value !== undefined) ||
    (action === 'grant') !== (attempts !== undefined) ||
    (action === 'reject' && !requestId)
  ) {
    throw new BadRequestException('Параметры не подходят для выбранного действия.');
  }
}

export function validateIdentityValue(
  field: ProfileIdentityField,
  value: string | undefined,
): string {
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
