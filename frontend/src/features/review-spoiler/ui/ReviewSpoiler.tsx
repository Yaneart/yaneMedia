import { useEffect, useRef, useState } from 'react';

import { getReviewContent } from '@/entities/review';
import { Feedback, Button } from '@/shared';
import { createSpoilerExcerpt } from '../model/reviewSpoiler';

type ReviewSpoilerProps = {
  reviewId: string;
  content: string | null;
  hidden: boolean;
  variant: 'summary' | 'detail';
};

type SpoilerState =
  | { status: 'hidden' }
  | { status: 'loading' }
  | { status: 'visible'; content: string }
  | { status: 'error' };

export function ReviewSpoiler({ reviewId, content, hidden, variant }: ReviewSpoilerProps) {
  const [state, setState] = useState<SpoilerState>(() =>
    hidden ? { status: 'hidden' } : { status: 'visible', content: content ?? '' },
  );
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => {
    requestRef.current?.abort();
    setState(hidden ? { status: 'hidden' } : { status: 'visible', content: content ?? '' });
    return () => requestRef.current?.abort();
  }, [content, hidden, reviewId]);

  const reveal = async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setState({ status: 'loading' });

    try {
      const body = await getReviewContent(reviewId, controller.signal);
      setState({
        status: 'visible',
        content: variant === 'summary' ? createSpoilerExcerpt(body) : body,
      });
    } catch {
      if (!controller.signal.aborted) setState({ status: 'error' });
    }
  };

  if (state.status === 'visible') {
    if (!state.content) return null;
    return variant === 'summary' ? (
      <p className="mt-2 line-clamp-3 whitespace-pre-line text-sm leading-relaxed text-text-secondary">
        {state.content}
      </p>
    ) : (
      <div className="max-w-[68ch] wrap-anywhere whitespace-pre-wrap text-body leading-8 text-text-primary wide:text-lg wide:leading-relaxed">
        {state.content}
      </div>
    );
  }

  return (
    <div
      className={
        variant === 'summary'
          ? 'mt-3 rounded-control border border-context-border bg-watermark/10 px-4 py-4 sm:px-5'
          : 'rounded-card border border-context-border bg-watermark/10 px-5 py-6 sm:px-8'
      }
    >
      <p className="font-semibold text-text-primary">Рецензия содержит спойлеры</p>
      <p className="mt-1 text-sm leading-relaxed text-text-secondary">
        Текст появится только после подтверждения. Выбор действует в текущем просмотре.
      </p>
      <Button
        variant="secondary"
        size="medium"
        className="mt-4"
        disabled={state.status === 'loading'}
        onClick={() => void reveal()}
      >
        {state.status === 'loading'
          ? 'Открываем…'
          : state.status === 'error'
            ? 'Попробовать снова'
            : 'Показать рецензию'}
      </Button>
      {state.status === 'error' && (
        <Feedback tone="error" className="mt-2">
          Не удалось открыть текст. Остальная страница доступна.
        </Feedback>
      )}
    </div>
  );
}
