import type { HostCommand, HostContext, TrackPreferences } from '@yaneart/yaneplayer';
import { CompanionError, companionRequest } from '../api/companionClient';
import {
  localOperation,
  localSnapshot,
  type LocalController,
  type LocalSnapshot,
} from '../api/companionAdmission';
import { localTrackSource, preferredLocalTrack, type LocalMediaSource } from './localTracks';

export type LocalPlayback = {
  signal: AbortSignal;
  fileRef: string;
  source: LocalMediaSource;
  audioId: string;
  position: number;
  textPreference?: TrackPreferences['text'];
  execute: (
    command: HostCommand,
    context: HostContext,
  ) => Promise<{
    source?: LocalMediaSource;
    retainedSource?: LocalMediaSource;
    audioRendition?: { id: string; durationSeconds: number; positionSeconds?: number };
    audioId: string;
  }>;
  report: (
    source: LocalMediaSource,
    position: number,
    signal: AbortSignal,
    textDelay?: number,
  ) => Promise<unknown>;
};

const pause = (signal: AbortSignal, ms = 250) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });

// One queue owns revisions and cancellation acknowledgements for this controller.
// A cancelled POST is reconciled by its key, never submitted a second time.
export function createLocalPlayback(
  controller: LocalController,
  session: string,
  lifetime: AbortSignal,
  onPreparation?: (state: 'probing' | 'preparing' | 'ready') => void,
) {
  let serial: Promise<unknown> = Promise.resolve();
  let activeProbe: { fileRef: string } | null = null;
  let progress: Promise<unknown> = Promise.resolve();
  const request = (
    path: string,
    method: string,
    signal: AbortSignal,
    body?: unknown,
    key?: string,
    headers?: Record<string, string>,
  ) => companionRequest(path, method, signal, controller.token, body, key, headers);
  const read = (signal: AbortSignal) => localSnapshot(controller, session, signal);
  async function command(
    body:
      | { action: 'probe'; fileRef: string }
      | {
          action: 'audio' | 'configure';
          target: NonNullable<LocalSnapshot['target']>;
          clientMedia?: { contentType: string; supported: boolean }[];
        },
    signal: AbortSignal,
  ): Promise<LocalSnapshot> {
    let state = await read(signal);
    const key = crypto.randomUUID();
    let accepted = false;
    try {
      // After cancel the helper publishes its revision before its worker exits.
      // A bounded retry only handles that CAS conflict; no command was admitted.
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        if (
          body.action !== 'probe' &&
          (body.target.fileRef !== state.selectedFileRef ||
            !state.probe?.audioTracks.some((track) => track.audioRef === body.target.audioRef))
        )
          throw new CompanionError('REVISION_CONFLICT');
        try {
          const result = await request(
            `/v1/sessions/${session}/commands`,
            'POST',
            signal,
            { ...body, expectedRevision: state.revision },
            key,
          );
          if (
            result?.operationId !== key ||
            result.sessionId !== session ||
            result.revision !== state.revision + 1
          )
            throw new CompanionError('INVALID_RESPONSE');
          accepted = true;
          break;
        } catch (error) {
          if (signal.aborted) throw error;
          if (error instanceof CompanionError && error.code === 'UNAVAILABLE') {
            // The server may have admitted a request whose response was lost.
            await localOperation(controller, key, signal);
            accepted = true;
            break;
          }
          if (
            !(error instanceof CompanionError) ||
            error.code !== 'REVISION_CONFLICT' ||
            attempt >= 12
          )
            throw error;
          await pause(signal);
          state = await read(signal);
        }
      }
      while (true) {
        const operation = await localOperation(controller, key, signal);
        if (operation.sessionId !== session) throw new CompanionError('INVALID_RESPONSE');
        if (operation.state === 'ready') return await read(signal);
        if (operation.state !== 'pending')
          throw new CompanionError(operation.error ?? 'MEDIA_FAILED');
        await pause(signal);
      }
    } catch (error) {
      if (signal.aborted && !lifetime.aborted) {
        // Independent cleanup must finish before the next queued command.
        const cleanup = AbortSignal.any([lifetime, AbortSignal.timeout(5000)]);
        const operation = await localOperation(controller, key, cleanup).catch(() => null);
        if (operation?.sessionId === session && operation.state === 'pending')
          await request(`/v1/operations/${key}`, 'DELETE', cleanup, undefined, undefined, {
            'If-Match': String(operation.revision),
          });
        else if (accepted && !operation) throw new CompanionError('UNAVAILABLE');
      }
      throw error;
    }
  }
  function queued<T>(signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>) {
    const combined = AbortSignal.any([lifetime, signal, AbortSignal.timeout(125_000)]);
    const result = serial
      .catch(() => {})
      .then(() => {
        combined.throwIfAborted();
        return run(combined);
      });
    serial = result;
    return result;
  }
  async function configure(
    state: LocalSnapshot,
    position: number,
    signal: AbortSignal,
    audioId?: string,
  ) {
    const probe = state.probe;
    if (
      !probe ||
      !state.selectedFileRef ||
      !Array.isArray(probe.audioTracks) ||
      !Array.isArray(probe.outputs)
    )
      throw new CompanionError('INVALID_RESPONSE');
    const audio =
      probe.audioTracks.find((a) => a.audioRef === audioId) ??
      probe.audioTracks.find((a) => a.default) ??
      probe.audioTracks[0];
    if (!audio || !Number.isFinite(position) || position < 0)
      throw new CompanionError('UNSUPPORTED_MEDIA');
    const contentTypes = [probe.video?.contentType, 'audio/mp4; codecs="mp4a.40.2"'];
    if (
      !contentTypes[0] ||
      !probe.outputs.includes('original') ||
      typeof MediaSource === 'undefined' ||
      !contentTypes.every((type) => MediaSource.isTypeSupported(type))
    )
      throw new CompanionError('UNSUPPORTED_MEDIA');
    const player = globalThis.customElements?.get('yane-player') as
      (CustomElementConstructor & { supportsAudioRenditions?: boolean }) | undefined;
    const audioMode =
      probe.outputs.includes('original-separate-audio') &&
      controller.capabilities?.includes('audio.renditions') &&
      player?.supportsAudioRenditions
        ? 'separate'
        : undefined;
    const ready = await command(
      {
        action: 'configure',
        target: {
          fileRef: state.selectedFileRef,
          audioRef: audio.audioRef,
          textRef: null,
          positionSeconds: Math.min(position, Math.max(0, probe.durationSeconds - 0.01)),
          output: 'original',
          ...(audioMode ? { audioMode } : {}),
        },
        clientMedia: contentTypes.map((contentType) => ({ contentType, supported: true })),
      },
      signal,
    );
    signal.throwIfAborted();
    if (
      ready.state !== 'ready' ||
      !ready.source ||
      !ready.target ||
      ready.source.audioMode !== audioMode
    )
      throw new CompanionError('INVALID_RESPONSE');
    localTrackSource(ready.source);
    return ready as LocalSnapshot & {
      source: LocalMediaSource;
      target: NonNullable<LocalSnapshot['target']>;
    };
  }
  const execute = (probe: { fileRef: string }, commandValue: HostCommand, context: HostContext) => {
    return queued(context.signal, async (signal) => {
      if (probe !== activeProbe) throw new CompanionError('REVISION_CONFLICT');
      if (commandValue.type !== 'seek' && commandValue.type !== 'audio')
        throw new CompanionError('UNSUPPORTED_CAPABILITY');
      const state = await read(signal);
      if (state.selectedFileRef !== probe.fileRef) throw new CompanionError('REVISION_CONFLICT');
      const audioId = commandValue.target.audioId ?? state.target?.audioRef;
      if (
        commandValue.type === 'audio' &&
        audioId &&
        audioId === state.target?.audioRef &&
        state.source &&
        (state.source.audioMode !== 'separate' || state.source.audioRendition?.audioRef === audioId)
      )
        return { audioId };
      if (commandValue.type === 'audio' && state.source?.audioMode === 'separate' && audioId) {
        const previous = state.source;
        const ready = await command(
          {
            action: 'audio',
            target: {
              ...state.target,
              fileRef: state.selectedFileRef,
              audioRef: audioId,
              textRef: null,
              output: 'original',
              audioMode: 'separate',
              positionSeconds: context.positionSeconds ?? 0,
            },
          },
          signal,
        );
        const source = ready.source;
        if (
          !source ||
          source.id !== previous.id ||
          source.revision !== previous.revision ||
          source.url !== previous.url ||
          source.timeline.absoluteAnchorSeconds !== previous.timeline.absoluteAnchorSeconds ||
          source.timeline.mediaAnchorSeconds !== previous.timeline.mediaAnchorSeconds ||
          source.audioTracks.map((a) => a.audioRef).join() !==
            previous.audioTracks.map((a) => a.audioRef).join() ||
          source.audioRendition?.audioRef !== audioId
        )
          throw new CompanionError('INVALID_RESPONSE');
        localTrackSource(source);
        const index = source.audioTracks.findIndex((a) => a.audioRef === audioId);
        return {
          audioId,
          retainedSource: source,
          audioRendition: {
            id: String(index),
            durationSeconds: source.audioRendition.durationSeconds,
            ...(source.audioRendition.positionSeconds !== undefined
              ? { positionSeconds: source.audioRendition.positionSeconds }
              : {}),
          },
        };
      }
      const ready = await configure(
        state,
        commandValue.target.positionSeconds ?? context.positionSeconds ?? 0,
        signal,
        audioId,
      );
      return { source: ready.source, audioId: ready.target.audioRef };
    });
  };
  return {
    prepare(
      fileRef: string,
      position: number,
      signal: AbortSignal,
      preferences?: TrackPreferences,
    ) {
      return queued(signal, async (active) => {
        const capabilities = [
          'sessions.v1',
          'hls.mse',
          'timeline.windowed-vod',
          'video.original',
          'audio.aac',
          'audio.select',
          'text.prepared',
        ];
        if (!capabilities.every((c) => controller.capabilities?.includes(c)))
          throw new CompanionError('INCOMPATIBLE_VERSION');
        const previous = await read(active);
        const selected = previous.probe?.audioTracks.find(
          (a) => a.audioRef === previous.target?.audioRef,
        );
        onPreparation?.('probing');
        // Returning to the same file must not reactivate an earlier player.
        const probe = { fileRef };
        activeProbe = probe;
        const probed = await command({ action: 'probe', fileRef }, active);
        const previousAudio =
          selected &&
          probed.probe?.audioTracks.find(
            (a) => a.label === selected.label && a.language === selected.language,
          );
        // Prepare the saved language before exposing video. Otherwise the
        // player's startup preference immediately pauses it to configure again.
        const preferred = preferredLocalTrack(
          probed.probe?.audioTracks ?? [],
          preferences?.audioLanguages,
        );
        const audio = previousAudio || preferred;
        onPreparation?.('preparing');
        const ready = await configure(probed, position, active, audio?.audioRef);
        onPreparation?.('ready');
        const playback: LocalPlayback = {
          signal: lifetime,
          fileRef,
          source: ready.source,
          audioId: ready.target.audioRef,
          position: ready.target.positionSeconds,
          textPreference: preferences?.text,
          execute: (command, context) => execute(probe, command, context),
          report: (source, positionSeconds, signal, textDelaySeconds) => {
            const result = progress
              .catch(() => {})
              .then(() =>
                request(
                  `/v1/sessions/${session}/progress`,
                  'POST',
                  AbortSignal.any([lifetime, signal]),
                  {
                    sourceRevision: source.revision,
                    positionSeconds,
                    ...(source.textWindowSeconds === 30 ? { textDelaySeconds } : {}),
                  },
                ),
              );
            progress = result;
            return result;
          },
        };
        return { snapshot: ready, playback };
      });
    },
  };
}
