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
import { CommentIdDto } from '../comments/dto/review-comment.dto';
import { NoStore } from '../platform/http/cache-policy';
import {
  StrictBodyFields,
  StrictBodyFieldsGuard,
  StrictQueryFields,
  StrictQueryFieldsGuard,
} from '../platform/http/strict-body-fields.guard';
import { ReviewIdDto } from '../reviews/dto/review.dto';
import {
  AdminReportListQueryDto,
  AdminPageQueryDto,
  AdminUserIdDto,
  AccountBanDto,
  PostingRestrictionDto,
  SponsorshipDto,
  ProfileFieldModerationDto,
  type AdminReportCursorPageDto,
  CreateReportDto,
  ModerationDecisionDto,
  ReportIdDto,
  type ReportReceiptDto,
} from './dto/moderation.dto';
import { ModerationService } from './moderation.service';
import {
  MODERATION_PAGE_SIZE,
  ModerationWorkspaceRepository,
} from './moderation-workspace.repository';
import { StrictReportTargetGuard } from './strict-report-target.guard';
import { SOCIAL_RATE_LIMITS } from '../platform/http/social-rate-limits';

const strictValidation = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

@Controller('reports')
export class ReportsController {
  constructor(private readonly moderationService: ModerationService) {}

  @Post()
  @NoStore()
  @Throttle({ default: SOCIAL_RATE_LIMITS.reportCreate })
  @UseGuards(
    SessionGuard,
    CsrfGuard,
    ThrottlerGuard,
    StrictBodyFieldsGuard,
    StrictReportTargetGuard,
  )
  @StrictBodyFields('target', 'reason', 'note')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(strictValidation) dto: CreateReportDto,
  ): Promise<ReportReceiptDto> {
    return this.moderationService.createReport(user.id, dto);
  }
}

@Controller('admin')
export class AdminModerationController {
  constructor(private readonly moderationService: ModerationService) {}

  @Get('reports')
  @NoStore()
  @UseGuards(SessionGuard, AdminGuard, StrictQueryFieldsGuard)
  @StrictQueryFields('status', 'cursor', 'limit')
  listReports(
    @Query(strictValidation) query: AdminReportListQueryDto,
  ): Promise<AdminReportCursorPageDto> {
    return this.moderationService.listReports(query);
  }

  @Post('reviews/:reviewId/hide')
  @HttpCode(204)
  @NoStore()
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(SessionGuard, CsrfGuard, AdminGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision')
  hideReview(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { reviewId }: ReviewIdDto,
    @Body(strictValidation) dto: ModerationDecisionDto,
  ): Promise<void> {
    return this.moderationService.setReviewVisibility(user.id, reviewId, false, dto);
  }

  @Post('reviews/:reviewId/restore')
  @HttpCode(204)
  @NoStore()
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(SessionGuard, CsrfGuard, AdminGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision')
  restoreReview(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { reviewId }: ReviewIdDto,
    @Body(strictValidation) dto: ModerationDecisionDto,
  ): Promise<void> {
    return this.moderationService.setReviewVisibility(user.id, reviewId, true, dto);
  }

  @Post('comments/:commentId/hide')
  @HttpCode(204)
  @NoStore()
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(SessionGuard, CsrfGuard, AdminGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision')
  hideComment(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { commentId }: CommentIdDto,
    @Body(strictValidation) dto: ModerationDecisionDto,
  ): Promise<void> {
    return this.moderationService.setCommentVisibility(user.id, commentId, false, dto);
  }

  @Post('comments/:commentId/restore')
  @HttpCode(204)
  @NoStore()
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(SessionGuard, CsrfGuard, AdminGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision')
  restoreComment(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { commentId }: CommentIdDto,
    @Body(strictValidation) dto: ModerationDecisionDto,
  ): Promise<void> {
    return this.moderationService.setCommentVisibility(user.id, commentId, true, dto);
  }

  @Post('reports/:reportId/resolve')
  @HttpCode(204)
  @NoStore()
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(SessionGuard, CsrfGuard, AdminGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision')
  resolveReport(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { reportId }: ReportIdDto,
    @Body(strictValidation) dto: ModerationDecisionDto,
  ): Promise<void> {
    return this.moderationService.decideReport(user.id, reportId, 'resolved', dto);
  }

  @Post('reports/:reportId/hide-and-resolve')
  @HttpCode(204)
  @NoStore()
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(SessionGuard, CsrfGuard, AdminGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision')
  hideAndResolve(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { reportId }: ReportIdDto,
    @Body(strictValidation) dto: ModerationDecisionDto,
  ) {
    return this.moderationService.hideAndResolve(user.id, reportId, dto);
  }

  @Post('reports/:reportId/reject')
  @HttpCode(204)
  @NoStore()
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(SessionGuard, CsrfGuard, AdminGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision')
  rejectReport(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { reportId }: ReportIdDto,
    @Body(strictValidation) dto: ModerationDecisionDto,
  ): Promise<void> {
    return this.moderationService.decideReport(user.id, reportId, 'rejected', dto);
  }
}

@Controller('admin')
@UseGuards(SessionGuard, AdminGuard)
export class AdminWorkspaceController {
  constructor(private readonly workspace: ModerationWorkspaceRepository) {}

  @NoStore()
  @Get('hidden-publications')
  @UseGuards(StrictQueryFieldsGuard)
  @StrictQueryFields('offset')
  async listHidden(@Query(strictValidation) { offset }: AdminPageQueryDto) {
    return page(await this.workspace.listHidden(offset), offset);
  }

  @NoStore()
  @Get('moderation-events')
  @UseGuards(StrictQueryFieldsGuard)
  @StrictQueryFields('offset')
  async listEvents(@Query(strictValidation) { offset }: AdminPageQueryDto) {
    return page(await this.workspace.listEvents(offset), offset);
  }

  @NoStore()
  @Get('users')
  @UseGuards(StrictQueryFieldsGuard)
  @StrictQueryFields('q')
  searchUsers(@Query('q') query: unknown) {
    return this.workspace.searchUsers(typeof query === 'string' ? query : '');
  }

  @NoStore()
  @Get('users/:userId')
  getUser(@Param(strictValidation) { userId }: AdminUserIdDto) {
    return this.workspace.getUser(userId);
  }

  @NoStore()
  @Get('users/:userId/moderation-events')
  @UseGuards(StrictQueryFieldsGuard)
  @StrictQueryFields('offset')
  async listUserEvents(
    @Param(strictValidation) { userId }: AdminUserIdDto,
    @Query(strictValidation) { offset }: AdminPageQueryDto,
  ) {
    return page(await this.workspace.listEvents(offset, userId), offset);
  }

  @NoStore()
  @Post('users/:userId/posting-restriction')
  @HttpCode(204)
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(CsrfGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision', 'days')
  setPostingRestriction(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { userId }: AdminUserIdDto,
    @Body(strictValidation) dto: PostingRestrictionDto,
  ) {
    return this.workspace.setPostingRestriction(userId, user.id, dto);
  }

  @NoStore()
  @Post('users/:userId/account-ban')
  @HttpCode(204)
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(CsrfGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision', 'banned', 'days')
  setAccountBan(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { userId }: AdminUserIdDto,
    @Body(strictValidation) dto: AccountBanDto,
  ) {
    return this.workspace.setAccountBan(userId, user.id, dto);
  }

  @NoStore()
  @Post('users/:userId/sponsorship')
  @HttpCode(204)
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(CsrfGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision', 'term')
  setSponsorship(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { userId }: AdminUserIdDto,
    @Body(strictValidation) dto: SponsorshipDto,
  ) {
    return this.workspace.setSponsorship(userId, user.id, dto);
  }

  @NoStore()
  @Post('users/:userId/profile-field')
  @HttpCode(204)
  @Throttle({ default: SOCIAL_RATE_LIMITS.moderationWrite })
  @UseGuards(CsrfGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('decision', 'field')
  removeProfileField(
    @CurrentUser() user: AuthenticatedUser,
    @Param(strictValidation) { userId }: AdminUserIdDto,
    @Body(strictValidation) dto: ProfileFieldModerationDto,
  ) {
    return this.workspace.removeProfileField(userId, user.id, dto);
  }
}

@Controller('moderation')
@UseGuards(SessionGuard)
export class ModerationInboxController {
  constructor(private readonly workspace: ModerationWorkspaceRepository) {}

  @NoStore()
  @Get('inbox')
  inbox(@CurrentUser() user: AuthenticatedUser) {
    return this.workspace.getInbox(user.id);
  }
}

function page<T>(rows: T[], offset: number) {
  return {
    items: rows.slice(0, MODERATION_PAGE_SIZE),
    nextOffset: rows.length > MODERATION_PAGE_SIZE ? offset + MODERATION_PAGE_SIZE : null,
  };
}
