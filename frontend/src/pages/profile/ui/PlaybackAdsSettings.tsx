import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type SubmitEvent } from 'react';
import {
  adminPlaybackAdsQueryOptions,
  adminPlaybackAdStatisticsQueryOptions,
  savePlaybackAdSettings,
} from '@/entities/playback-ads';
import { Button, Input } from '@/shared';
import { ApiClientError } from '@/shared/api';

function PlaybackAdStatistics({ accountKey }: { accountKey: string }) {
  const report = useQuery(adminPlaybackAdStatisticsQueryOptions(accountKey));
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Статистика роликов за всё время</h3>
        <Button
          size="small"
          variant="secondary"
          disabled={report.isFetching}
          onClick={() => void report.refetch()}
        >
          Обновить статистику
        </Button>
      </div>
      {report.isError && <p role="alert">Не удалось обновить статистику роликов.</p>}
      {report.isPending && <p role="status">Загрузка статистики…</p>}
      {report.data?.length === 0 && <p>Событий по роликам пока нет.</p>}
      {!!report.data?.length && (
        <div className="overflow-x-auto">
          <table aria-label="Статистика роликов" className="w-full text-left text-sm">
            <thead>
              <tr>
                {['Ролик', 'Показ', 'Старты', 'Пропуски', 'Досмотры', 'Ошибки'].map((label) => (
                  <th key={label} scope="col" className="p-2">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.data.map((row) => (
                <tr key={`${row.clipId}:${row.placement}`} className="border-t border-border">
                  <th scope="row" className="min-w-36 break-all p-2 font-normal">
                    {row.videoUrl}
                  </th>
                  <td className="p-2">{row.placement === 'preroll' ? 'Преролл' : 'Мидролл'}</td>
                  <td className="p-2 tabular-nums">{row.starts}</td>
                  <td className="p-2 tabular-nums">{row.skips}</td>
                  <td className="p-2 tabular-nums">{row.completions}</td>
                  <td className="p-2 tabular-nums">{row.errors}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function PlaybackAdsSettings({ accountKey }: { accountKey: string }) {
  const queryClient = useQueryClient();
  const options = adminPlaybackAdsQueryOptions(accountKey);
  const query = useQuery(options);
  const [enabled, setEnabled] = useState<boolean>();
  const [editedUrls, setEditedUrls] = useState<string[]>();
  const save = useMutation({
    mutationFn: savePlaybackAdSettings,
    onSuccess: (settings) => queryClient.setQueryData(options.queryKey, settings),
  });

  const settings = query.data;
  const videoUrls = editedUrls ?? settings?.videoUrls ?? [];

  const moveVideo = (index: number, offset: -1 | 1) => {
    const next = [...videoUrls];
    const target = index + offset;
    [next[index], next[target]] = [next[target]!, next[index]!];
    setEditedUrls(next);
    save.reset();
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    save.mutate({
      enabled: fields.has('enabled'),
      videoUrls: videoUrls.map((url) => url.trim()),
      prerollEnabled: fields.has('prerollEnabled'),
      midrollEnabled: fields.has('midrollEnabled'),
      skipAfterSeconds: Number(fields.get('skipAfterSeconds')),
      midrollIntervalMinutes: Number(fields.get('midrollIntervalMinutes')),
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
      className="space-y-3 rounded-card border border-border bg-surface/40 p-3 sm:p-4"
    >
      <h2 id="playback-ads-heading" className="text-heading text-text-primary">
        Реклама в плеере
      </h2>
      {settings ? (
        <form className="max-w-2xl space-y-3" onSubmit={submit} onChange={() => save.reset()}>
          <fieldset className="space-y-3" disabled={save.isPending}>
            <label className="flex min-h-10 items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                name="enabled"
                checked={adsEnabled}
                onChange={(event) => setEnabled(event.currentTarget.checked)}
                className="size-4 accent-action"
              />
              Показывать рекламу
            </label>
            <div hidden={!adsEnabled}>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {switches.map(({ name, label, checked }) => (
                  <label key={name} className="flex min-h-10 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name={name}
                      defaultChecked={checked}
                      className="size-4 accent-action"
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              {videoUrls.map((url, index) => (
                <div key={index} className="rounded-control border border-border p-3">
                  <Input
                    type="url"
                    label={`Ролик ${index + 1} · HTTPS-ссылка на MP4`}
                    required
                    maxLength={4096}
                    value={url}
                    onChange={(event) => {
                      const next = [...videoUrls];
                      next[index] = event.currentTarget.value;
                      setEditedUrls(next);
                    }}
                  />
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      size="small"
                      variant="secondary"
                      aria-label={`Поднять ролик ${index + 1}`}
                      disabled={index === 0}
                      onClick={() => moveVideo(index, -1)}
                    >
                      Выше
                    </Button>
                    <Button
                      size="small"
                      variant="secondary"
                      aria-label={`Опустить ролик ${index + 1}`}
                      disabled={index === videoUrls.length - 1}
                      onClick={() => moveVideo(index, 1)}
                    >
                      Ниже
                    </Button>
                    <Button
                      size="small"
                      variant="ghost"
                      aria-label={`Удалить ролик ${index + 1}`}
                      onClick={() => {
                        setEditedUrls(videoUrls.filter((_, position) => position !== index));
                        save.reset();
                      }}
                    >
                      Удалить
                    </Button>
                  </div>
                </div>
              ))}
              <Button
                variant="secondary"
                onClick={() => {
                  setEditedUrls([...videoUrls, '']);
                  save.reset();
                }}
              >
                Добавить ролик
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                name="skipAfterSeconds"
                type="number"
                label="До пропуска, секунд"
                required
                min={0}
                max={3600}
                defaultValue={settings.skipAfterSeconds}
              />
              <Input
                name="midrollIntervalMinutes"
                type="number"
                label="Интервал во время просмотра, минут"
                required
                min={1}
                max={1440}
                defaultValue={settings.midrollIntervalMinutes}
              />
            </div>
            <Button type="submit">{save.isPending ? 'Сохранение…' : 'Сохранить настройки'}</Button>
          </fieldset>
          {save.isSuccess && <p role="status">Настройки сохранены.</p>}
          {save.isError && (
            <p role="alert" className="text-error">
              {save.error instanceof ApiClientError && save.error.status < 500
                ? save.error.message
                : 'Не удалось сохранить настройки рекламы.'}
            </p>
          )}
        </form>
      ) : query.isError ? (
        <div className="space-y-2">
          <p role="alert">Не удалось загрузить настройки рекламы.</p>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            Повторить
          </Button>
        </div>
      ) : (
        <p role="status">Загрузка настроек…</p>
      )}
      {settings && <PlaybackAdStatistics accountKey={accountKey} />}
    </section>
  );
}
