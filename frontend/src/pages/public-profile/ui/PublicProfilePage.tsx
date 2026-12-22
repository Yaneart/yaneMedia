import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';

import { createPublicProfilePath, routePaths } from '@/shared/routing/routes';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import type { PublicProfile } from '@/entities/profile';
import {
  privateProfileQueryOptions,
  publicProfileQueryOptions,
  type SocialViewer,
} from '@/features/social-data';
import { ContentReportForm } from '@/features/content-report';
import { createSocialLoginSearch, useRestoreSocialAction } from '@/features/social-access';
import {
  Button,
  ShieldIcon,
  CloseIcon,
  ErrorState,
  SocialNotFoundState,
  SocialPageSkeleton,
  YaneMark,
} from '@/shared';
import { ApiClientError } from '@/shared/api';
import { getPublicProfileDescription } from '../model/publicProfilePresentation';
import { PublicProfileActivity } from './PublicProfileActivity';
import { PublicProfileHeader } from './PublicProfileHeader';

function PublicProfileView({
  profile,
  requestedHandle,
}: {
  profile: PublicProfile;
  requestedHandle: string;
}) {
  const navigate = useNavigate();
  const { state } = useAuth();
  const accountKey = state.status === 'authenticated' ? getAuthAccountKey(state.user) : '';
  const ownerQuery = useQuery({
    ...privateProfileQueryOptions(accountKey),
    enabled: state.status === 'authenticated',
  });
  const viewer: SocialViewer = state.status === 'authenticated' ? { accountKey } : 'guest';

  useEffect(() => {
    if (requestedHandle !== profile.handle) {
      void navigate(createPublicProfilePath(profile.handle), { replace: true });
    }
  }, [navigate, profile.handle, requestedHandle]);

  const isOwner = ownerQuery.data?.handle === profile.handle;
  const [reportOpen, setReportOpen] = useState(false);
  const reportDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (reportOpen) reportDialog.current?.showModal();
  }, [reportOpen]);
  const openLogin = () =>
    void navigate({
      pathname: routePaths.login,
      search: createSocialLoginSearch(createPublicProfilePath(profile.handle), 'report'),
    });
  useRestoreSocialAction(
    'report',
    () => {
      if (state.status === 'authenticated' && ownerQuery.isSuccess && !isOwner) setReportOpen(true);
    },
    state.status === 'authenticated' && ownerQuery.isSuccess,
  );
  const description = getPublicProfileDescription(profile);
  const watermarks = [
    '-left-10 top-20 size-48 rotate-[18deg] opacity-[0.22]',
    'left-[36%] -top-10 size-56 -rotate-[18deg] opacity-[0.2]',
    'left-[18%] top-[15rem] size-24 rotate-[142deg] opacity-[0.16]',
    'left-[72%] top-[19rem] size-36 -rotate-[24deg] opacity-[0.18]',
    '-right-12 top-[26rem] size-56 rotate-[22deg] opacity-[0.24]',
    'left-[43%] top-[34rem] size-28 rotate-[34deg] opacity-[0.16]',
    'left-[12%] top-[48rem] size-40 rotate-[138deg] opacity-[0.2]',
    'left-[82%] top-[52rem] size-32 -rotate-[32deg] opacity-[0.17]',
    'left-[62%] top-[62rem] size-48 -rotate-[24deg] opacity-[0.22]',
    'left-[29%] top-[74rem] size-36 rotate-[16deg] opacity-[0.17]',
    '-right-8 top-[88rem] size-44 -rotate-[138deg] opacity-[0.2]',
  ];

  return (
    <section className="social-page relative isolate overflow-clip p-2 sm:p-3 wide:p-4">
      <title>{`${profile.displayName} (@${profile.handle}) — yaneMedia`}</title>
      <meta name="description" content={description} />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        {watermarks.map((className) => (
          <YaneMark key={className} className={`absolute ${className} text-watermark`} />
        ))}
      </div>
      <div className="relative z-10 space-y-3 wide:space-y-5">
        <PublicProfileHeader profile={profile} isOwner={isOwner} />
        {!isOwner && (state.status === 'guest' || ownerQuery.isSuccess) && (
          <div className="px-1">
            {reportOpen && (
              <dialog
                ref={reportDialog}
                aria-labelledby="profile-report-title"
                onClose={() => setReportOpen(false)}
                className="social-enter m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-auto rounded-card border border-context-border bg-popover p-4 text-text-primary shadow-overlay backdrop:bg-black/60 backdrop:backdrop-blur-xs sm:p-6"
              >
                <header className="mb-5 flex items-center gap-3">
                  <ShieldIcon
                    aria-hidden
                    className="size-11 shrink-0 rounded-control bg-watermark/15 p-2.5 text-accent-text"
                  />
                  <div className="min-w-0 flex-1">
                    <h2 id="profile-report-title" className="text-xl font-semibold">
                      Жалоба на профиль
                    </h2>
                    <p className="break-all text-sm text-text-secondary">@{profile.handle}</p>
                  </div>
                  <Button
                    iconOnly
                    aria-label="Закрыть"
                    variant="ghost"
                    onClick={() => reportDialog.current?.close()}
                  >
                    <CloseIcon className="size-5" />
                  </Button>
                </header>
                <ContentReportForm
                  target={{ type: 'profile', handle: profile.handle }}
                  onCancel={() => reportDialog.current?.close()}
                  onUnauthorized={openLogin}
                />
              </dialog>
            )}
            <Button
              variant="ghost"
              size="small"
              onClick={() => (state.status === 'authenticated' ? setReportOpen(true) : openLogin())}
            >
              <ShieldIcon aria-hidden className="size-4" />
              Пожаловаться на профиль
            </Button>
          </div>
        )}
        <PublicProfileActivity
          profile={profile}
          viewer={viewer}
          viewerReady={state.status !== 'loading'}
          ownerAccountKey={isOwner ? accountKey : undefined}
        />
      </div>
    </section>
  );
}

export function PublicProfilePage() {
  const handle = useParams().handle ?? '';
  const query = useQuery({ ...publicProfileQueryOptions(handle), enabled: handle.length > 0 });

  if (!handle) return <SocialNotFoundState kind="profile" />;
  if (query.isPending) return <SocialPageSkeleton variant="public-profile" />;
  if (query.error instanceof ApiClientError && query.error.status === 404) {
    return <SocialNotFoundState kind="profile" />;
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        variant="page"
        title="Не удалось загрузить публичный профиль"
        onRetry={() => void query.refetch({ cancelRefetch: false })}
      />
    );
  }

  const profile = query.data;
  return <PublicProfileView key={profile.handle} profile={profile} requestedHandle={handle} />;
}
