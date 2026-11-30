'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectionState, type LocalAudioTrack } from 'livekit-client';
import {
  LiveKitRoom,
  RoomAudioRenderer,
  useConnectionState,
  useLocalParticipant,
  useRoomContext,
  useTrackVolume,
  useVoiceAssistant,
} from '@livekit/components-react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  Loader2,
  MapPin,
  MessageSquareText,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneOff,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { CloudOrb, type CloudOrbPhase } from '@/components/voice/cloud-orb';
import { DoctorCard } from '@/components/voice/doctor-card';
import { createCallRingtone, type CallRingtone } from '@/lib/voice/ringtone';
import { useAudioOutputControl } from '@/lib/voice/use-audio-output';
import type { PublicDoctor } from '@/types/database';

type ConnectionSession = {
  serverUrl: string;
  roomName: string;
  token: string;
};

type CallUiState = 'idle' | 'connecting' | 'ringing' | 'connected' | 'ended';

type ClinicInfo = {
  clinic_name: string;
  address?: string | null;
  phone?: string | null;
  opening_hours?: string | null;
};

const LIVEKIT_ROOM_OPTIONS = {
  audioCaptureDefaults: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
  dynacast: true,
};

const CALLER_HINTS = [
  'Book an appointment',
  'Ask doctor fees & timings',
  'Reschedule with 5-digit ID',
  'Urdu or English',
] as const;

const SPECTRUM_WEIGHTS = [
  0.32, 0.48, 0.65, 0.82, 0.94, 1.0, 0.88, 0.76, 0.96, 1.0, 0.84, 0.68, 0.52, 0.36,
];

function LiveAudioSpectrum({
  level,
  phase,
  muted,
}: {
  level: number;
  phase: CloudOrbPhase;
  muted?: boolean;
}) {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0));
  const isSilent = muted || (phase !== 'speaking' && phase !== 'customer-speaking' && clamped < 0.03);
  const barColor = muted
    ? 'bg-brand-muted/30'
    : phase === 'customer-speaking'
      ? 'bg-emerald-600'
      : phase === 'speaking'
        ? 'bg-[#4A6A52]'
        : phase === 'connecting' || phase === 'ringing'
          ? 'bg-amber-600/80'
          : phase === 'thinking'
            ? 'bg-sky-700/80'
            : 'bg-[#7E9B76]/55';

  return (
    <div
      className="mt-4 flex h-8 items-center justify-center gap-[4px]"
      aria-hidden="true"
    >
      {SPECTRUM_WEIGHTS.map((weight, idx) => {
        const dynamicHeight = isSilent
          ? 4 + Math.round(weight * 4)
          : Math.max(
              5,
              Math.min(
                30,
                Math.round(
                  6 +
                    weight *
                      (Math.pow(clamped, 0.65) * 26 +
                        (phase === 'speaking' || phase === 'customer-speaking' ? 6 : 0))
                )
              )
            );
        return (
          <span
            key={idx}
            style={{ height: `${dynamicHeight}px` }}
            className={`w-[3px] rounded-full transition-[height,background-color] duration-100 ease-out ${barColor}`}
          />
        );
      })}
    </div>
  );
}

function formatDuration(seconds: number) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function VoiceEqualizer({
  phase,
  muted,
}: {
  phase: CloudOrbPhase;
  muted?: boolean;
}) {
  const active =
    !muted &&
    (phase === 'speaking' ||
      phase === 'customer-speaking' ||
      phase === 'ringing' ||
      phase === 'connecting' ||
      phase === 'thinking');

  const barClass = muted
    ? 'bg-brand-muted/35 h-2'
    : phase === 'speaking'
      ? 'bg-[#4A6A52] call-viz-agent h-4'
      : phase === 'customer-speaking'
        ? 'bg-emerald-600 call-viz-customer h-4'
        : phase === 'ringing'
          ? 'bg-amber-600 call-viz-ringing h-3.5'
          : phase === 'connecting'
            ? 'bg-amber-600 call-viz-connecting h-3.5'
            : phase === 'thinking'
              ? 'bg-sky-700 call-viz-thinking h-3.5'
              : phase === 'listening'
                ? 'bg-[#5B7760]/75 call-viz-calm h-3'
                : 'bg-[#5B7760]/45 h-2.5';

  const delays = ['0ms', '110ms', '220ms', '90ms', '180ms'];
  const heights = ['60%', '100%', '78%', '92%', '55%'];

  return (
    <span className="inline-flex h-4 items-center gap-[3px]" aria-hidden="true">
      {delays.map((delay, idx) => (
        <span
          key={delay}
          style={{
            animationDelay: active || phase === 'listening' ? delay : undefined,
            height: active || phase === 'listening' ? heights[idx] : '38%',
          }}
          className={`w-[2.5px] rounded-full transition-colors duration-300 ${barClass}`}
        />
      ))}
    </span>
  );
}

function ClinicSidePanel({
  clinic,
  doctors,
  agentName,
}: {
  clinic: ClinicInfo | null;
  doctors: PublicDoctor[];
  agentName: string;
}) {
  const hasClinicDetails = Boolean(clinic?.opening_hours || clinic?.address || clinic?.phone);
  if (!hasClinicDetails && doctors.length === 0) return null;

  return (
    <aside className="space-y-5 text-left">
      {hasClinicDetails && clinic && (
        <div className="rounded-[1.75rem] border border-brand-border/90 bg-brand-surface-raised/95 p-5 shadow-[0_12px_36px_rgba(38,54,43,0.06)]">
          <div className="flex items-center justify-between gap-2">
            <p className="font-data text-[10px] font-semibold uppercase tracking-[0.16em] text-[#4A6A52]">
              Clinic Information
            </p>
            <span className="inline-flex items-center gap-1 rounded-full bg-[#E6EFE2] px-2.5 py-0.5 font-data text-[10px] font-medium text-[#2F4D34]">
              <ShieldCheck className="size-3" />
              Verified Clinic
            </span>
          </div>

          <h2 className="mt-2 font-display text-lg font-semibold text-brand-text">
            {clinic.clinic_name}
          </h2>
          {agentName && (
            <p className="mt-0.5 text-xs text-brand-muted">
              AI Receptionist: <span className="font-medium text-brand-text">{agentName}</span>
            </p>
          )}

          <div className="mt-4 space-y-2.5 text-xs text-brand-muted">
            {clinic.opening_hours && (
              <div className="flex items-start gap-2.5 rounded-xl border border-brand-border/70 bg-brand-bg/65 px-3.5 py-2.5">
                <Clock3 className="mt-0.5 size-4 shrink-0 text-[#5B7760]" />
                <div>
                  <p className="font-data text-[10px] uppercase tracking-wider text-brand-muted">
                    Business Hours
                  </p>
                  <p className="mt-0.5 font-medium text-brand-text">{clinic.opening_hours}</p>
                </div>
              </div>
            )}
            {clinic.address && (
              <div className="flex items-start gap-2.5 rounded-xl border border-brand-border/70 bg-brand-bg/65 px-3.5 py-2.5">
                <MapPin className="mt-0.5 size-4 shrink-0 text-[#5B7760]" />
                <div>
                  <p className="font-data text-[10px] uppercase tracking-wider text-brand-muted">
                    Location
                  </p>
                  <p className="mt-0.5 text-brand-text">{clinic.address}</p>
                </div>
              </div>
            )}
            {clinic.phone && (
              <div className="flex items-start gap-2.5 rounded-xl border border-brand-border/70 bg-brand-bg/65 px-3.5 py-2.5">
                <PhoneCall className="mt-0.5 size-4 shrink-0 text-[#5B7760]" />
                <div>
                  <p className="font-data text-[10px] uppercase tracking-wider text-brand-muted">
                    Front Desk
                  </p>
                  <p className="mt-0.5 font-data font-medium text-brand-text">{clinic.phone}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {doctors.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-brand-text">
              <Stethoscope className="size-4 text-[#5B7760]" />
              Our Specialists
            </h2>
            <span className="rounded-full border border-brand-border bg-brand-surface px-2.5 py-0.5 font-data text-[10px] text-brand-muted">
              {doctors.length} {doctors.length === 1 ? 'doctor' : 'doctors'}
            </span>
          </div>
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-1">
            {doctors.map((doctor) => (
              <DoctorCard key={doctor.id} doctor={doctor} />
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}

export function LiveKitCall({ agentId, token }: { agentId?: string; token?: string }) {
  const [session, setSession] = useState<ConnectionSession | null>(null);
  const [uiState, setUiState] = useState<CallUiState>('idle');
  const [clinicTitle, setClinicTitle] = useState('Clinic Reception');
  const [agentName, setAgentName] = useState('');
  const [clinicInfo, setClinicInfo] = useState<ClinicInfo | null>(null);
  const [doctors, setDoctors] = useState<PublicDoctor[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [lastCallDuration, setLastCallDuration] = useState(0);
  const [orbTilt, setOrbTilt] = useState({ rx: 0, ry: 0 });
  const [error, setError] = useState('');
  const ringtoneRef = useRef<CallRingtone | null>(null);
  const connectedAtRef = useRef<number | null>(null);

  const handleOrbPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    setOrbTilt({ rx: Math.max(-9, Math.min(9, -ny * 18)), ry: Math.max(-9, Math.min(9, nx * 18)) });
  }, []);

  const resetOrbTilt = useCallback(() => {
    setOrbTilt({ rx: 0, ry: 0 });
  }, []);

  const audioOutput = useAudioOutputControl();

  // Non-blocking clinic & doctors lookup for the concierge experience
  useEffect(() => {
    const endpoint = token
      ? `/api/public/call/${token}`
      : agentId
        ? `/api/agents/${agentId}`
        : null;
    if (!endpoint) return;
    let cancelled = false;
    fetch(endpoint)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const title = data.clinic?.clinic_name || data.agent?.name;
        if (typeof title === 'string' && title.trim()) {
          setClinicTitle(title.trim());
        }
        if (typeof data.agent?.name === 'string' && data.agent.name.trim()) {
          setAgentName(data.agent.name.trim());
        }
        if (data.clinic && typeof data.clinic === 'object') {
          setClinicInfo({
            clinic_name: data.clinic.clinic_name || title || 'Clinic Reception',
            address: data.clinic.address ?? null,
            phone: data.clinic.phone ?? null,
            opening_hours: data.clinic.opening_hours ?? null,
          });
        }
        if (Array.isArray(data.doctors)) {
          setDoctors(data.doctors);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [agentId, token]);

  useEffect(() => {
    return () => {
      ringtoneRef.current?.dispose();
      ringtoneRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (uiState !== 'connected') return;
    connectedAtRef.current = Date.now();
    setElapsed(0);
    const timer = setInterval(() => {
      if (connectedAtRef.current) {
        setElapsed(Math.floor((Date.now() - connectedAtRef.current) / 1000));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [uiState]);

  const stopRingtone = useCallback((playChime = false) => {
    ringtoneRef.current?.stop({ playChime });
  }, []);

  const handleAgentConnected = useCallback(() => {
    stopRingtone(true);
    setUiState('connected');
    void audioOutput.refreshOutputs();
  }, [audioOutput, stopRingtone]);

  async function startCall() {
    if (uiState === 'connecting' || uiState === 'ringing' || session) return;
    console.log('[voice-call] Starting call — Mode: livekit', {
      agentId: agentId ?? null,
      hasToken: Boolean(token),
    });
    setError('');
    setElapsed(0);
    setUiState('connecting');

    ringtoneRef.current ??= createCallRingtone();
    ringtoneRef.current.start();

    try {
      const endpoint = token ? `/api/public/call/${token}/livekit` : '/api/livekit/token';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(token ? {} : { agent_id: agentId }),
      });
      const isJson = res.headers.get('content-type')?.includes('application/json');
      const data = isJson ? await res.json() : null;
      if (!res.ok) {
        throw new Error(data?.error ?? 'Could not connect to reception. Please try again.');
      }
      if (!data?.serverUrl || !data?.token) {
        throw new Error('Could not start voice session. Please try again.');
      }
      setUiState('ringing');
      setSession({
        serverUrl: data.serverUrl,
        roomName: data.roomName,
        token: data.token,
      });
    } catch (err) {
      stopRingtone(false);
      setUiState('idle');
      setError(err instanceof Error ? err.message : 'Connection failed.');
    }
  }

  const returnToIdle = useCallback(() => {
    stopRingtone(false);
    const wasConnected = connectedAtRef.current !== null;
    const finalSeconds = connectedAtRef.current
      ? Math.max(1, Math.floor((Date.now() - connectedAtRef.current) / 1000))
      : 0;
    connectedAtRef.current = null;
    setSession(null);
    setElapsed(0);
    if (wasConnected) {
      setLastCallDuration(finalSeconds);
      setUiState('ended');
    } else {
      setUiState('idle');
    }
  }, [stopRingtone]);

  const handleRoomError = useCallback(
    (err: Error) => {
      stopRingtone(false);
      connectedAtRef.current = null;
      const msg = err.message || 'Connection failed.';
      if (/permission|notallowed|denied/i.test(msg)) {
        setError('Microphone permission denied. Please allow mic access in your browser and try again.');
      } else {
        setError(msg);
      }
      setSession(null);
      setElapsed(0);
      setUiState('idle');
    },
    [stopRingtone]
  );

  const hasSidePanel = Boolean(
    doctors.length > 0 || clinicInfo?.opening_hours || clinicInfo?.address || clinicInfo?.phone
  );

  if (session) {
    return (
      <LiveKitRoom
        serverUrl={session.serverUrl}
        token={session.token}
        connect={true}
        audio={true}
        video={false}
        options={LIVEKIT_ROOM_OPTIONS}
        onDisconnected={returnToIdle}
        onError={handleRoomError}
        onMediaDeviceFailure={() =>
          handleRoomError(new Error('Microphone permission denied or device unavailable.'))
        }
      >
        <RoomAudioRenderer volume={audioOutput.agentAudioMuted ? 0 : 1} />
        <ActiveRoomView
          clinicTitle={clinicTitle}
          agentName={agentName}
          clinicInfo={clinicInfo}
          doctors={doctors}
          hasSidePanel={hasSidePanel}
          elapsed={elapsed}
          error={error}
          audioOutput={audioOutput}
          onAgentConnected={handleAgentConnected}
          onEndCall={returnToIdle}
        />
      </LiveKitRoom>
    );
  }

  const isConnecting = uiState === 'connecting';
  const isEnded = uiState === 'ended';
  const idlePhase: CloudOrbPhase = isConnecting ? 'connecting' : 'idle';

  return (
    <section
      data-voice-mode="livekit"
      className={`mx-auto w-full text-brand-text ${hasSidePanel ? 'max-w-6xl' : 'max-w-xl'}`}
    >
      <div
        className={
          hasSidePanel
            ? 'grid items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]'
            : 'mx-auto max-w-xl'
        }
      >
        {/* HERO CALL CONSOLE CARD */}
        <div className="clinic-voice-room relative flex min-h-[590px] flex-col items-center justify-between overflow-hidden rounded-[2rem] border border-brand-border/90 bg-gradient-to-b from-brand-surface-raised via-brand-surface to-[#ECE5D3] px-6 pb-8 pt-6 text-center shadow-[0_24px_70px_rgba(38,54,43,0.10)] sm:min-h-[640px] sm:px-9 sm:py-8 lg:sticky lg:top-6">
          {/* Top Status Bar */}
          <div className="relative z-10 flex w-full items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 rounded-full border border-[#7E9B76]/40 bg-[#E6EFE2]/90 px-3 py-1 font-data text-[10px] font-medium uppercase tracking-[0.12em] text-[#2F4D34]">
              <span
                className={`size-1.5 rounded-full bg-[#4A6A52] ${isConnecting ? 'animate-ping' : isEnded ? '' : 'animate-pulse'}`}
              />
              {isConnecting ? 'Dialing Reception' : isEnded ? 'Call Completed' : 'AI Voice Concierge'}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-brand-border/80 bg-brand-surface-raised/85 px-3 py-1 font-data text-[10px] text-brand-muted">
              {isEnded ? (
                <>Duration · {formatDuration(lastCallDuration)}</>
              ) : (
                <>
                  <Sparkles className="size-3 text-[#5B7760]" />
                  HD Voice
                </>
              )}
            </span>
          </div>

          {/* Clinic Heading */}
          <header className="relative z-10 mt-5 space-y-1.5">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-brand-text sm:text-[2rem]">
              {clinicTitle}
            </h1>
            <p className="mx-auto max-w-sm text-xs leading-relaxed text-brand-muted sm:text-sm">
              {isEnded ? (
                <>Thank you for calling {clinicTitle}. Any booked or updated appointments are saved automatically.</>
              ) : (
                <>
                  Tap the green call button to speak naturally with{' '}
                  {agentName ? <span className="font-medium text-brand-text">{agentName}</span> : 'our receptionist'}{' '}
                  for bookings, doctor fees, or rescheduling.
                </>
              )}
            </p>
          </header>

          {/* Interactive 3D Orb Stage */}
          <div className="relative z-10 my-auto flex flex-col items-center py-6">
            <div
              onPointerMove={handleOrbPointerMove}
              onPointerLeave={resetOrbTilt}
              style={{
                transform: `perspective(800px) rotateX(${orbTilt.rx}deg) rotateY(${orbTilt.ry}deg)`,
                transition: 'transform 220ms ease-out',
              }}
              className="call-orb-stage cursor-default"
              data-phase={isEnded ? 'ended' : idlePhase}
            >
              <div className="call-orb-glow" />
              <div className="call-orb-ring" />
              {isConnecting && (
                <>
                  <div className="call-connect-arc call-connect-arc-amber" />
                  <div className="call-ring-ripple call-ring-ripple-amber" />
                </>
              )}
              <CloudOrb
                phase={idlePhase}
                className="relative z-10 size-[204px] ring-4 ring-brand-surface-raised/80 sm:size-[224px]"
              />
            </div>

            {/* Frosted Live Status Pill */}
            <div
              role="status"
              aria-live="polite"
              className="mt-7 inline-flex items-center gap-2.5 rounded-full border border-brand-border/90 bg-brand-surface-raised/90 px-4 py-2 text-xs font-medium text-brand-text shadow-xs backdrop-blur-sm sm:text-sm"
            >
              {isEnded ? (
                <CheckCircle2 className="size-4 text-[#4A6A52]" />
              ) : (
                <VoiceEqualizer phase={idlePhase} />
              )}
              <span>
                {isConnecting
                  ? 'Connecting to reception…'
                  : isEnded
                    ? `Call ended · ${formatDuration(lastCallDuration)}`
                    : 'Ready to take your call'}
              </span>
            </div>

            {error && (
              <p
                role="alert"
                className="mt-4 max-w-sm rounded-2xl border border-red-200 bg-red-50/95 px-4 py-2.5 text-xs text-red-800 shadow-xs"
              >
                {error}
              </p>
            )}
          </div>

          {/* Bottom Controls + Helpful Hints */}
          <div className="relative z-10 flex w-full flex-col items-center gap-5">
            {!isConnecting && (
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {CALLER_HINTS.map((hint) => (
                  <span
                    key={hint}
                    className="rounded-full border border-brand-border/80 bg-brand-surface-raised/80 px-3 py-1 text-[11px] text-brand-muted"
                  >
                    {hint}
                  </span>
                ))}
              </div>
            )}

            {/* Elevated Call Control Dock */}
            <div className="inline-flex items-center justify-center gap-6 rounded-full border border-brand-border/90 bg-brand-surface-raised/90 px-6 py-3 shadow-[0_10px_30px_rgba(22,22,19,0.08)] backdrop-blur-sm sm:gap-8 sm:px-8">
              <div className="flex flex-col items-center gap-1">
                <button
                  type="button"
                  disabled
                  aria-label="Microphone unavailable until call starts"
                  className="flex size-13 items-center justify-center rounded-full border border-brand-border/70 bg-brand-bg/90 text-brand-text/35 sm:size-14"
                >
                  <Mic className="size-5" strokeWidth={1.8} />
                </button>
                <span className="font-data text-[10px] text-brand-muted/70">Mic</span>
              </div>

              <div className="flex flex-col items-center gap-1">
                {isConnecting ? (
                  <button
                    type="button"
                    onClick={returnToIdle}
                    aria-label="Cancel call"
                    className="flex size-16 items-center justify-center rounded-full bg-[#B5422D] text-white shadow-[0_12px_28px_rgba(181,66,45,0.38)] transition-all hover:scale-105 active:scale-95 sm:size-[70px]"
                  >
                    <Loader2 className="size-6 animate-spin" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={startCall}
                    aria-label={isEnded ? 'Start another call' : 'Start call'}
                    className="group relative flex size-16 items-center justify-center rounded-full bg-[#4A6A52] text-white shadow-[0_14px_32px_rgba(74,106,82,0.42)] ring-4 ring-[#7E9B76]/25 transition-all hover:scale-105 hover:bg-[#3f5b46] hover:ring-[#7E9B76]/40 active:scale-95 sm:size-[70px]"
                  >
                    <Phone className="size-6 transition-transform group-hover:-rotate-6" strokeWidth={2} />
                  </button>
                )}
                <span className="font-data text-[10px] font-medium text-brand-text">
                  {isConnecting ? 'Cancel' : isEnded ? 'Call Again' : 'Call Now'}
                </span>
              </div>

              <div className="flex flex-col items-center gap-1">
                <button
                  type="button"
                  onClick={() => void audioOutput.handleSpeakerAction()}
                  aria-label={audioOutput.ariaLabel}
                  aria-pressed={!audioOutput.canSwitchOutput ? audioOutput.agentAudioMuted : undefined}
                  title={audioOutput.ariaLabel}
                  className={`flex size-13 items-center justify-center rounded-full border transition-all hover:scale-105 active:scale-95 sm:size-14 ${
                    !audioOutput.canSwitchOutput && audioOutput.agentAudioMuted
                      ? 'border-brand-text bg-brand-text text-brand-bg'
                      : 'border-brand-border/80 bg-brand-bg text-brand-text hover:bg-[#E7E0CD]'
                  }`}
                >
                  {!audioOutput.canSwitchOutput && audioOutput.agentAudioMuted ? (
                    <VolumeX className="size-5" strokeWidth={1.8} />
                  ) : (
                    <Volume2 className="size-5" strokeWidth={1.8} />
                  )}
                </button>
                <span className="font-data text-[10px] text-brand-muted">
                  {!audioOutput.canSwitchOutput && audioOutput.agentAudioMuted ? 'Muted' : 'Speaker'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* CLINIC INFO & DOCTORS PANEL */}
        {hasSidePanel && (
          <ClinicSidePanel clinic={clinicInfo} doctors={doctors} agentName={agentName} />
        )}
      </div>
    </section>
  );
}

function ActiveRoomView({
  clinicTitle,
  agentName,
  clinicInfo,
  doctors,
  hasSidePanel,
  elapsed,
  error,
  audioOutput,
  onAgentConnected,
  onEndCall,
}: {
  clinicTitle: string;
  agentName: string;
  clinicInfo: ClinicInfo | null;
  doctors: PublicDoctor[];
  hasSidePanel: boolean;
  elapsed: number;
  error: string;
  audioOutput: ReturnType<typeof useAudioOutputControl>;
  onAgentConnected: () => void;
  onEndCall: () => void;
}) {
  const room = useRoomContext();
  const connectionState = useConnectionState();
  const { state, audioTrack, agentTranscriptions } = useVoiceAssistant();
  const { localParticipant, isMicrophoneEnabled, microphoneTrack } = useLocalParticipant();
  const [muted, setMuted] = useState(false);
  const [customerSpeaking, setCustomerSpeaking] = useState(false);
  const [outputNotice, setOutputNotice] = useState('');
  const [showTranscript, setShowTranscript] = useState(false);

  const agentConnectedNotifiedRef = useRef(false);
  const micLevelRef = useRef(0);
  const agentLevelRef = useRef(0);
  const speechHoldRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const localMicTrack = microphoneTrack?.track as LocalAudioTrack | undefined;

  // Real-time Web Audio volume tracking for BOTH caller mic and clinic agent playback
  const agentVolume = useTrackVolume(audioTrack);
  const micVolume = useTrackVolume(localMicTrack);

  const isAgentReady =
    state === 'listening' || state === 'thinking' || state === 'speaking';

  useEffect(() => {
    if (isAgentReady && !agentConnectedNotifiedRef.current) {
      agentConnectedNotifiedRef.current = true;
      onAgentConnected();
    }
  }, [isAgentReady, onAgentConnected]);

  // Smooth customer-speaking indicator (short release hold prevents flicker between words)
  useEffect(() => {
    const activeListening =
      isAgentReady && state === 'listening' && !muted && isMicrophoneEnabled;
    if (!activeListening) {
      if (speechHoldRef.current) {
        clearTimeout(speechHoldRef.current);
        speechHoldRef.current = null;
      }
      setCustomerSpeaking(false);
      return;
    }

    if (micVolume > 0.05) {
      if (speechHoldRef.current) {
        clearTimeout(speechHoldRef.current);
        speechHoldRef.current = null;
      }
      setCustomerSpeaking(true);
    } else if (customerSpeaking && !speechHoldRef.current) {
      speechHoldRef.current = setTimeout(() => {
        speechHoldRef.current = null;
        setCustomerSpeaking(false);
      }, 300);
    }
  }, [customerSpeaking, isAgentReady, isMicrophoneEnabled, micVolume, muted, state]);

  useEffect(() => {
    return () => {
      if (speechHoldRef.current) clearTimeout(speechHoldRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // Feed live levels straight into the orb shader refs (zero React re-renders per WebGL frame)
  micLevelRef.current = !muted && isMicrophoneEnabled ? micVolume : 0;
  agentLevelRef.current = audioOutput.agentAudioMuted ? 0 : agentVolume;

  useEffect(() => {
    if (showTranscript) {
      transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [agentTranscriptions.length, showTranscript]);

  useEffect(() => {
    return () => {
      void room.disconnect();
    };
  }, [room]);

  async function toggleMute() {
    const next = !muted;
    setMuted(next);
    await localParticipant.setMicrophoneEnabled(!next);
  }

  async function handleSpeakerClick() {
    const result = await audioOutput.handleSpeakerAction(async (deviceId) => {
      await room.switchActiveDevice('audiooutput', deviceId);
    });
    if (result.switchedTo) {
      setOutputNotice(`Speaker: ${result.switchedTo}`);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = setTimeout(() => setOutputNotice(''), 2200);
    }
  }

  async function endCall() {
    try {
      await localParticipant.setMicrophoneEnabled(false);
    } catch {
      // Ignore track release errors during disconnect
    }
    await room.disconnect();
    onEndCall();
  }

  const isRinging = !isAgentReady && connectionState === ConnectionState.Connected;
  const isConnecting = !isAgentReady && connectionState !== ConnectionState.Connected;
  const isMutedState = muted || !isMicrophoneEnabled;

  const orbPhase: CloudOrbPhase = isConnecting
    ? 'connecting'
    : isRinging
      ? 'ringing'
      : state === 'speaking'
        ? 'speaking'
        : state === 'thinking'
          ? 'thinking'
          : !isMutedState && customerSpeaking
            ? 'customer-speaking'
            : 'listening';

  const stagePhaseAttr = isMutedState && isAgentReady ? 'muted' : orbPhase;

  const statusText = isConnecting
    ? 'Connecting…'
    : isRinging
      ? 'Ringing reception…'
      : isMutedState
        ? 'Microphone muted'
        : state === 'speaking'
          ? `${agentName || 'Receptionist'} speaking`
          : state === 'thinking'
            ? 'Checking clinic schedule…'
            : customerSpeaking
              ? 'Listening to you…'
              : 'Connected · Go ahead';

  const badgeTone =
    isConnecting || isRinging
      ? 'border-amber-300/80 bg-amber-50/90 text-amber-900'
      : isMutedState
        ? 'border-brand-border bg-brand-bg text-brand-muted'
        : 'border-[#7E9B76]/50 bg-[#E6EFE2]/95 text-[#2F4D34]';

  const latestReply =
    agentTranscriptions.length > 0
      ? agentTranscriptions[agentTranscriptions.length - 1]?.text
      : '';

  return (
    <section
      data-voice-mode="livekit"
      className={`mx-auto w-full text-brand-text ${hasSidePanel ? 'max-w-6xl' : 'max-w-xl'}`}
    >
      <div
        className={
          hasSidePanel
            ? 'grid items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]'
            : 'mx-auto max-w-xl'
        }
      >
        {/* ACTIVE CALL CONSOLE CARD */}
        <div className="clinic-voice-room relative flex min-h-[590px] flex-col items-center justify-between overflow-hidden rounded-[2rem] border border-brand-border/90 bg-gradient-to-b from-brand-surface-raised via-brand-surface to-[#ECE5D3] px-6 pb-8 pt-6 text-center shadow-[0_24px_70px_rgba(38,54,43,0.12)] sm:min-h-[640px] sm:px-9 sm:py-8 lg:sticky lg:top-6">
          {/* Top Call Bar */}
          <div className="relative z-10 flex w-full items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 font-data text-[10px] font-medium uppercase tracking-[0.12em] ${badgeTone}`}
            >
              <span
                className={`size-1.5 rounded-full ${
                  isConnecting || isRinging
                    ? 'animate-ping bg-amber-600'
                    : isMutedState
                      ? 'bg-brand-muted'
                      : 'animate-pulse bg-[#4A6A52]'
                }`}
              />
              {isConnecting ? 'Connecting' : isRinging ? 'Ringing' : 'Live Call'}
            </span>

            <span className="rounded-full border border-brand-border/80 bg-brand-surface-raised/90 px-3 py-1 font-data text-xs font-medium tabular-nums text-brand-text">
              {isAgentReady ? formatDuration(elapsed) : '00:00'}
            </span>
          </div>

          {/* Clinic Heading */}
          <header className="relative z-10 mt-4">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-brand-text sm:text-[1.95rem]">
              {clinicTitle}
            </h1>
            {agentName && (
              <p className="mt-0.5 text-xs text-brand-muted">
                Speaking with <span className="font-medium text-brand-text">{agentName}</span>
              </p>
            )}
          </header>

          {/* Animated Audio-Reactive Orb Stage */}
          <div className="relative z-10 my-auto flex flex-col items-center py-5">
            <div className="call-orb-stage" data-phase={stagePhaseAttr}>
              <div className="call-orb-glow" />
              <div className="call-orb-ring" />
              {(isRinging || isConnecting) && (
                <>
                  <div className="call-connect-arc call-connect-arc-amber" />
                  <div className="call-ring-ripple call-ring-ripple-amber" />
                  <div className="call-ring-ripple call-ring-ripple-amber call-ring-ripple-delay" />
                </>
              )}
              {state === 'thinking' && <div className="call-connect-arc" />}
              {(state === 'speaking' || (!isMutedState && customerSpeaking)) && (
                <>
                  <div className="call-ring-ripple" />
                  <div className="call-ring-ripple call-ring-ripple-delay" />
                </>
              )}
              <CloudOrb
                phase={orbPhase}
                muted={isMutedState}
                micLevelRef={micLevelRef}
                agentLevelRef={agentLevelRef}
                className="relative z-10 size-[204px] ring-4 ring-brand-surface-raised/80 sm:size-[224px]"
              />
            </div>

            {/* Live Equalizer Status Pill */}
            <div
              role="status"
              aria-live="polite"
              className="mt-7 inline-flex items-center gap-3 rounded-full border border-brand-border/90 bg-brand-surface-raised/90 px-4 py-2 text-xs font-medium text-brand-text shadow-xs backdrop-blur-sm sm:text-sm"
            >
              <VoiceEqualizer phase={orbPhase} muted={isMutedState} />
              <span>{statusText}</span>
            </div>

            {/* Real-Time Audio-Reactive Spectrum Bars */}
            <LiveAudioSpectrum
              level={
                state === 'speaking'
                  ? audioOutput.agentAudioMuted
                    ? 0
                    : agentVolume
                  : !isMutedState
                    ? micVolume
                    : 0
              }
              phase={orbPhase}
              muted={isMutedState}
            />

            {/* Subtle Latest Caption Preview when transcript is collapsed */}
            {!showTranscript && latestReply && (
              <p
                dir="auto"
                className="mt-3 line-clamp-2 max-w-md rounded-2xl border border-brand-border/60 bg-brand-surface-raised/70 px-4 py-2 text-xs leading-relaxed text-brand-muted"
              >
                &ldquo;{latestReply}&rdquo;
              </p>
            )}

            {outputNotice && (
              <p className="mt-2 font-data text-[11px] text-brand-muted">{outputNotice}</p>
            )}

            {!audioOutput.canSwitchOutput && audioOutput.agentAudioMuted && (
              <p className="mt-2 text-xs text-amber-800">Receptionist audio is muted</p>
            )}

            {error && (
              <p
                role="alert"
                className="mt-4 max-w-sm rounded-2xl border border-red-200 bg-red-50/95 px-4 py-2.5 text-xs text-red-800"
              >
                {error}
              </p>
            )}
          </div>

          {/* Controls + Live Transcript */}
          <div className="relative z-10 flex w-full flex-col items-center gap-4">
            <div className="inline-flex items-center justify-center gap-6 rounded-full border border-brand-border/90 bg-brand-surface-raised/90 px-6 py-3 shadow-[0_10px_30px_rgba(22,22,19,0.08)] backdrop-blur-sm sm:gap-8 sm:px-8">
              <div className="flex flex-col items-center gap-1">
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMutedState ? 'Unmute microphone' : 'Mute microphone'}
                  aria-pressed={isMutedState}
                  title={isMutedState ? 'Unmute microphone' : 'Mute microphone'}
                  className={`flex size-13 items-center justify-center rounded-full border transition-all hover:scale-105 active:scale-95 sm:size-14 ${
                    isMutedState
                      ? 'border-brand-text bg-brand-text text-brand-bg'
                      : 'border-brand-border/80 bg-brand-bg text-brand-text hover:bg-[#E7E0CD]'
                  }`}
                >
                  {isMutedState ? (
                    <MicOff className="size-5" strokeWidth={1.8} />
                  ) : (
                    <Mic className="size-5" strokeWidth={1.8} />
                  )}
                </button>
                <span className="font-data text-[10px] text-brand-muted">
                  {isMutedState ? 'Muted' : 'Mic'}
                </span>
              </div>

              <div className="flex flex-col items-center gap-1">
                <button
                  type="button"
                  onClick={endCall}
                  aria-label="End call"
                  title="End call"
                  className="flex size-16 items-center justify-center rounded-full bg-[#B5422D] text-white shadow-[0_14px_32px_rgba(181,66,45,0.42)] ring-4 ring-[#B5422D]/20 transition-all hover:scale-105 hover:bg-[#9f3825] active:scale-95 sm:size-[70px]"
                >
                  <PhoneOff className="size-6" strokeWidth={2} />
                </button>
                <span className="font-data text-[10px] font-medium text-[#9f3825]">End Call</span>
              </div>

              <div className="flex flex-col items-center gap-1">
                <button
                  type="button"
                  onClick={handleSpeakerClick}
                  aria-label={audioOutput.ariaLabel}
                  aria-pressed={!audioOutput.canSwitchOutput ? audioOutput.agentAudioMuted : undefined}
                  title={audioOutput.ariaLabel}
                  className={`flex size-13 items-center justify-center rounded-full border transition-all hover:scale-105 active:scale-95 sm:size-14 ${
                    !audioOutput.canSwitchOutput && audioOutput.agentAudioMuted
                      ? 'border-brand-text bg-brand-text text-brand-bg'
                      : 'border-brand-border/80 bg-brand-bg text-brand-text hover:bg-[#E7E0CD]'
                  }`}
                >
                  {!audioOutput.canSwitchOutput && audioOutput.agentAudioMuted ? (
                    <VolumeX className="size-5" strokeWidth={1.8} />
                  ) : (
                    <Volume2 className="size-5" strokeWidth={1.8} />
                  )}
                </button>
                <span className="font-data text-[10px] text-brand-muted">
                  {!audioOutput.canSwitchOutput && audioOutput.agentAudioMuted ? 'Muted' : 'Speaker'}
                </span>
              </div>
            </div>

            <div className="w-full">
              <button
                type="button"
                onClick={() => setShowTranscript((v) => !v)}
                className="mx-auto inline-flex items-center gap-1.5 rounded-full border border-brand-border/80 bg-brand-surface-raised/80 px-3.5 py-1.5 text-xs font-medium text-brand-muted transition-colors hover:border-[#5B7760] hover:text-brand-text"
              >
                <MessageSquareText className="size-3.5 text-[#5B7760]" />
                {showTranscript ? 'Hide transcript' : 'Live transcript'}
                {agentTranscriptions.length > 0 && (
                  <span className="rounded-full bg-[#E6EFE2] px-1.5 py-0.5 font-data text-[10px] text-[#2F4D34]">
                    {agentTranscriptions.length}
                  </span>
                )}
                {showTranscript ? (
                  <ChevronUp className="size-3.5" />
                ) : (
                  <ChevronDown className="size-3.5" />
                )}
              </button>

              {showTranscript && (
                <div className="mt-2.5 max-h-48 space-y-2 overflow-y-auto rounded-2xl border border-brand-border/85 bg-brand-surface-raised/95 p-3.5 text-left shadow-xs">
                  {agentTranscriptions.length === 0 ? (
                    <p className="py-3 text-center text-xs text-brand-muted">
                      Live conversation captions will appear here as the receptionist speaks.
                    </p>
                  ) : (
                    agentTranscriptions.map((item, idx) => (
                      <div
                        key={item.id ?? idx}
                        className="rounded-xl border border-brand-border/60 bg-brand-bg/75 px-3.5 py-2"
                      >
                        <p className="font-data text-[9px] uppercase tracking-wider text-[#4A6A52]">
                          {agentName || 'Receptionist'}
                        </p>
                        <p dir="auto" className="mt-0.5 text-xs leading-relaxed text-brand-text">
                          {item.text}
                        </p>
                      </div>
                    ))
                  )}
                  <div ref={transcriptEndRef} />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* CLINIC INFO & DOCTORS PANEL */}
        {hasSidePanel && (
          <ClinicSidePanel clinic={clinicInfo} doctors={doctors} agentName={agentName} />
        )}
      </div>
    </section>
  );
}
