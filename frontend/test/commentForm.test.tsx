import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { cleanup, fireEvent, render, screen } = await import('@testing-library/react');
const { CommentForm } = await import('../src/features/commenting/ui/CommentForm');

afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test.each([
  ['media-edit', 'Опубликовать', 'Отправляем…', 4, false],
  ['media-reply', 'Отправить', 'Отправляем…', 3, true],
  ['review-edit', 'Сохранить', 'Сохраняем…', 5, true],
] as const)('preserves the %s editor behavior', (mode, submitLabel, pendingLabel, rows, focus) => {
  const onSubmit = mock();
  const onCancel = mock();
  const props = { mode, label: 'Текст комментария', onSubmit, onCancel };
  const { rerender } = render(<CommentForm {...props} pending={false} />);
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: props.label });
  expect(field.getAttribute('rows')).toBe(String(rows));
  expect(document.activeElement === field).toBe(focus);
  expect(field.placeholder).toBe(mode === 'review-edit' ? '' : 'Поделитесь мнением…');

  const submit = screen.getByRole<HTMLButtonElement>('button', { name: submitLabel });
  fireEvent.submit(submit.form!);
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toContain(
    'Напишите комментарий.',
  );
  expect(onSubmit).not.toHaveBeenCalled();

  fireEvent.change(field, { target: { value: '  Обычный   текст  ' } });
  fireEvent.submit(submit.form!);
  expect(onSubmit).toHaveBeenCalledWith('Обычный текст');
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
  expect(onCancel).toHaveBeenCalledTimes(1);

  rerender(<CommentForm {...props} pending errorMessage="Комментарий уже изменился." />);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: pendingLabel }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Отмена' }).disabled).toBe(true);
  expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toContain(
    'Комментарий уже изменился.',
  );
});
