import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatCountdown, normalizeCode } from '../shared/codes';
import {
  deriveSession,
  deriveSharedSecret,
  exportPublicKey,
  generateEcdhKeyPair,
  importPublicKey,
  wipeSecret,
  type SasDisplay,
} from '../shared/crypto';
import { wipeBuffer, type FrameKeys } from '../shared/frames';
import type { FilterMode, ServerMessage, SignalPayload } from '../shared/protocol';
import { FilterBar } from './components/FilterBar';
import { PreviewCanvas } from './components/PreviewCanvas';
import { E2eeSession, detectE2eeSupport } from './lib/e2ee';
import { PrivacyPipeline, type DetectorStatus } from './lib/filters';
import { SignalingClient } from './lib/signaling';
import {
  addLocalTracks,
  applySignal,
  createPeerConnection,
  fetchIceServers,
  replaceVideoTrack,
  type CallHandles,
} from './lib/webrtc';

type Phase = 'lobby' | 'waiting' | 'confirm' | 'call';

export default function App() {
  const signaling = useMemo(() => new SignalingClient(), []);
  const pipelineRef = useRef<PrivacyPipeline | null>(null);
  const callRef = useRef<CallHandles | null>(null);
  const e2eeRef = useRef<E2eeSession | null>(null);
  const keysRef = useRef<CryptoKeyPair | null>(null);
  const localPubRef = useRef<string>('');
  const pendingPeerKey = useRef<string | null>(null);
  const mediaKeysRef = useRef<FrameKeys | null>(null);
  const roleRef = useRef<'offerer' | 'answerer' | null>(null);
  const pendingSignals = useRef<SignalPayload[]>([]);
  const phaseRef = useRef<Phase>('lobby');
  const handleServerRef = useRef<(msg: ServerMessage) => Promise<void>>(async () => undefined);

  const [phase, setPhase] = useState<Phase>('lobby');
  const [connected, setConnected] = useState(false);
  const [code, setCode] = useState('');
  const [expiresAt, setExpiresAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [partnerInput, setPartnerInput] = useState('');
  const [status, setStatus] = useState('Connecting…');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [filter, setFilter] = useState<FilterMode>('clear');
  const [detectorStatus, setDetectorStatus] = useState<DetectorStatus>('idle');
  const [cameraDenied, setCameraDenied] = useState(false);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [previewCanvas, setPreviewCanvas] = useState<HTMLCanvasElement | null>(null);
  const [sas, setSas] = useState<SasDisplay | null>(null);
  const [selfConfirmed, setSelfConfirmed] = useState(false);
  const [partnerConfirmed, setPartnerConfirmed] = useState(false);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [pcState, setPcState] = useState<RTCPeerConnectionState>('new');
  const [securityLabel, setSecurityLabel] = useState('DTLS-SRTP P2P');
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [needsPlayTap, setNeedsPlayTap] = useState(false);
  const [callProblem, setCallProblem] = useState('');

  const remaining = Math.max(0, expiresAt - now);

  const setPhaseSafe = (next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  };

  const resetHandshakeUi = useCallback(() => {
    setSas(null);
    setSelfConfirmed(false);
    setPartnerConfirmed(false);
    setPartnerInput('');
    keysRef.current = null;
    localPubRef.current = '';
    pendingPeerKey.current = null;
    if (mediaKeysRef.current) {
      wipeBuffer(mediaKeysRef.current.sendKeyRaw);
      wipeBuffer(mediaKeysRef.current.recvKeyRaw);
    }
    mediaKeysRef.current = null;
    roleRef.current = null;
    pendingSignals.current = [];
    setPhaseSafe('lobby');
    setStatus('Share your code, then enter theirs.');
  }, []);

  const teardownCall = useCallback(() => {
    callRef.current?.close();
    callRef.current = null;
    e2eeRef.current?.close();
    e2eeRef.current = null;
    setRemoteStream(null);
    setPcState('new');
    setCallProblem('');
  }, []);

  const finishSas = useCallback(async (remotePublic: string) => {
    const keys = keysRef.current;
    if (!keys || !localPubRef.current) {
      pendingPeerKey.current = remotePublic;
      return;
    }
    const peer = await importPublicKey(remotePublic);
    const secret = await deriveSharedSecret(keys.privateKey, peer);
    const derived = await deriveSession(secret, localPubRef.current, remotePublic);
    wipeSecret(secret);
    mediaKeysRef.current = { sendKeyRaw: derived.sendKeyRaw, recvKeyRaw: derived.recvKeyRaw };
    setSas(derived.sas);
  }, []);

  const beginEcdh = useCallback(async () => {
    const keys = await generateEcdhKeyPair();
    keysRef.current = keys;
    const pub = await exportPublicKey(keys.publicKey);
    localPubRef.current = pub;
    signaling.send({ type: 'ecdh_public', publicKey: pub });
    if (pendingPeerKey.current) {
      const remote = pendingPeerKey.current;
      pendingPeerKey.current = null;
      await finishSas(remote);
    }
  }, [finishSas, signaling]);

  const startCall = useCallback(async () => {
    const pipeline = pipelineRef.current;
    const mediaKeys = mediaKeysRef.current;
    const role = roleRef.current;
    if (!pipeline || !mediaKeys || !role) return;

    const iceServers = await fetchIceServers();
    const e2ee = detectE2eeSupport() ? new E2eeSession(mediaKeys) : null;
    e2eeRef.current = e2ee;
    setSecurityLabel(e2ee?.mode === 'e2ee' ? 'E2EE + DTLS-SRTP' : 'DTLS-SRTP P2P');

    const handles = createPeerConnection(
      iceServers,
      (payload) => signaling.send({ type: 'signal', payload }),
      (stream) => setRemoteStream(stream),
      (state) => {
        setPcState(state);
        if (state === 'failed' || state === 'disconnected') {
          setCallProblem('The video connection failed. Both phones need a network path that allows the call, then pair again.');
        }
        if (state === 'connected') setCallProblem('');
      },
      e2ee,
    );
    callRef.current = handles;

    addLocalTracks(handles.pc, pipeline.getAudioTracks(), pipeline.getOutgoingVideoTrack(), e2ee);

    if (role === 'offerer') {
      const offer = await handles.pc.createOffer();
      await handles.pc.setLocalDescription(offer);
      signaling.send({ type: 'signal', payload: { kind: 'offer', sdp: offer.sdp ?? '' } });
    }

    for (const payload of pendingSignals.current) {
      const answer = await applySignal(handles.pc, payload);
      if (answer) {
        signaling.send({ type: 'signal', payload: { kind: 'answer', sdp: answer.sdp ?? '' } });
      }
    }
    pendingSignals.current = [];
    setPhaseSafe('call');
  }, [signaling]);

  handleServerRef.current = async (msg: ServerMessage) => {
    switch (msg.type) {
      case 'assigned':
        setCode(msg.code);
        setExpiresAt(msg.expiresAt);
        setError('');
        break;
      case 'waiting':
        setPhaseSafe('waiting');
        setStatus('Waiting for your partner to enter your code…');
        setError('');
        break;
      case 'matched':
        roleRef.current = msg.role;
        setPhaseSafe('confirm');
        setStatus('Both codes matched. Compare the safety symbols.');
        setSelfConfirmed(false);
        setPartnerConfirmed(false);
        await beginEcdh();
        break;
      case 'partner_ecdh':
        await finishSas(msg.publicKey);
        break;
      case 'partner_confirmed':
        setPartnerConfirmed(true);
        break;
      case 'call_ready':
        try {
          await startCall();
        } catch {
          teardownCall();
          resetHandshakeUi();
          setError('The call could not start. Pair again and keep both pages open.');
        }
        break;
      case 'partner_declined':
        teardownCall();
        resetHandshakeUi();
        setError('Your partner declined the handshake.');
        break;
      case 'partner_disconnected':
        teardownCall();
        resetHandshakeUi();
        setError('Your partner disconnected.');
        break;
      case 'expired':
        setError('Your code expired. Generate a fresh one.');
        setStatus('Code expired.');
        break;
      case 'signal':
        if (callRef.current) {
          const answer = await applySignal(callRef.current.pc, msg.payload);
          if (answer) {
            signaling.send({ type: 'signal', payload: { kind: 'answer', sdp: answer.sdp ?? '' } });
          }
        } else {
          pendingSignals.current.push(msg.payload);
        }
        break;
      case 'error':
        setError(humanError(msg.reason, msg.retryAfterMs));
        if (msg.reason !== 'rate_limited' && phaseRef.current === 'waiting') setPhaseSafe('lobby');
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    const pipeline = new PrivacyPipeline();
    pipelineRef.current = pipeline;
    setPreviewCanvas(pipeline.canvas);
    const unsub = pipeline.onChange(() => {
      setDetectorStatus(pipeline.detectorStatus);
      setCameraDenied(pipeline.cameraDenied);
      setFacing(pipeline.facingMode);
    });
    void pipeline.start();
    return () => {
      unsub();
      pipeline.stop();
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const connect = () => {
      if (!cancelled) signaling.connect();
    };
    connect();
    const offMsg = signaling.onMessage((msg) => {
      void handleServerRef.current(msg);
    });
    const offOpen = signaling.onOpen(() => {
      setConnected(true);
      setStatus('Share your code, then enter theirs.');
    });
    const offClose = signaling.onClose(() => {
      setConnected(false);
      setStatus('Reconnecting…');
      window.setTimeout(connect, 800);
    });
    return () => {
      cancelled = true;
      offMsg();
      offOpen();
      offClose();
      signaling.disconnect();
    };
  }, [signaling]);

  useEffect(() => {
    if (remaining === 0 && code && phase === 'lobby') {
      setStatus('Code expired.');
    }
  }, [remaining, code, phase]);

  async function copyCode() {
    if (!code) return;
    await navigator.clipboard.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  function submitPartner() {
    const normalized = normalizeCode(partnerInput);
    if (normalized.length !== 5) {
      setError('Enter the other person’s 5-character code.');
      return;
    }
    setError('');
    signaling.send({ type: 'enter_code', code: normalized });
  }

  function confirmMatch() {
    if (!sas) return;
    setSelfConfirmed(true);
    signaling.send({ type: 'confirm' });
  }

  function declineMatch() {
    signaling.send({ type: 'decline' });
    resetHandshakeUi();
  }

  async function applyFilter(next: FilterMode) {
    setFilter(next);
    pipelineRef.current?.setFilter(next);
    const pc = callRef.current?.pc;
    if (pc && pipelineRef.current) {
      await replaceVideoTrack(pc, pipelineRef.current.getOutgoingVideoTrack());
    }
  }

  async function flipCamera() {
    await pipelineRef.current?.flipCamera();
    const pc = callRef.current?.pc;
    if (pc && pipelineRef.current) {
      await replaceVideoTrack(pc, pipelineRef.current.getOutgoingVideoTrack());
    }
  }

  function toggleMic() {
    const next = !micOn;
    setMicOn(next);
    pipelineRef.current?.setMicEnabled(next);
  }

  function toggleCam() {
    const next = !camOn;
    setCamOn(next);
    pipelineRef.current?.setCameraEnabled(next);
  }

  async function enableCamera() {
    await pipelineRef.current?.retryMedia();
    const pc = callRef.current?.pc;
    if (pc && pipelineRef.current) {
      await replaceVideoTrack(pc, pipelineRef.current.getOutgoingVideoTrack());
    }
  }

  function endCall() {
    teardownCall();
    signaling.send({ type: 'hangup' });
    resetHandshakeUi();
  }

  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el) return;
    el.srcObject = remoteStream;
    if (!remoteStream) return;
    void el.play().then(() => setNeedsPlayTap(false)).catch(() => setNeedsPlayTap(true));
  }, [remoteStream, phase]);

  useEffect(() => {
    if (phase !== 'call' || pcState === 'connected' || pcState === 'failed') return;
    const id = window.setTimeout(() => {
      if (callRef.current && callRef.current.pc.connectionState !== 'connected') {
        setCallProblem('The video connection is taking too long. Pair again on both phones and keep both pages open.');
      }
    }, 15000);
    return () => window.clearTimeout(id);
  }, [phase, pcState]);

  const detectorNote =
    filter === 'face'
      ? detectorStatus === 'ready'
        ? 'Face detection is running locally on this device.'
        : 'Face detector unavailable or still loading — center blur is on so privacy is never dropped.'
      : 'Filters run in this browser before video leaves the device.';

  if (phase === 'call') {
    return (
      <div className="relative min-h-dvh overflow-hidden bg-black" data-testid="call-screen">
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          className="absolute inset-0 h-full w-full object-cover"
          data-testid="remote-video"
        />
        {callProblem && (
          <div className="absolute inset-x-4 top-20 z-20 rounded-2xl bg-rose-500/90 px-4 py-3 text-center text-sm font-medium text-white" data-testid="call-problem">
            {callProblem}
          </div>
        )}
        {needsPlayTap && (
          <button
            type="button"
            className="absolute inset-0 z-20 grid place-items-center bg-black/50 text-lg font-semibold"
            onClick={() => {
              void remoteVideoRef.current?.play().then(() => setNeedsPlayTap(false));
            }}
          >
            Tap to start video
          </button>
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/40" />
        <div className="relative z-10 flex items-start justify-between p-4 safe-top">
          <div
            className="rounded-full bg-black/55 px-3 py-1 text-xs tracking-wide text-teal-200"
            data-testid="security-badge"
          >
            {securityLabel}
            {pcState === 'connected' ? ' · live' : ` · ${pcState}`}
          </div>
          <div className="h-28 w-20 overflow-hidden rounded-2xl border border-white/15 shadow-xl sm:h-36 sm:w-28">
            <PreviewCanvas canvas={previewCanvas} className="h-full w-full" mirrored={facing === 'user'} />
          </div>
        </div>
        <div className="absolute inset-x-0 bottom-0 z-10 space-y-3 p-4 safe-bottom">
          <FilterBar value={filter} onChange={(mode) => void applyFilter(mode)} compact />
          <div className="flex items-center justify-center gap-3">
            <CallButton label={micOn ? 'Mic on' : 'Mic off'} onClick={toggleMic} active={micOn} testId="toggle-mic" />
            <CallButton label={camOn ? 'Cam on' : 'Cam off'} onClick={toggleCam} active={camOn} testId="toggle-cam" />
            <CallButton label="Flip" onClick={() => void flipCamera()} active testId="flip-camera" />
            <button
              type="button"
              data-testid="end-call"
              onClick={endCall}
              className="rounded-full bg-rose-500 px-5 py-3 text-sm font-semibold text-white"
            >
              End
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="veil-shell">
      <header className="safe-top mx-auto flex w-full max-w-lg items-center justify-between px-4 py-4">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-2xl bg-teal-300 text-lg font-black text-slate-950">
            V
          </div>
          <div>
            <div className="text-lg font-semibold tracking-tight">Veil</div>
            <div className="text-xs text-slate-400">Private 1-to-1 handshake video</div>
          </div>
        </div>
        <div
          className={`rounded-full px-3 py-1 text-xs ${connected ? 'bg-teal-300/15 text-teal-200' : 'bg-white/5 text-slate-400'}`}
        >
          {connected ? 'Live' : 'Offline'}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col gap-4 px-4 pb-8">
        <section className="glass rounded-3xl p-5">
          <div className="text-xs uppercase tracking-[0.2em] text-slate-400">Your code</div>
          <div className="mt-3 flex items-end justify-between gap-3">
            <div className="code-glyph text-4xl font-semibold text-teal-200 sm:text-5xl" data-testid="your-code">
              {code || '·····'}
            </div>
            <button
              type="button"
              onClick={() => void copyCode()}
              className="rounded-xl bg-white/10 px-3 py-2 text-sm text-slate-200"
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div className="mt-4 flex items-center justify-between text-sm text-slate-400">
            <span data-testid="countdown">Expires in {formatCountdown(remaining)}</span>
            <button
              type="button"
              data-testid="regenerate"
              onClick={() => signaling.send({ type: 'regenerate' })}
              className="text-teal-200"
            >
              New code
            </button>
          </div>
        </section>

        <section className="glass rounded-3xl p-5">
          <label className="text-xs uppercase tracking-[0.2em] text-slate-400" htmlFor="partner-code">
            Partner’s code
          </label>
          <div className="mt-3 flex gap-2">
            <input
              id="partner-code"
              data-testid="partner-code-input"
              value={partnerInput}
              onChange={(e) => setPartnerInput(normalizeCode(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitPartner();
              }}
              inputMode="text"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={5}
              placeholder="A7K2P"
              className="code-glyph w-full rounded-2xl border border-white/10 bg-black/30 px-4 py-3 text-2xl outline-none focus:border-teal-300/60"
            />
            <button
              type="button"
              data-testid="connect-button"
              onClick={submitPartner}
              className="rounded-2xl bg-teal-300 px-4 py-3 font-semibold text-slate-950"
            >
              Pair
            </button>
          </div>
          <p className="mt-3 text-sm text-slate-400">{status}</p>
          {phase === 'waiting' && (
            <p className="mt-1 text-sm text-teal-200" data-testid="waiting-status">
              Waiting for mutual match…
            </p>
          )}
          {error && (
            <p className="mt-2 text-sm text-rose-300" data-testid="error-text">
              {error}
            </p>
          )}
        </section>

        <section className="glass overflow-hidden rounded-3xl">
          <div className="relative aspect-[3/4] bg-black sm:aspect-video">
            <PreviewCanvas canvas={previewCanvas} className="h-full w-full" mirrored={facing === 'user'} />
            {cameraDenied && (
              <div className="absolute inset-x-0 bottom-0 space-y-2 bg-black/60 p-3 text-center text-sm text-amber-200">
                <p>Camera permission is off. You can still join audio-only after pairing.</p>
                <button
                  type="button"
                  className="rounded-full bg-amber-200 px-3 py-1 text-sm font-semibold text-slate-950"
                  onClick={() => void enableCamera()}
                >
                  Enable camera
                </button>
              </div>
            )}
          </div>
          <div className="space-y-3 p-4">
            <FilterBar value={filter} onChange={(mode) => void applyFilter(mode)} />
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-slate-400">{detectorNote}</p>
              <button
                type="button"
                data-testid="flip-camera-lobby"
                onClick={() => void flipCamera()}
                className="shrink-0 rounded-xl bg-white/10 px-3 py-2 text-sm"
              >
                Flip
              </button>
            </div>
          </div>
        </section>

        <p className="px-1 text-center text-xs leading-5 text-slate-500">
          No accounts. Codes live in memory for five minutes. Media stays peer-to-peer. Compare the safety symbols
          before you confirm.
        </p>
      </main>

      {phase === 'confirm' && (
        <div
          className="fixed inset-0 z-20 grid place-items-end bg-black/70 p-4 sm:place-items-center"
          data-testid="confirm-screen"
        >
          <div className="glass w-full max-w-md rounded-3xl p-6">
            <div className="text-xs uppercase tracking-[0.2em] text-teal-200">Mutual match</div>
            <h2 className="mt-2 text-2xl font-semibold">Both codes matched</h2>
            <p className="mt-2 text-sm text-slate-400">
              Read these symbols aloud. If they differ, a third party may be interfering — decline.
            </p>
            <div className="mt-5 rounded-2xl bg-black/30 p-4 text-center" data-testid="sas-panel">
              <div className="text-4xl tracking-[0.4em]" data-testid="sas-emojis">
                {sas ? sas.emojis.join(' ') : '…'}
              </div>
              <div className="code-glyph mt-3 text-xl text-teal-200" data-testid="sas-hex">
                {sas ? sas.hex : '······'}
              </div>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                data-testid="decline-button"
                onClick={declineMatch}
                className="rounded-2xl bg-white/10 py-3 font-medium"
              >
                Decline
              </button>
              <button
                type="button"
                data-testid="confirm-button"
                disabled={!sas || selfConfirmed}
                onClick={confirmMatch}
                className="rounded-2xl bg-teal-300 py-3 font-semibold text-slate-950 disabled:opacity-50"
              >
                Confirm & Connect
              </button>
            </div>
            <p className="mt-3 text-center text-sm text-slate-400" data-testid="confirm-status">
              {selfConfirmed && !partnerConfirmed
                ? 'Waiting for partner to confirm…'
                : partnerConfirmed && !selfConfirmed
                  ? 'Partner confirmed — your turn.'
                  : selfConfirmed && partnerConfirmed
                    ? 'Connecting…'
                    : 'Confirm only if the symbols match.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

function CallButton({
  label,
  onClick,
  active,
  testId,
}: {
  label: string;
  onClick: () => void;
  active: boolean;
  testId: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={`rounded-full px-4 py-3 text-sm ${active ? 'bg-white/15 text-white' : 'bg-white text-slate-950'}`}
    >
      {label}
    </button>
  );
}

function humanError(reason: string, retryAfterMs?: number): string {
  switch (reason) {
    case 'invalid':
      return 'That code is not valid.';
    case 'not_found':
      return 'No active session uses that code.';
    case 'expired':
      return 'That code has expired.';
    case 'self':
      return 'Enter your partner’s code, not your own.';
    case 'busy':
      return 'That person is already pairing.';
    case 'rate_limited':
      return `Too many attempts. Try again in ${Math.ceil((retryAfterMs ?? 1000) / 1000)}s.`;
    case 'no_session':
      return 'Session lost. Refresh to get a new code.';
    default:
      return 'Something went wrong. Try again.';
  }
}
