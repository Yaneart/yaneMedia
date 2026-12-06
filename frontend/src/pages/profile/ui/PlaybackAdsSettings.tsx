import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ComponentPropsWithoutRef, type SubmitEvent } from 'react';
import {
  adminPlaybackAdsQueryOptions,
  adminPlaybackAdStatisticsQueryOptions,
  deletePlaybackAdStatistics,
  PLAYBACK_AD_VIDEO_MAX_BYTES,
  savePlaybackAdSettings,
  uploadedAdVideoName,
  uploadPlaybackAdVideo,
  type PlaybackAdSettings,
} from '@/entities/playback-ads';
import {
  Button,
  ConfirmDialog,
  DeleteIcon,
  DownIcon,
  Feedback,
  HistoryIcon,
  Input,
  MoviesIcon,
  Spinner,
} from '@/shared';
import { ApiClientError } from '@/shared/api';
import { PlaybackAdsFormSkeleton, PlaybackAdsStatisticsSkeleton } from './PlaybackAdsSkeletons';

function AdSwitch({
  label,
  ...props
}: Pick<ComponentPropsWithoutRef<'input'>, 'name' | 'checked' | 'defaultChecked' | 'onChange'> & {
  label: string;
}) {
  return (
    <label className="inline-flex min-h-11 cursor-pointer items-center gap-3 text-base">
      <input {...props} type="checkbox" role="switch" className="peer sr-only" />
      <span
        aria-hidden="true"
        className="relative h-5 w-9 shrink-0 rounded-full border border-text-secondary bg-control transition-colors after:absolute after:top-0.5 after:left-0.5 after:size-3.5 after:rounded-full after:bg-text-secondary after:transition-transform peer-checked:border-action peer-checked:bg-action peer-checked:after:translate-x-4 peer-checked:after:bg-action-text peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-action peer-disabled:opacity-50 motion-reduce:transition-none motion-reduce:after:transition-none"
      />
      {label}
    </label>
  );
}

function PlaybackAdStatistics({ accountKey }: { accountKey: string }) {
  const queryClient = useQueryClient();
  const options = adminPlaybackAdStatisticsQueryOptions(accountKey);
  const report = useQuery(options);
  const [confirming, setConfirming] = useState<{
    clipId: string;
    placement: 'preroll' | 'midroll';
    name: string;
  } | null>(null);
  const remove = useMutation({
    mutationFn: deletePlaybackAdStatistics,
    onSuccess: async (_, { clipId, placement }) => {
      await queryClient.cancelQueries({ queryKey: options.queryKey });
      queryClient.setQueryData(options.queryKey, (rows) =>
        rows?.filter((row) => row.clipId !== clipId || row.placement !== placement),
      );
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
    },
  });
  return (
    <div className="space-y-3 rounded-control border border-context-border/80 bg-surface/55 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold text-text-primary">Статистика роликов</h3>
        <Button
          size="medium"
          variant="secondary"
          aria-label="Обновить статистику"
          disabled={report.isFetching || remove.isPending}
          onClick={() => {
            remove.reset();
            void report.refetch();
          }}
        >
          {report.isFetching && !report.isPending ? (
            <Spinner size="small" label="Обновляем статистику" />
          ) : (
            <HistoryIcon aria-hidden="true" className="size-4" />
          )}
          Обновить
        </Button>
      </div>
      {confirming && (
        <ConfirmDialog
          title="Удалить статистику ролика?"
          confirmLabel="Удалить"
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            remove.mutate(confirming);
            setConfirming(null);
          }}
        >
          «{confirming.name}» · {confirming.placement === 'preroll' ? 'Преролл' : 'Мидролл'}.
          Настройки очереди сохранятся. Новые события продолжат учитываться.
        </ConfirmDialog>
      )}
      {report.isError && (
        <Feedback tone="error">
          {report.data
            ? 'Не удалось обновить статистику. Показаны сохранённые данные.'
            : 'Не удалось загрузить статистику роликов.'}
        </Feedback>
      )}
      {remove.isError && <Feedback tone="error">Не удалось удалить статистику.</Feedback>}
      {remove.isSuccess && <Feedback tone="success">Статистика удалена.</Feedback>}
      {report.isPending && <PlaybackAdsStatisticsSkeleton />}
      {!report.isError && report.data?.length === 0 && (
        <p className="text-base text-text-secondary">Событий по роликам пока нет.</p>
      )}
      {!!report.data?.length && (
        <table
          role="table"
          aria-label="Статистика роликов"
          className="w-full text-left max-xl:block xl:table-fixed xl:text-sm"
        >
          <thead className="max-xl:sr-only">
            <tr>
              <th scope="col" className="p-2 xl:w-[32%]">
                Ролик
              </th>
              {['Позиция', 'Старты', 'Пропуски', 'Досмотры', 'Ошибки'].map((label) => (
                <th key={label} scope="col" className="p-2 text-center">
                  {label}
                </th>
              ))}
              <th scope="col" className="p-2 xl:w-28">
                <span className="sr-only">Действия</span>
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="max-xl:grid max-xl:w-full max-xl:gap-3">
            {report.data.map((row) => {
              const url = URL.canParse(row.videoUrl) ? new URL(row.videoUrl) : null;
              const name =
                uploadedAdVideoName(row.videoUrl) ??
                url?.pathname.split('/').filter(Boolean).at(-1) ??
                row.videoUrl;
              const placement = row.placement === 'preroll' ? 'Преролл' : 'Мидролл';
              return (
                <tr
                  key={`${row.clipId}:${row.placement}`}
                  role="row"
                  className="border-border max-xl:grid max-xl:grid-cols-2 max-xl:items-start max-xl:rounded-control max-xl:border max-xl:bg-surface-elevated/55 max-xl:p-2 xl:border-t"
                >
                  <th
                    role="rowheader"
                    scope="row"
                    className="min-w-0 p-2 font-normal"
                    title={row.videoUrl}
                  >
                    <span className="block wrap-anywhere font-semibold">{name}</span>
                    {url && (
                      <span className="block wrap-anywhere text-sm text-text-secondary">
                        {url.host}
                      </span>
                    )}
                  </th>
                  <td role="cell" className="p-2 text-right xl:text-center">
                    {placement}
                  </td>
                  {[
                    ['Старты', row.starts],
                    ['Пропуски', row.skips],
                    ['Досмотры', row.completions],
                    ['Ошибки', row.errors],
                  ].map(([label, count]) => (
                    <td key={label} role="cell" className="p-2 tabular-nums xl:text-center">
                      <span
                        aria-hidden="true"
                        className="block text-sm text-text-secondary xl:hidden"
                      >
                        {label}
                      </span>
                      <span className="font-semibold">{count}</span>
                    </td>
                  ))}
                  <td role="cell" className="p-1 text-right max-xl:col-span-full">
                    <Button
                      size="medium"
                      variant="ghost"
                      aria-label={`Удалить статистику: ${name}, ${placement}`}
                      disabled={remove.isPending}
                      onClick={() => {
                        remove.reset();
                        setConfirming({ clipId: row.clipId, placement: row.placement, name });
                      }}
                    >
                      Удалить
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

type AdClip = { videoUrl: string; clickUrl: string; file?: File };

export function PlaybackAdsSettings({ accountKey }: { accountKey: string }) {
  const queryClient = useQueryClient();
  const options = adminPlaybackAdsQueryOptions(accountKey);
  const query = useQuery(options);
  const [enabled, setEnabled] = useState<boolean>();
  const [editedClips, setEditedClips] = useState<AdClip[]>();
  const [fileError, setFileError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const save = useMutation({
    mutationFn: async ({
      fields,
      clips,
    }: {
      fields: Omit<PlaybackAdSettings, 'videoUrls'>;
      clips: AdClip[];
    }) => {
      const videoUrls = [];
      for (const clip of clips) {
        videoUrls.push(clip.file ? await uploadPlaybackAdVideo(clip.file) : clip.videoUrl.trim());
      }
      return savePlaybackAdSettings({ ...fields, videoUrls });
    },
    onSuccess: (settings) => {
      queryClient.setQueryData(options.queryKey, settings);
      setEditedClips(undefined);
    },
  });

  const settings = query.data;
  const clips: AdClip[] =
    editedClips ??
    settings?.videoUrls.map((videoUrl, index) => ({
      videoUrl,
      clickUrl: settings.clickUrls?.[index] ?? '',
    })) ??
    [];

  const moveVideo = (index: number, offset: -1 | 1) => {
    const next = [...clips];
    const target = index + offset;
    [next[index], next[target]] = [next[target]!, next[index]!];
    setEditedClips(next);
    save.reset();
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    save.mutate({
      clips,
      fields: {
        enabled: fields.has('enabled'),
        clickUrls: clips.map(({ clickUrl }) => clickUrl.trim() || null),
        prerollEnabled: fields.has('prerollEnabled'),
        midrollEnabled: fields.has('midrollEnabled'),
        skipAfterSeconds: Number(fields.get('skipAfterSeconds')),
        midrollIntervalMinutes: Number(fields.get('midrollIntervalMinutes')),
      },
    });
  };

  const adsEnabled = enabled ?? settings?.enabled ?? false;
  const switches = settings
    ? [
        {
          name: 'prerollEnabled',
          label: 'Перед фильмом или серией',
          checked: settings.prerollEnabled,
        },
        { name: 'midrollEnabled', label: 'Во время просмотра', checked: settings.midrollEnabled },
      ]
    : [];

  return (
    <section
      aria-labelledby="playback-ads-heading"
      className="min-w-0 space-y-4 rounded-card border border-context-border/80 bg-surface p-3 sm:p-5 wide:p-6"
    >
      <h2 id="playback-ads-heading" className="text-heading text-text-primary">
        Реклама в плеере
      </h2>
      {settings ? (
        <form className="space-y-4" onSubmit={submit} onChange={() => save.reset()}>
          <fieldset className="min-w-0 space-y-3" disabled={save.isPending}>
            <div className="space-y-3 rounded-control border border-context-border/80 bg-surface/55 p-3 sm:p-4">
              <h3 className="text-lg font-semibold text-text-primary">Настройки показа</h3>
              <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                <div className="pb-1 font-semibold">
                  <AdSwitch
                    name="enabled"
                    label="Показывать рекламу"
                    checked={adsEnabled}
                    onChange={(event) => setEnabled(event.currentTarget.checked)}
                  />
                </div>
                <div className="grid w-full max-w-72 grid-cols-2 items-end gap-2">
                  <Input
                    name="skipAfterSeconds"
                    type="number"
                    label="До пропуска, с"
                    required
                    min={0}
                    max={3600}
                    defaultValue={settings.skipAfterSeconds}
                  />
                  <Input
                    name="midrollIntervalMinutes"
                    type="number"
                    label="Интервал, мин"
                    required
                    min={1}
                    max={1440}
                    defaultValue={settings.midrollIntervalMinutes}
                  />
                </div>
              </div>
              <div hidden={!adsEnabled}>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {switches.map(({ name, label, checked }) => (
                    <AdSwitch key={name} name={name} label={label} defaultChecked={checked} />
                  ))}
                </div>
              </div>
            </div>
            <div className="space-y-3 rounded-control border border-context-border/80 bg-surface/55 p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-text-primary">Ролики</h3>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="medium"
                    variant="secondary"
                    onClick={() => {
                      setEditedClips([...clips, { videoUrl: '', clickUrl: '' }]);
                      save.reset();
                    }}
                  >
                    Добавить ссылку
                  </Button>
                  <Button
                    size="medium"
                    variant="secondary"
                    onClick={() => fileInput.current?.click()}
                  >
                    <MoviesIcon aria-hidden="true" className="size-4" />
                    Выбрать MP4
                  </Button>
                  <input
                    ref={fileInput}
                    type="file"
                    accept=".mp4,video/mp4"
                    aria-label="Выбрать MP4 с компьютера"
                    hidden
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      if (!file) return;
                      if (
                        !/\.mp4$/i.test(file.name) ||
                        !file.size ||
                        file.size > PLAYBACK_AD_VIDEO_MAX_BYTES
                      ) {
                        setFileError('Выберите файл MP4 размером до 50 МБ.');
                        return;
                      }
                      setFileError('');
                      setEditedClips([...clips, { videoUrl: '', clickUrl: '', file }]);
                    }}
                  />
                </div>
              </div>
              {fileError && <Feedback tone="error">{fileError}</Feedback>}
              {clips.length === 0 && (
                <p className="rounded-control border border-dashed border-context-border px-3 py-3 text-sm text-text-secondary">
                  Ролики ещё не добавлены.
                </p>
              )}
              {clips.map((clip, index) => (
                <div
                  key={index}
                  className="grid items-end gap-2 rounded-control border border-context-border/80 bg-surface-elevated/55 p-3 sm:grid-cols-2 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                >
                  <Input
                    type={clip.file || uploadedAdVideoName(clip.videoUrl) ? 'text' : 'url'}
                    label={`Ролик ${index + 1} · MP4`}
                    required
                    maxLength={4096}
                    readOnly={!!clip.file || uploadedAdVideoName(clip.videoUrl) !== null}
                    value={clip.file?.name ?? uploadedAdVideoName(clip.videoUrl) ?? clip.videoUrl}
                    onChange={(event) => {
                      const next = [...clips];
                      next[index] = { ...clip, videoUrl: event.currentTarget.value };
                      setEditedClips(next);
                    }}
                  />
                  <Input
                    type="url"
                    label="Ссылка рекламодателя"
                    maxLength={4096}
                    value={clip.clickUrl}
                    onChange={(event) => {
                      const next = [...clips];
                      next[index] = { ...clip, clickUrl: event.currentTarget.value };
                      setEditedClips(next);
                    }}
                  />
                  <div className="flex flex-wrap items-center gap-1 sm:col-span-2 2xl:col-span-1">
                    <Button
                      size="medium"
                      variant="secondary"
                      iconOnly
                      aria-label={`Поднять ролик ${index + 1}`}
                      title={`Поднять ролик ${index + 1}`}
                      disabled={index === 0}
                      onClick={() => moveVideo(index, -1)}
                    >
                      <DownIcon aria-hidden="true" className="size-5 rotate-180" />
                    </Button>
                    <Button
                      size="medium"
                      variant="secondary"
                      iconOnly
                      aria-label={`Опустить ролик ${index + 1}`}
                      title={`Опустить ролик ${index + 1}`}
                      disabled={index === clips.length - 1}
                      onClick={() => moveVideo(index, 1)}
                    >
                      <DownIcon aria-hidden="true" className="size-5" />
                    </Button>
                    <Button
                      size="medium"
                      variant="ghost"
                      iconOnly
                      aria-label={`Удалить ролик ${index + 1}`}
                      title={`Удалить ролик ${index + 1}`}
                      onClick={() => {
                        setEditedClips(clips.filter((_, position) => position !== index));
                        save.reset();
                      }}
                    >
                      <DeleteIcon aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 [&>*]:min-h-11 max-sm:[&>*]:w-full wide:[&>*]:min-h-12">
              <Button type="submit" size="medium" className="shrink-0">
                {save.isPending
                  ? clips.some((clip) => clip.file)
                    ? 'Загрузка и сохранение…'
                    : 'Сохранение…'
                  : 'Сохранить настройки'}
              </Button>
              {save.isSuccess && <Feedback tone="success">Настройки сохранены.</Feedback>}
              {save.isError && (
                <Feedback tone="error" className="max-w-full">
                  {save.error instanceof ApiClientError && save.error.status === 413
                    ? 'Выберите файл MP4 размером до 50 МБ.'
                    : save.error instanceof ApiClientError && save.error.status < 500
                      ? save.error.message
                      : 'Не удалось сохранить настройки рекламы.'}
                </Feedback>
              )}
            </div>
          </fieldset>
        </form>
      ) : query.isError ? (
        <Feedback
          tone="error"
          actions={
            <Button size="medium" variant="secondary" onClick={() => void query.refetch()}>
              Повторить
            </Button>
          }
        >
          Не удалось загрузить настройки рекламы.
        </Feedback>
      ) : (
        <PlaybackAdsFormSkeleton />
      )}
      {settings && <PlaybackAdStatistics accountKey={accountKey} />}
    </section>
  );
}
