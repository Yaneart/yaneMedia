import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { AuthenticatedUser } from '../auth/auth-request';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AdminGuard } from '../auth/guards/admin.guard';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { NoStore } from '../platform/http/cache-policy';
import { SOCIAL_RATE_LIMITS } from '../platform/http/social-rate-limits';
import {
  StrictBodyFields,
  StrictBodyFieldsGuard,
  StrictQueryFields,
  StrictQueryFieldsGuard,
} from '../platform/http/strict-body-fields.guard';
import { AdminPageQueryDto, AdminUserIdDto } from './dto/moderation.dto';
import {
  AdminProfileIdentityDto,
  CreateProfileChangeRequestDto,
} from './dto/profile-change-request.dto';
import { MODERATION_PAGE_SIZE } from './moderation-workspace.repository';
import { ProfileChangeRequestsRepository } from './profile-change-requests.repository';

const validation = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

@Controller('moderation/profile-change-requests')
@UseGuards(SessionGuard)
export class ProfileChangeRequestsController {
  constructor(private readonly requests: ProfileChangeRequestsRepository) {}

  @Get()
  @NoStore()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.requests.listForUser(user.id);
  }

  @Post()
  @NoStore()
  @HttpCode(204)
  @Throttle({ default: SOCIAL_RATE_LIMITS.reportCreate })
  @UseGuards(CsrfGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('field', 'value', 'reason')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(validation) dto: CreateProfileChangeRequestDto,
  ) {
    return this.requests.create(user.id, dto);
  }
}

@Controller('admin')
@UseGuards(SessionGuard, AdminGuard)
export class AdminProfileChangeRequestsController {
  constructor(private readonly requests: ProfileChangeRequestsRepository) {}

  @Get('profile-change-requests')
  @NoStore()
  @UseGuards(StrictQueryFieldsGuard)
  @StrictQueryFields('offset')
  async list(@Query(validation) { offset }: AdminPageQueryDto) {
    const rows = await this.requests.listOpen(offset, MODERATION_PAGE_SIZE + 1);
    return {
      items: rows.slice(0, MODERATION_PAGE_SIZE),
      nextOffset: rows.length > MODERATION_PAGE_SIZE ? offset + MODERATION_PAGE_SIZE : null,
    };
  }

  @Post('users/:userId/profile-identity')
  @NoStore()
  @HttpCode(204)
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(CsrfGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('action', 'field', 'requestId', 'value', 'attempts', 'decision')
  decide(
    @CurrentUser() admin: AuthenticatedUser,
    @Param(validation) { userId }: AdminUserIdDto,
    @Body(validation) dto: AdminProfileIdentityDto,
  ) {
    return this.requests.decide(userId, admin.id, dto);
  }
}
