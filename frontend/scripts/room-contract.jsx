import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/app/providers/AuthProvider';
import { login, useAuth, getAuthAccountKey } from '@/entities/auth';
import { useFriendsLive, useFriends, useFriendAction } from '@/features/friends/useFriends';
import { useRooms, postRoom, useRoomRenewal } from '@/features/rooms/useRooms';
import { connectPlayback } from '@/features/rooms/playback';
import { RoomChat } from '@/features/rooms/RoomChat';
import { RoomVoice } from '@/features/rooms/RoomVoice';
import {
  getAccountContinueWatching,
  saveAccountContinueWatching,
} from '@/features/playback-session/api/continueWatchingApi';

const video = document.querySelector('video');
const mediaRef = 'work_00000000-0000-4000-8000-000000000001';
const update = connectPlayback({
  play: () => video.play(),
  pause: async () => video.pause(),
  seek: async (seconds) => {
    video.currentTime = seconds;
  },
});

export function Probe() {
  const auth = useAuth();
  const socket = useFriendsLive(auth.state.user ? getAuthAccountKey(auth.state.user) : '');
  const peer = useFriends().data?.[0]?.userId;
  const action = useFriendAction(peer);
  const rooms = useRooms();
  const room = rooms.data?.rooms[0];
  useRoomRenewal(room);
  const id = room?.id;
  useEffect(() => {
    if (!id) return;
    const event = 'room-reaction:' + id;
    const receive = (e) => {
      window.reaction = e.detail;
    };
    window.addEventListener(event, receive);
    return () => window.removeEventListener(event, receive);
  }, [id]);
  window.client = {
    status: auth.state.status,
    socket,
    peer,
    room,
    invitation: rooms.data?.invitations[0],
    async login(email) {
      auth.setAuthenticated((await login({ email, password: 'fixture-password' })).user);
    },
    create: () => postRoom('', { mediaRef, title: 'Film', episode: null, control: 'owner' }),
    post: (path, body) => postRoom('/' + room.id + '/' + path, body),
    join: () => {
      const { id, invitationId } = rooms.data.invitations[0];
      return postRoom('/' + id + '/join', { invitationId });
    },
    block: () => action.mutateAsync('block'),
    progress: async () =>
      (await getAccountContinueWatching()).entries.map((e) => [e.mediaRef, e.positionSeconds]),
    save: () =>
      saveAccountContinueWatching(mediaRef, {
        sourceRef: 'direct',
        episode: null,
        positionSeconds: video.currentTime,
        durationSeconds: video.duration,
      }),
    sync: () =>
      update(
        {
          room,
          sampledAt: rooms.data.sampledAt,
          report: (message) => {
            if (message) throw Error(message);
          },
        },
        { provider: 'video', kind: 'mp4', sourceRef: video.src },
        {
          playback: video.paused ? 'paused' : 'playing',
          intent: video.paused ? 'paused' : 'playing',
          positionSeconds: video.currentTime,
          durationSeconds: video.duration,
          playbackRate: 1,
        },
      ),
  };
  return (
    room && (
      <>
        <RoomChat
          key={room.id}
          room={room}
          slot={document.querySelector('aside')}
          chatPlayer={null}
        />
        <RoomVoice key={'voice' + room.id} room={room} getVoiceSocket={socket}>
          {([, peer]) => (
            <output
              data-speaking={peer?.speaking}
              data-receiving={peer?.receiving && peer.route === 'relay'}
            />
          )}
        </RoomVoice>
      </>
    )
  );
}
createRoot(document.querySelector('main')).render(
  <QueryClientProvider client={new QueryClient()}>
    <AuthProvider>
      <Probe />
    </AuthProvider>
  </QueryClientProvider>,
);
