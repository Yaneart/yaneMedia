// Предметные схемы будут экспортироваться отсюда по мере их появления.
export { sponsorFrame, userRole, users } from '../users/entities/user.entity';
export { profileAssets } from '../profile/profile-asset.entity';
export { playbackAdSettings } from '../playback-ads/playback-ad-settings.entity';
export {
  playbackAdClips,
  playbackAdImpressions,
  playbackAdOutcome,
  playbackAdPlacement,
} from '../playback-ads/playback-ad-statistics.entity';
export { sessions } from '../auth/entities/session.entity';
export { emailVerificationTokens } from '../auth/entities/email-verification-token.entity';
export { passwordResetTokens } from '../auth/entities/password-reset-token.entity';
export { favorites } from '../favorites/entities/favorite.entity';
export {
  releaseNotificationChecks,
  releaseNotifications,
} from '../release-notifications/release-notification.entity';
export {
  pushDeliveries,
  pushSubscriptions,
} from '../release-notifications/push-notification.entity';
export { historyItems } from '../history/entities/history-item.entity';
export { continueWatchingItems } from '../continue-watching/entities/continue-watching-item.entity';
export { ratings } from '../ratings/entities/rating.entity';
export { reviewPublicationState, reviews } from '../reviews/entities/review.entity';
export {
  reviewListSnapshotItems,
  reviewListSnapshots,
} from '../reviews/entities/review-list-snapshot.entity';
export {
  commentPublicationState,
  reviewComments,
} from '../comments/entities/review-comment.entity';
export { mediaComments, commentReplies } from '../media-comments/entities/media-comment.entity';
export {
  contentReports,
  moderationAction,
  moderationEvents,
  moderationTargetType,
  reportReason,
  reportStatus,
} from '../moderation/entities/moderation.entity';
export { profileChangeRequests } from '../moderation/entities/profile-change-request.entity';
export {
  catalogRevisionStatus,
  catalogRevisions,
  mediaAssetKind,
  mediaAssets,
  mediaCatalogItemStatus,
  mediaCatalogIdentities,
  mediaCatalogItems,
  mediaCollectionItems,
  mediaCollectionScope,
  mediaCollections,
  mediaType,
} from '../media/catalog/editorial-catalog.schema';
export { mediaWorkAliases, mediaWorks } from '../media/registry/media-registry.schema';
export {
  telegramBotAccounts,
  telegramBotMutes,
  telegramBotDeliveries,
} from '../telegram-bot/telegram-bot.schema';
export {
  torrentSessionState,
  torrentSessions,
  torrentEngineBindings,
  torrentSessionFiles,
  torrentSessionProbes,
  torrentIdempotency,
} from '../torrent/torrent-session.entity';
export {
  friendships,
  sharedWatching,
  hiddenPresence,
  userBlocks,
} from '../friends/friendship.entity';
