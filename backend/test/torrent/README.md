# Torrent contract tests

Run the torrent area and its HTTP error boundary, without project-wide checks.
Start in the project root (`yaneMedia`, the folder containing `compose.yaml`), then run `cd backend`:

```powershell
# Папка: yaneMedia/backend
npm.cmd run test:torrent
```

From `yaneMedia/backend`, run `cd ../frontend`, then:

```powershell
# Папка: yaneMedia/frontend
bun run test:torrent  # Home
bun run test:public   # Public
```

Default tests use loopback HTTP fakes, temporary HLS files, repository doubles and a DOM.
They do not use PostgreSQL, a running TorrServer, public trackers or peers. The frontend
scripts set `VITE_SERVER_TORRENT_ENABLED` before imports (Home `true`, Public `false`)
and use `--isolate` to keep module mocks and DOM globals local to each file.
Use `bun run` even when your shell already selects the desired mode.
The Public test mocks the flag and checks playback behavior. See the
[frontend commands](../../../frontend/README.md#основные-команды) for focused runs.

| Contract                                                                                                         | Coverage                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Magnet/metainfo validation, unsafe paths and bounded input                                                       | `torrent-input.spec.ts`, `torrent-security.spec.ts`                                                          |
| State graph, owner isolation, idempotency and conflicts                                                          | `torrent-session.state.spec.ts`, input/security/playback suites; PostgreSQL suite below                      |
| Opaque file mapping and probe/codecs policy                                                                      | `torrent-metadata.spec.ts`, `torrent-media-policy.spec.ts`                                                   |
| Playback admission, first segment before ready, explicit retry, failed generation cleanup                        | `torrent-playback.spec.ts`                                                                                   |
| Delayed metadata/no peers, upstream outage/recovery, multi-file mapping, deadline, stop, restart and idle expiry | `torrent-engine-lifecycle.integration.spec.ts`: real HTTP TorrServer client + reconciler, persistence double |
| Bounded adapter responses, range validation, timeout, client disconnect and error mapping                        | `torrserver-client.spec.ts`: real loopback HTTP server                                                       |
| Playlist rewriting, owner checks, generation/window invalidation, init and segment bytes                         | `torrent-hls.spec.ts`: HTTP gateway with temporary artifacts                                                 |
| Ref-count cleanup, failed cleanup retry and orphan grace                                                         | `torrent-session-reconciler.spec.ts`                                                                         |
| Response/log redaction, rate limits, CSRF and origin checks                                                      | `torrent-security.spec.ts`, `test/platform/http/api-exception.filter.spec.ts`                                |
| Safe metrics and independent feature readiness                                                                   | `torrent-observability.spec.ts`                                                                              |
| Discovery, candidate ownership, safe magnets, ranking and catalog failure                                        | discovery/Jacred suites                                                                                      |
| Protected flow, file choice, explicit HLS start/error/retry, progress, Stop and account reset                    | `frontend/test/torrentLifecycle.test.tsx`: real React/query/API mapping, fake fetch and HLS library          |
| Terminal polling, retry bounds, abort, account cache isolation and login return                                  | frontend boundary/social-access suites                                                                       |
| Cancelled seek/audio admission, repeated commands and stalled-request recovery                                   | `frontend/test/torrentReplacement.test.ts`                                                                   |
| Pack recognition, logical episode restore, missing/ambiguous files, CAS file switch and cancellation             | `frontend/test/torrentEpisodes.test.ts`, `frontend/test/torrentFileSwitch.test.ts`, lifecycle/view suites    |
| Producer feedback during caption restoration, prefetch cancellation and backwards seek                           | `frontend/test/torrentStream.test.ts`                                                                        |
| Release/provider switch during a pending torrent command, confirmed progress and source cleanup                  | frontend lifecycle/view/continuity suites                                                                    |

The HLS renderer test checks callbacks, credentials and absolute torrent progress with
a fake player element. It does not decode video or replace the current browser matrix.
The HTTP lifecycle fixture does not prove database transactions; those are checked separately.

Continuous subtitles initially cover 30 seconds, then prefetch extends coverage by 90 seconds.
Indexed MKV subtitles read only metadata and the selected overlapping blocks by byte range;
FFmpeg converts that small input. Missing/incomplete indexes fall back to bounded extraction
with lookbehind. `matroska-subtitle-index.spec.ts` checks malformed indexes, ranges, track identity,
empty windows and fallback; the real MKV integration checks text/ASS, overlap, sparse cues,
nonzero timestamps, cancellation and identical fallback output with under 64 KiB of indexed reads.
Producer feedback continues while a seek/audio command restores captions. Session API requests
have a 15-second deadline; cancelled commands leave admission reconciliation to their successor.

## Opt-in PostgreSQL and FFmpeg

On an idle development stand, first confirm there are no active torrent sessions. PostgreSQL
admission tests use the configured database, create isolated users and delete them afterward;
global quotas still apply. FFmpeg tests generate their own short local video and hostile playlist.
Neither suite uses the live engine or public torrents.

Return from `yaneMedia/frontend` to the project root with `cd ..`.
Run from `yaneMedia`, using the running backend image containing the matching source/tests:

```powershell
# Папка: yaneMedia/ (корень проекта)
docker compose exec -T -e TORRENT_POSTGRES_TEST=1 -e TORRENT_GATEWAY_TEST=1 backend npm test -- --runInBand test/torrent/torrent-session-postgres.integration.spec.ts test/torrent/torrent-gateway.integration.spec.ts
```

These cover PostgreSQL atomic metadata/file publication, CAS, ownership, idempotent playback,
concurrency quotas and logout, plus actual FFprobe/FFmpeg HLS output and hostile input isolation.
They are skipped by the default command. Host PostgreSQL tests need a reachable `DATABASE_URL`;
check the actual host port mapping before using the host database URL. FFmpeg tests need
both binaries on `PATH`.

Real TorrServer/browser smoke remains a separate, explicitly selected exercise with permitted
content and owned-session cleanup. No maintained test depends on the removed disposable
spike stack or generated development artifacts. The [architecture](../../../torrserver/ARCHITECTURE.md)
describes the current Home path, [acceptance](../../../torrserver/ACCEPTANCE.md) defines the browser matrix,
and [operations](../../../torrserver/OPERATIONS.md) describes safe diagnostics and recovery.
Public releases and their peer availability are outside this deterministic suite.
