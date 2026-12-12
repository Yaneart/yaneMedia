import PencilIcon from '@mingcute/react/core-regular/pencil-2';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';

import { deleteProfileAvatar, updateProfileAvatar, type PrivateProfile } from '@/entities/profile';
import { AvatarFrame } from '@/entities/profile/ui/AvatarFrame';
import {
  invalidateAfterSocialMutation,
  synchronizeProfileAvatarCache,
} from '@/features/social-data';
import { Button, DeleteIcon, Feedback, IconButton } from '@/shared';
import { ApiClientError } from '@/shared/api';
import { CloseIcon } from '@/shared/ui/Icons';
import { useAuth } from '@/entities/auth';
import { PROFILE_AVATAR_ACCEPT, validateProfileAvatar } from '../model/profileAvatar';
import { getProfileInitial } from '../model/profilePresentation';

type AvatarFeedback = { tone: 'error' | 'success'; text: string };

type ProfileAvatarEditorProps = {
  accountKey: string;
  profile: PrivateProfile;
};

function getAvatarError(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 413) return 'Файл слишком большой. Максимальный размер — 5 МБ.';
    if (error.status === 415 || error.code === 'AVATAR_TYPE_UNSUPPORTED') {
      return 'Сервер не распознал изображение. Выберите корректный JPEG, PNG или WebP.';
    }
    if (error.status === 429) return 'Слишком много попыток. Подождите немного и попробуйте снова.';
    if (error.status >= 500) return 'Сервер не смог обработать изображение. Попробуйте позже.';
  }

  return 'Не удалось обновить аватар. Проверьте соединение и попробуйте снова.';
}

export function ProfileAvatarEditor({ accountKey, profile }: ProfileAvatarEditorProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const queryClient = useQueryClient();
  const { refresh } = useAuth();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [hasImageError, setHasImageError] = useState(false);
  const [action, setAction] = useState<'upload' | 'delete' | null>(null);
  const [message, setMessage] = useState<AvatarFeedback | null>(null);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      return;
    }

    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  const visibleUrl = previewUrl ?? profile.avatarUrl;

  useEffect(() => setHasImageError(false), [visibleUrl]);

  const applySavedProfile = (savedProfile: PrivateProfile) => {
    synchronizeProfileAvatarCache(queryClient, accountKey, savedProfile);
    setSelectedFile(null);
    if (inputRef.current) inputRef.current.value = '';
    void invalidateAfterSocialMutation(queryClient, {
      type: 'profile',
      handles: [profile.handle, savedProfile.handle],
    });
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const error = validateProfileAvatar(file);
    setMessage(error ? { tone: 'error', text: error } : null);
    setSelectedFile(error ? null : file);
    if (error) event.target.value = '';
  };

  const handleUpload = async () => {
    if (!selectedFile || action) return;
    setAction('upload');
    setMessage(null);

    try {
      applySavedProfile(await updateProfileAvatar(selectedFile));
      setMessage({ tone: 'success', text: 'Аватар обновлён.' });
    } catch (error: unknown) {
      if (error instanceof ApiClientError && error.status === 401) {
        await refresh();
        return;
      }
      setMessage({ tone: 'error', text: getAvatarError(error) });
    } finally {
      setAction(null);
    }
  };

  const handleDelete = async () => {
    if (action) return;
    setAction('delete');
    setMessage(null);

    try {
      applySavedProfile(await deleteProfileAvatar());
      setMessage({ tone: 'success', text: 'Аватар удалён.' });
    } catch (error: unknown) {
      if (error instanceof ApiClientError && error.status === 401) {
        await refresh();
        return;
      }
      setMessage({ tone: 'error', text: getAvatarError(error) });
    } finally {
      setAction(null);
    }
  };

  const cancelSelection = () => {
    setSelectedFile(null);
    setMessage(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  return (
    <>
      <Button
        variant="bare"
        size="custom"
        aria-label="Изменить аватар"
        aria-haspopup="dialog"
        className="group absolute inset-0 items-end rounded-full focus-visible:ring-action/70"
        onClick={() => dialogRef.current?.showModal()}
      >
        <span
          aria-hidden="true"
          className="absolute right-0 bottom-0 grid size-9 place-items-center rounded-full border border-context-border bg-surface text-accent-text shadow-sm group-hover:bg-control-hover sm:hidden"
        >
          <PencilIcon className="size-4" />
        </span>
        <span className="hidden rounded-pill border border-context-border bg-surface px-2 py-1 text-xs text-text-primary shadow-sm transition-colors group-hover:bg-control-hover motion-reduce:transition-none sm:inline">
          Изменить
        </span>
      </Button>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-sm overflow-auto rounded-card border border-border bg-popover p-4 text-text-primary shadow-overlay backdrop:bg-black/60 backdrop:backdrop-blur-xs sm:p-5"
        onCancel={(event) => {
          if (action) event.preventDefault();
        }}
        onClose={cancelSelection}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-heading font-semibold">
            Аватар профиля
          </h2>
          <IconButton
            variant="ghost"
            aria-label="Закрыть"
            disabled={action !== null}
            onClick={() => dialogRef.current?.close()}
          >
            <CloseIcon aria-hidden="true" className="size-5" />
          </IconButton>
        </div>
        <div className="relative mx-auto mt-3 size-28 wide:size-36">
          <AvatarFrame frame={profile.avatarFrame}>
            {visibleUrl && !hasImageError ? (
              <img
                src={visibleUrl}
                alt={`Аватар ${profile.displayName}`}
                className="size-full rounded-full bg-control object-cover"
                onError={() => {
                  setHasImageError(true);
                  if (previewUrl) {
                    setMessage({
                      tone: 'error',
                      text: 'Не удалось открыть изображение. Выберите другой файл.',
                    });
                  }
                }}
              />
            ) : (
              <div
                role="img"
                aria-label={`Аватар ${profile.displayName}`}
                className="grid size-full place-items-center rounded-full border border-context-border bg-watermark/10 text-3xl font-semibold text-accent-text wide:text-4xl"
              >
                {getProfileInitial(profile.displayName, profile.handle)}
              </div>
            )}
          </AvatarFrame>
          {selectedFile && !hasImageError && (
            <span className="absolute right-0 bottom-1 rounded-pill bg-popover px-2 py-1 text-xs font-semibold text-text-primary shadow-overlay">
              Предпросмотр
            </span>
          )}
        </div>

        <input
          ref={inputRef}
          className="hidden"
          type="file"
          accept={PROFILE_AVATAR_ACCEPT}
          tabIndex={-1}
          disabled={action !== null}
          onChange={handleFileChange}
        />

        {message && (
          <Feedback tone={message.tone} className="mt-3" compact>
            {message.text}
          </Feedback>
        )}

        <div className="mt-3 grid gap-2 [&_button]:min-h-11">
          <Button
            variant="secondary"
            size="small"
            disabled={action !== null}
            onClick={() => inputRef.current?.click()}
          >
            {selectedFile
              ? 'Выбрать другое'
              : profile.avatarUrl
                ? 'Заменить аватар'
                : 'Добавить аватар'}
          </Button>

          {selectedFile ? (
            <div className="grid grid-cols-2 gap-2">
              <Button
                size="small"
                disabled={action !== null || hasImageError}
                onClick={handleUpload}
              >
                {action === 'upload' ? 'Загрузка…' : 'Загрузить'}
              </Button>
              <Button
                variant="secondary"
                size="small"
                disabled={action !== null}
                onClick={cancelSelection}
              >
                Сбросить выбор
              </Button>
            </div>
          ) : (
            profile.avatarUrl && (
              <Button
                variant="ghost"
                size="small"
                disabled={action !== null}
                onClick={handleDelete}
              >
                <DeleteIcon aria-hidden="true" className="size-4" />
                {action === 'delete' ? 'Удаляем…' : 'Удалить аватар'}
              </Button>
            )
          )}
        </div>
      </dialog>
    </>
  );
}
