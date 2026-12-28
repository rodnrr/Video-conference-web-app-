import type { IceCandidateInit, IceServerConfig, SignalPayload } from '../../shared/protocol';
import { needsEncodedInsertableStreams, type E2eeSession } from './e2ee';

export type CallHandles = {
  pc: RTCPeerConnection;
  remoteStream: MediaStream;
  close: () => void;
};

export async function fetchIceServers(): Promise<IceServerConfig[]> {
  try {
    const res = await fetch('/api/ice', { cache: 'no-store' });
    const data = (await res.json()) as { iceServers?: IceServerConfig[] };
    if (Array.isArray(data.iceServers) && data.iceServers.length > 0) return data.iceServers;
  } catch {
    /* fall through to public STUN */
  }
  return [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
  ];
}

export function createPeerConnection(
  iceServers: IceServerConfig[],
  onSignal: (payload: SignalPayload) => void,
  onRemote: (stream: MediaStream) => void,
  onState: (state: RTCPeerConnectionState) => void,
  e2ee: E2eeSession | null,
): CallHandles {
  const pc = new RTCPeerConnection({
    iceServers,
    // Required for Chromium createEncodedStreams(); ignored by browsers that do not use it.
    encodedInsertableStreams: Boolean(e2ee) && needsEncodedInsertableStreams(),
  } as RTCConfiguration);
  const remoteStream = new MediaStream();
  const pendingIce: IceCandidateInit[] = [];

  pc.onicecandidate = (event) => {
    onSignal({ kind: 'ice', candidate: event.candidate ? event.candidate.toJSON() : null });
  };

  pc.ontrack = (event) => {
    if (e2ee) e2ee.attachReceiver(event.receiver);
    for (const track of event.streams[0]?.getTracks() ?? [event.track]) {
      if (!remoteStream.getTracks().includes(track)) remoteStream.addTrack(track);
    }
    onRemote(remoteStream);
  };

  pc.onconnectionstatechange = () => onState(pc.connectionState);

  const originalSetRemote = pc.setRemoteDescription.bind(pc);
  pc.setRemoteDescription = async (desc) => {
    await originalSetRemote(desc);
    while (pendingIce.length > 0) {
      const candidate = pendingIce.shift();
      if (candidate) await pc.addIceCandidate(candidate);
    }
  };

  (pc as RTCPeerConnection & { __pendingIce?: IceCandidateInit[] }).__pendingIce = pendingIce;

  return {
    pc,
    remoteStream,
    close: () => {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.close();
    },
  };
}

export async function applySignal(pc: RTCPeerConnection, payload: SignalPayload): Promise<RTCSessionDescriptionInit | null> {
  if (payload.kind === 'offer') {
    await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return answer;
  }
  if (payload.kind === 'answer') {
    await pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp });
    return null;
  }
  if (payload.candidate) {
    if (pc.remoteDescription) {
      await pc.addIceCandidate(payload.candidate);
    } else {
      const pending = (pc as RTCPeerConnection & { __pendingIce?: IceCandidateInit[] }).__pendingIce;
      pending?.push(payload.candidate);
    }
  }
  return null;
}

export function addLocalTracks(
  pc: RTCPeerConnection,
  audio: MediaStreamTrack[],
  video: MediaStreamTrack | null,
  e2ee: E2eeSession | null,
): void {
  const stream = new MediaStream();
  for (const track of audio) {
    stream.addTrack(track);
    const sender = pc.addTrack(track, stream);
    e2ee?.attachSender(sender);
  }
  if (video) {
    stream.addTrack(video);
    const sender = pc.addTrack(video, stream);
    e2ee?.attachSender(sender);
  }
}

export async function replaceVideoTrack(pc: RTCPeerConnection, track: MediaStreamTrack | null): Promise<void> {
  const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
  if (sender) {
    await sender.replaceTrack(track);
    return;
  }
  if (track) {
    pc.addTrack(track);
  }
}
