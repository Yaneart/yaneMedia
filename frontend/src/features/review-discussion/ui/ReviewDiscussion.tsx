import { hasVerifiedAccount } from '@/entities/profile';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import { getAuthAccountKey, useAuth } from '@/entities/auth';
import type { ReviewDetail } from '@/entities/review';
import {
  createReviewComment,
  deleteReviewComment,
  updateReviewComment,
  type ReviewComment,
  type ReviewCommentPage,
} from '@/entities/review-comment';
import {
  commentBodyLimit,
  normalizeCommentBody,
  validateCommentBody,
} from '@/features/commenting/model/commentBody';
import { formatCommentDate } from '@/features/commenting/model/commentDate';
import { CommentAuthor } from '@/features/commenting/ui/CommentAuthor';
import { CommentForm } from '@/features/commenting/ui/CommentForm';
import { ContentReportForm } from '@/features/content-report';
import { ContentModerationForm } from '@/features/content-moderation';
import {
  privateProfileQueryOptions,
  reviewCommentsQueryOptions,
  socialQueryKeys,
  type SocialViewer,
} from '@/features/social-data';
import {
  describeSocialAccessError,
  SocialLoginLink,
  useRestoreSocialAction,
} from '@/features/social-access';
import {
  ConfirmDialog,
  Feedback,
  Button,
  DeleteIcon,
  InfiniteScroll,
  MoreIcon,
  ShieldIcon,
} from '@/shared';
import { ApiClientError } from '@/shared/api';
import {
  appendReviewComment,
  mergeReviewComments,
  removeReviewComment,
  replaceReviewComment,
  wasCommentEdited,
} from '../model/reviewDiscussion';

type DiscussionProps = { review: ReviewDetail };

function mutationMessage(error: unknown, action: 'create' | 'update' | 'delete'): string {
  if (error instanceof ApiClientError && error.code === 'EDIT_CONFLICT') {
    return 'Комментарий уже изменился. Скопируйте текст, обновите страницу и повторите попытку.';
  }
  if (error instanceof ApiClientError && error.code === 'REVIEW_NOT_FOUND') {
    return 'Рецензия больше недоступна. Текст комментария сохранён в форме.';
  }
  if (error instanceof ApiClientError && error.code === 'COMMENT_NOT_FOUND') {
    return 'Комментарий больше недоступен.';
  }
  const fallback =
    action === 'create'
      ? 'Не удалось отправить комментарий. Текст сохранён — попробуйте снова.'
      : action === 'update'
        ? 'Не удалось сохранить изменения. Текст сохранён — попробуйте снова.'
        : 'Не удалось удалить комментарий. Попробуйте снова.';
  return describeSocialAccessError(error, fallback).message;
}

function CommentItem({
  comment,
  isNew,
  onUpdated,
  onDeleted,
  onUnauthorized,
}: {
  comment: ReviewComment;
  isNew: boolean;
  onUpdated: (comment: ReviewComment) => void;
  onDeleted: (commentId: string, outcome?: 'deleted' | 'hidden') => void;
  onUnauthorized: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [moderating, setModerating] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const updateMutation = useMutation({
    mutationFn: (body: string) => updateReviewComment(comment.commentId, body, comment.updatedAt),
    onSuccess: (updated) => {
      onUpdated(updated);
      setEditing(false);
    },
    onError: (error) => {
      if (error instanceof ApiClientError && error.status === 401) onUnauthorized();
      if (error instanceof ApiClientError && error.code === 'COMMENT_NOT_FOUND') {
        onDeleted(comment.commentId);
      }
    },
  });
  const deleteMutation = useMutation({
    mutationFn: () => deleteReviewComment(comment.commentId),
    onSuccess: () => onDeleted(comment.commentId, 'deleted'),
    onError: (error) => {
      if (error instanceof ApiClientError && error.status === 401) onUnauthorized();
      if (error instanceof ApiClientError && error.code === 'COMMENT_NOT_FOUND') {
        onDeleted(comment.commentId);
      }
    },
  });

  useEffect(() => {
    if (!menuOpen) return;

    function dismissOutside(event: PointerEvent) {
      const target = event.target as Node;
      if (!menuButtonRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setMenuOpen(false);
      }
    }

    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [menuOpen]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (currentIndex + 1) % items.length
            : (currentIndex - 1 + items.length) % items.length;
    items[nextIndex]?.focus();
  };
  const cancelDelete = () => {
    setConfirmingDelete(false);
    requestAnimationFrame(() => menuButtonRef.current?.focus());
  };

  const openMenuFromKeyboard = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setMenuOpen(true);
      requestAnimationFrame(() =>
        menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus(),
      );
    }
  };

  return (
    <li
      id={`discussion-${comment.commentId}`}
      tabIndex={isNew ? -1 : undefined}
      className="rounded-card border border-border bg-surface p-4 outline-none focus-visible:ring-2 focus-visible:ring-action/20 sm:p-5 in-[[data-theme=light]]:bg-surface-elevated"
    >
      <div className="flex items-start justify-between gap-3">
        <CommentAuthor author={comment.author} />
        {(comment.viewerActions.canEdit ||
          comment.viewerActions.canDelete ||
          comment.viewerActions.canReport ||
          comment.viewerActions.canModerate) && (
          <div
            className="relative"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
            }}
            onKeyDown={(event) => {
              if (!menuOpen || event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              setMenuOpen(false);
              menuButtonRef.current?.focus({ preventScroll: true });
            }}
          >
            <Button
              ref={menuButtonRef}
              variant="ghost"
              size="small"
              iconOnly
              aria-label="Действия с комментарием"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onKeyDown={openMenuFromKeyboard}
              onClick={() => setMenuOpen((value) => !value)}
            >
              <MoreIcon className="size-5" aria-hidden="true" />
            </Button>
            {menuOpen && (
              <div
                role="menu"
                ref={menuRef}
                aria-label="Действия с комментарием"
                onKeyDown={handleMenuKeyDown}
                className="absolute top-10 right-0 z-10 w-max min-w-44 rounded-control border border-border bg-surface-elevated p-1 whitespace-nowrap shadow-lg"
              >
                {comment.viewerActions.canEdit && (
                  <button
                    role="menuitem"
                    className="flex min-h-10 w-full items-center rounded-control px-3 text-left text-sm font-medium text-text-primary hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/20"
                    onClick={() => {
                      setMenuOpen(false);
                      setEditing(true);
                    }}
                  >
                    Редактировать
                  </button>
                )}
                {comment.viewerActions.canDelete && (
                  <button
                    role="menuitem"
                    className="flex min-h-10 w-full items-center gap-2 rounded-control px-3 text-left text-sm font-medium text-text-secondary hover:bg-error/5 hover:text-error focus-visible:text-error focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error/20"
                    onClick={() => {
                      setMenuOpen(false);
                      deleteMutation.reset();
                      setConfirmingDelete(true);
                    }}
                  >
                    <DeleteIcon className="size-4" aria-hidden="true" />
                    Удалить
                  </button>
                )}
                {comment.viewerActions.canReport && (
                  <button
                    role="menuitem"
                    className="flex min-h-10 w-full items-center gap-2 rounded-control px-3 text-left text-sm font-medium text-text-primary hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/20"
                    onClick={() => {
                      setMenuOpen(false);
                      setReporting(true);
                    }}
                  >
                    <ShieldIcon className="size-4" aria-hidden="true" />
                    Пожаловаться
                  </button>
                )}
                {comment.viewerActions.canModerate && (
                  <button
                    role="menuitem"
                    className="flex min-h-10 w-full items-center gap-2 rounded-control px-3 text-left text-sm font-medium text-text-secondary hover:bg-error/5 hover:text-error focus-visible:text-error focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error/20"
                    onClick={() => {
                      setMenuOpen(false);
                      setModerating(true);
                    }}
                  >
                    <ShieldIcon className="size-4" aria-hidden="true" />
                    Скрыть как модератор
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {editing ? (
        <CommentForm
          mode="review-edit"
          label="Текст комментария"
          initialBody={comment.body}
          pending={updateMutation.isPending}
          errorMessage={
            updateMutation.error ? mutationMessage(updateMutation.error, 'update') : undefined
          }
          onCancel={() => setEditing(false)}
          onSubmit={(body) => updateMutation.mutate(body)}
        />
      ) : (
        <p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-text-primary sm:text-base">
          {comment.body}
        </p>
      )}

      <p className="mt-3 text-caption text-text-secondary">
        <time dateTime={comment.createdAt}>{formatCommentDate(comment.createdAt)}</time>
        {wasCommentEdited(comment) && (
          <span data-hint={`Изменено ${formatCommentDate(comment.updatedAt)}`}> · изменено</span>
        )}
      </p>

      {reporting && (
        <div className="mt-4 max-w-xl">
          <ContentReportForm
            target={{ type: 'comment', commentId: comment.commentId }}
            onCancel={() => {
              setReporting(false);
              requestAnimationFrame(() => menuButtonRef.current?.focus());
            }}
            onUnauthorized={onUnauthorized}
          />
        </div>
      )}

      {moderating && (
        <ContentModerationForm
          target={{ type: 'comment', commentId: comment.commentId }}
          onCancel={() => {
            setModerating(false);
            requestAnimationFrame(() => menuButtonRef.current?.focus());
          }}
          onSuccess={() => onDeleted(comment.commentId, 'hidden')}
        />
      )}

      {confirmingDelete && (
        <ConfirmDialog
          title="Удалить комментарий?"
          confirmLabel={deleteMutation.isPending ? 'Удаляем…' : 'Удалить'}
          pending={deleteMutation.isPending}
          error={
            deleteMutation.isError ? mutationMessage(deleteMutation.error, 'delete') : undefined
          }
          onConfirm={() => deleteMutation.mutate()}
          onCancel={cancelDelete}
        >
          Это действие нельзя отменить.
        </ConfirmDialog>
      )}
    </li>
  );
}

export function ReviewDiscussion({ review }: DiscussionProps) {
  const composerId = useId();
  const { state: authState, setGuest, refresh } = useAuth();
  const queryClient = useQueryClient();
  const commentBodyRef = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState('');
  const [commentNotice, setCommentNotice] = useState<string | null>(null);
  const [newCommentId, setNewCommentId] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const viewer: SocialViewer =
    authState.status === 'authenticated'
      ? { accountKey: getAuthAccountKey(authState.user) }
      : 'guest';
  const viewerReady = authState.status !== 'loading';
  const queryOptions = reviewCommentsQueryOptions(review.reviewId, viewer);
  const query = useInfiniteQuery({ ...queryOptions, enabled: viewerReady });
  const profileQuery = useQuery({
    ...privateProfileQueryOptions(
      authState.status === 'authenticated' ? getAuthAccountKey(authState.user) : 'inactive',
    ),
    enabled: authState.status === 'authenticated',
  });
  const pages = query.data?.pages;
  const comments = useMemo(() => mergeReviewComments(pages ?? []), [pages]);

  useRestoreSocialAction(
    'comment',
    () => commentBodyRef.current?.focus(),
    authState.status === 'authenticated' && review.viewerActions.canComment,
  );

  useEffect(() => {
    if (!newCommentId) return;
    document.getElementById(`discussion-${newCommentId}`)?.focus();
  }, [newCommentId]);

  const patchCommentPages = (
    patch: (pages: readonly ReviewCommentPage[]) => ReviewCommentPage[],
  ) => {
    queryClient.setQueryData<InfiniteData<ReviewCommentPage>>(queryOptions.queryKey, (current) => {
      if (!current) return current;
      return { ...current, pages: patch(current.pages) };
    });
  };
  const appendComment = (comment: ReviewComment) => {
    patchCommentPages((pages) => appendReviewComment(pages, comment));
  };
  const changeReviewCount = (delta: number) => {
    queryClient.setQueriesData<ReviewDetail>(
      {
        predicate: ({ queryKey }) =>
          queryKey.some((part) => part === review.reviewId) &&
          !queryKey.some((part) => part === 'comments'),
      },
      (current) =>
        current?.reviewId === review.reviewId
          ? { ...current, commentCount: Math.max(0, current.commentCount + delta) }
          : current,
    );
  };
  const markCommentViewsStale = () => {
    void queryClient.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey.some((part) => part === review.reviewId) &&
        queryKey.some((part) => part === 'comments'),
      refetchType: 'none',
    });
  };
  const markProfileCountsStale = (comment: ReviewComment) => {
    if (comment.author.state === 'active') {
      void queryClient.invalidateQueries({
        queryKey: socialQueryKeys.publicProfile(comment.author.user.handle),
        refetchType: 'none',
      });
    }
    if (authState.status === 'authenticated') {
      void queryClient.invalidateQueries({
        queryKey: socialQueryKeys.privateProfile(getAuthAccountKey(authState.user)),
        refetchType: 'none',
      });
    }
  };

  const createMutation = useMutation({
    mutationFn: (commentBody: string) => createReviewComment(review.reviewId, commentBody),
    onSuccess: (comment) => {
      appendComment(comment);
      changeReviewCount(1);
      markProfileCountsStale(comment);
      setBody('');
      setValidationError(null);
      setNewCommentId(comment.commentId);
      markCommentViewsStale();
    },
    onError: (error) => {
      if (error instanceof ApiClientError && error.status === 401) setGuest();
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextError = validateCommentBody(body);
    setValidationError(nextError);
    if (!nextError && !createMutation.isPending) {
      createMutation.mutate(normalizeCommentBody(body));
    }
  };
  const updateCached = (updated: ReviewComment) => {
    patchCommentPages((pages) => replaceReviewComment(pages, updated));
    markCommentViewsStale();
  };
  const deleteCached = (commentId: string, outcome?: 'deleted' | 'hidden') => {
    const deleted = comments.find((comment) => comment.commentId === commentId);
    queryClient.setQueriesData<InfiniteData<ReviewCommentPage>>(
      {
        predicate: ({ queryKey }) =>
          queryKey.some((part) => part === review.reviewId) &&
          queryKey.some((part) => part === 'comments'),
      },
      (current) =>
        current ? { ...current, pages: removeReviewComment(current.pages, commentId) } : current,
    );
    changeReviewCount(-1);
    if (deleted) markProfileCountsStale(deleted);
    if (outcome) {
      setCommentNotice(
        outcome === 'hidden' ? 'Комментарий скрыт модерацией.' : 'Комментарий удалён.',
      );
    }
  };

  return (
    <section aria-labelledby="discussion-title" className="w-full">
      <div className="rounded-card border border-context-border/80 bg-surface/40 p-4 sm:p-6 lg:p-8">
        <h2 id="discussion-title" className="text-2xl font-semibold text-text-primary">
          Обсуждение
        </h2>
        <p className="mt-1 text-sm text-text-secondary">
          {review.commentCount === 0
            ? 'Комментариев пока нет.'
            : `${review.commentCount} в обсуждении`}
        </p>

        {authState.status === 'authenticated' && review.viewerActions.canComment ? (
          <form
            onSubmit={submit}
            className="mt-6 rounded-control border border-context-border bg-surface-elevated/55 p-4"
          >
            <label htmlFor={composerId} className="font-semibold text-text-primary">
              Добавить комментарий
            </label>
            <textarea
              ref={commentBodyRef}
              id={composerId}
              rows={5}
              value={body}
              aria-invalid={Boolean(validationError)}
              aria-describedby={
                validationError || createMutation.isError ? `${composerId}-error` : undefined
              }
              placeholder="Поделитесь мнением…"
              onChange={(event) => {
                setBody(event.target.value);
                setValidationError(null);
                if (createMutation.isError) createMutation.reset();
              }}
              className="mt-3 block w-full resize-y rounded-control border border-border bg-surface/70 px-3 py-2 text-sm leading-relaxed text-text-primary placeholder:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/20"
            />
            {(validationError || createMutation.isError) && (
              <Feedback id={`${composerId}-error`} tone="error" className="mt-2">
                {validationError ?? mutationMessage(createMutation.error, 'create')}
              </Feedback>
            )}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <span className="text-caption text-text-secondary">
                {Array.from(body).length}/{commentBodyLimit}
              </span>
              <Button type="submit" disabled={createMutation.isPending} className="min-w-36">
                {createMutation.isPending ? 'Отправляем…' : 'Отправить'}
              </Button>
            </div>
          </form>
        ) : authState.status === 'guest' ? (
          <p className="mt-5 rounded-control border border-border bg-surface px-4 py-3 text-sm text-text-secondary">
            <SocialLoginLink
              intent="comment"
              className="font-semibold text-action hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/20"
            >
              Войдите
            </SocialLoginLink>{' '}
            с возвратом к рецензии, чтобы оставить комментарий.
          </p>
        ) : authState.status === 'error' ? (
          <Feedback
            tone="error"
            className="mt-5"
            actions={
              <Button variant="subtle" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          >
            Не удалось проверить сессию.
          </Feedback>
        ) : authState.status === 'authenticated' && profileQuery.isError ? (
          <Feedback
            tone="error"
            className="mt-5"
            actions={
              <Button variant="subtle" onClick={() => void profileQuery.refetch()}>
                Повторить
              </Button>
            }
          >
            Не удалось проверить доступ к комментариям.
          </Feedback>
        ) : authState.status === 'authenticated' &&
          hasVerifiedAccount(profileQuery.data) === false ? (
          <p className="mt-5 rounded-control border border-border bg-surface px-4 py-3 text-sm text-text-secondary">
            Подтвердите email, чтобы участвовать в обсуждении.
          </p>
        ) : authState.status === 'authenticated' && !profileQuery.isPending ? (
          <p className="mt-5 rounded-control border border-border bg-surface px-4 py-3 text-sm text-text-secondary">
            У вас нет права добавить комментарий к этой рецензии.
          </p>
        ) : null}

        {commentNotice && (
          <Feedback tone="success" className="mt-4">
            {commentNotice}
          </Feedback>
        )}
        <div className="mt-7" aria-live="polite">
          {!viewerReady || query.isPending ? (
            <div aria-label="Загружаем комментарии" className="space-y-3">
              {[0, 1].map((item) => (
                <div
                  key={item}
                  className="h-32 animate-pulse rounded-card bg-control motion-reduce:animate-none"
                />
              ))}
            </div>
          ) : query.isError && !query.data ? (
            <Feedback
              tone="error"
              actions={
                <Button variant="subtle" onClick={() => void query.refetch()}>
                  Повторить
                </Button>
              }
            >
              Не удалось загрузить обсуждение.
            </Feedback>
          ) : comments.length === 0 ? (
            <p className="rounded-control border border-dashed border-border px-4 py-7 text-center text-sm text-text-secondary">
              Начните обсуждение этой рецензии.
            </p>
          ) : (
            <ul className="space-y-3">
              {comments.map((comment) => (
                <CommentItem
                  key={comment.commentId}
                  comment={comment}
                  isNew={comment.commentId === newCommentId}
                  onUpdated={updateCached}
                  onDeleted={deleteCached}
                  onUnauthorized={setGuest}
                />
              ))}
            </ul>
          )}

          <InfiniteScroll key={review.reviewId} query={query} className="mt-4" />
        </div>
      </div>
    </section>
  );
}
