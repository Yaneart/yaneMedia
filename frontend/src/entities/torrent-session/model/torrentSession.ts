export type TorrentSessionState =
  | 'created'
  | 'fetching_metadata'
  | 'awaiting_file'
  | 'probing'
  | 'awaiting_playback'
  | 'preparing'
  | 'ready'
  | 'failed';

export type TorrentFile = {
  ref: string;
  name: string;
  sizeBytes: number;
};

export function isTorrentPlaybackSourceRef(sourceRef: string): boolean {
  return sourceRef.startsWith('torrent:torrent_session_');
}
