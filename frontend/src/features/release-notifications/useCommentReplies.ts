import { useMutation, useQuery } from '@tanstack/react-query';
import { useInboxSync } from './useInboxSync';
import { accountQueryKey } from '@/entities/auth';
import { apiRequest } from '@/shared/api';

type Reply = {
  commentId: string;
  createdAt: string;
  displayName: string;
  handle: string;
  avatarUrl: string | null;
  preview: string;
  slug: string;
};

const path = '/media-comments/notifications/replies';

export function useCommentReplies(accountKey: string) {
  const queryKey = [...accountQueryKey, accountKey, 'comment-replies'];
  const inbox = useQuery({
    queryKey,
    enabled: Boolean(accountKey),
    queryFn: ({ signal }) =>
      apiRequest<{ count: number; items: Reply[] }>(path, { credentials: 'include', signal }),
    refetchInterval: 30000,
    retry: false,
  });
  const refreshReplies = useInboxSync('replies', inbox.refetch, !!accountKey);
  const read = useMutation({
    mutationFn: (id?: string) =>
      apiRequest<void>(path + (id ? '/' + encodeURIComponent(id) : '') + '/read', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-YaneMedia-CSRF': '1' },
      }),
    onSuccess: refreshReplies,
  });
  return { inbox, read };
}
