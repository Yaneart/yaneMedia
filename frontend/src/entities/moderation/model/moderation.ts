export type ReportReason =
  'spam' | 'abuse' | 'hate' | 'sexual_content' | 'violence' | 'spoiler' | 'other';

export type ReportTarget =
  | { type: 'review'; reviewId: string }
  | { type: 'comment'; commentId: string }
  | { type: 'profile'; handle: string; field?: ProfileModerationField };

export type PublicationTarget = Exclude<ReportTarget, { type: 'profile' }>;

export type ModerationAction = {
  target: PublicationTarget;
  action: 'hide' | 'restore';
  decision: string;
};

export type ReportReceipt = {
  reportId: string;
  status: 'received';
  createdAt: string;
};

export type AdminReport = {
  reportId: string;
  reporterUserId: string | null;
  target: PublicationTarget | { type: 'profile'; userId: string; field?: ProfileModerationField };
  preview?: ModerationPreview;
  snapshot?: ModerationPreview;
  reason: ReportReason;
  note: string | null;
  status: 'open' | 'resolved' | 'rejected';
  decision: string | null;
  decidedByUserId: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export interface ModerationPreview {
  id: string;
  kind: 'review' | 'comment' | 'profile';
  authorUserId: string | null;
  handle: string | null;
  title: string | null;
  body: string;
  mediaRef: string | null;
  reviewId: string | null;
  avatarUrl: string | null;
  visibility: 'published' | 'moderation_hidden' | 'deleted';
}

export type ProfileModerationField = 'avatar' | 'bio' | 'handle' | 'displayName';
export type ProfileIdentityField = Extract<ProfileModerationField, 'handle' | 'displayName'>;

export interface ProfileChangeRequest {
  id: string;
  field: ProfileIdentityField;
  value: string;
  status: 'open' | 'resolved' | 'rejected';
  decision: string | null;
  createdAt: string;
}

export type AdminProfileChangeRequest = Pick<
  ProfileChangeRequest,
  'id' | 'field' | 'value' | 'createdAt'
> & { userId: string; reason: string; displayName: string; handle: string };

export type ProfileIdentityAction = {
  field: ProfileIdentityField;
  requestId?: string;
} & (
  | { action: 'edit'; value: string }
  | { action: 'grant'; attempts: 1 | 2 | 3 }
  | { action: 'unlimited' | 'reject' }
);

export interface AdminUser {
  id: string;
  handle: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  role: 'user' | 'admin';
  postingRestrictedUntil: string | null;
  bannedAt: string | null;
  bannedUntil: string | null;
}

export interface AdminUserDetails extends AdminUser {
  sponsorship?: { until: string | null } | null;
  remainingChanges: Record<ProfileIdentityField, number | null>;
  profileChangeRequests: (ProfileChangeRequest & { reason: string })[];
}

export type SponsorshipTerm = 30 | 90 | 365 | 'permanent' | 'remove';

export interface ModerationEvent {
  id: string;
  action: string;
  entityId: string;
  decision: string;
  detail: string | null;
  createdAt: string;
  administrator?: string | null;
  subject?: string | null;
}

export interface ModerationInboxData {
  events: ModerationEvent[];
  reports: (Pick<AdminReport, 'reportId' | 'reason' | 'status' | 'createdAt'> & {
    type: ReportTarget['type'];
    title: string | null;
  })[];
}

export interface ModerationPage<T> {
  items: T[];
  nextOffset: number | null;
}
