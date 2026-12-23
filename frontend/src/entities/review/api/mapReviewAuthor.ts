import { API_BASE_URL } from '@/shared/api/apiConfig';
import type { ReviewAuthor } from '../model/review';
import type { ReviewAuthorDto } from './reviewDto';

export function mapReviewAuthor(author: ReviewAuthorDto): ReviewAuthor {
  if (author.state === 'deleted') return author;
  const avatarUrl = author.user.avatarUrl;
  return {
    ...author,
    user: {
      ...author.user,
      avatarUrl: avatarUrl?.startsWith('/')
        ? new URL(avatarUrl, API_BASE_URL).toString()
        : avatarUrl,
    },
  };
}
