from __future__ import annotations

from .timeout_settings import get_timeout_seconds


import asyncio
import base64
import binascii
import hashlib
import ipaddress
import json
import logging
import mimetypes
import os
import socket
import tempfile
import time
import wave
from contextlib import asynccontextmanager, suppress
from dataclasses import asdict, replace
from hmac import compare_digest
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import urlparse
from uuid import uuid4

import httpx
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.background import BackgroundTasks
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from .assistant_wake import AssistantWakeSpotter, assistant_keyword_profile
from .audio import AudioTranscoder, subtitle_text
from .all_day_capture import register_all_day_capture
from .audio_stream_events import AudioStreamEventStore
from .config import Settings, load_settings
from .contracts import SpeechSynthesisRequest, TranscriptionRequest, TranscriptionResult
from .extensions import load_provider_extensions
from .events import SpeechEventHub
from .model_discovery import api_index, model_rows, public_capabilities
from .model_sharing import ModelSharingPolicy, request_model_policy, shared_model_rows
from .microphone import MicrophoneBusyError, MicrophoneConfig, MicrophoneService, SpeechInputSource, SpeechUtteranceMetadata
from .persona_voice import (
    persona_speech_defaults_for_role,
    persona_tts_cache_dir,
    resolve_persona_role_dir,
)
from .playback import PlaybackCoordinator
from .peer_compute import selected_remote_transcription
from .providers import ApiAsrProvider, ApiTtsProvider, DashScopeAsrProvider, DashScopeTtsProvider, FasterWhisperProvider, LocalHttpAsrProvider, LocalTtsProvider
from .registry import ProviderRegistry
from .remote_audio import RemoteAudioHub, RemoteAudioServerConfig
from .speech_records import SpeechRecordStore
from .speaker_profiles import (
    SpeakerProfileRegistry,
    SpeakerRegistryConflictError,
    SpeakerRegistryNotFoundError,
    SpeakerRegistryStorageError,
)
from .speaker_recognition import SpeakerRecognitionService
from .tts_audio_store import TtsAudioStoreRegistry
from .windows_audio_session import WindowsAudioSessionKeepalive


_RABILINK_AUDIO_STALE_TIMEOUT_SECONDS = 90.0
_TTS_CLEANUP_RETRY_SECONDS = 60.0


class SpeechBody(BaseModel):
    model: str = "tts-local"
    input: str = Field(min_length=1, max_length=10000)
    voice: str = "default"
    response_format: str = "wav"
    speed: float = Field(default=1.0, ge=0.25, le=4.0)
    provider: str | None = None
    language: str | None = None
    instructions: str | None = Field(default=None, max_length=2000)
    sample_rate: int | None = Field(default=None, ge=8000, le=48000)
    play: bool = False
    session_id: str | None = Field(default=None, max_length=200)
    route_id: str | None = Field(default=None, max_length=200)
    playback_deadline: float | None = Field(default=None, gt=0, allow_inf_nan=False)


class DashScopeBody(BaseModel):
    model: str
    input: dict[str, Any] = Field(default_factory=dict)
    parameters: dict[str, Any] = Field(default_factory=dict)


class SpeakerProfileCreateBody(BaseModel):
    display_name: str
    aliases: list[str] = Field(default_factory=list)


class SpeakerProfileUpdateBody(BaseModel):
    display_name: str | None = None
    aliases: list[str] | None = None


class SpeakerBindingBody(BaseModel):
    session_id: str
    record_id: str
    speaker_label: str
    speaker_id: str


class SpeakerIdentityBody(BaseModel):
    session_id: str
    record_id: str
    speaker_label: str
    speaker_id: str | None = None
    display_name: str | None = None
    aliases: list[str] = Field(default_factory=list)


class AssistantWakeBody(BaseModel):
    aliases: list[Annotated[str, Field(min_length=1, max_length=80)]] = Field(min_length=1, max_length=64)


class AssistantWakeCaptureBody(AssistantWakeBody):
    # Recognize the retired selector so it cannot silently select the local microphone.
    companionClientId: str | None = Field(default=None, max_length=128)


class AssistantRealtimeBody(BaseModel):
    captureId: Annotated[str, Field(pattern="^[a-f0-9]{32}$")]
    enabled: bool


class AssistantResidentBody(BaseModel):
    enabled: bool
    model: str = Field(default="", max_length=200)
    computeDeviceId: str = Field(default="", max_length=200)
    ownerId: str = Field(min_length=1, max_length=200)
    release: bool = False


class PlaybackSettingsBody(BaseModel):
    volume: int = Field(strict=True, ge=0, le=100)


class AudioStreamSelectionBody(BaseModel):
    source: str
    client_id: str | None = None


class RabiLinkAudioStreamBody(BaseModel):
    stream_id: str
    name: str = "RabiLink mobile audio"
    device_kind: str = "mobile"
    device_model: str | None = None
    source_device_id: str | None = None
    route_profile_id: str | None = None
    processingPolicy: Literal["transcribe", "agent"] = "agent"
    captureId: str = Field(default="", max_length=200)
    session_id: str | None = None


class RabiLinkAmbiguousResolutionBody(BaseModel):
    source_device_id: str
    chunk_id: str
    accepted_bytes: int = Field(gt=0)
    sha256: str
    decision: str
    operator: str = "loopback_operator"


class RabiLinkSourceRetirementBody(BaseModel):
    source_device_id: str
    phone_spool_empty: bool
    maximum_phone_retention_elapsed: bool
    operator_confirmation: str


def default_registry(settings: Settings, roles_root: Path | None = None) -> ProviderRegistry:
    persona_roles_root = (roles_root or settings.config_path.parents[2] / "data" / "roles").expanduser().resolve()
    registry = ProviderRegistry(settings.default_tts_provider, settings.default_asr_provider)
    if settings.local_tts.enabled:
        registry.register_tts(LocalTtsProvider(settings.local_tts, registry.worker_supervisor))
    for api_tts in settings.api_tts:
        if api_tts.enabled:
            provider = (
                DashScopeTtsProvider(
                    api_tts,
                    settings.server.temp_dir,
                    roles_root=persona_roles_root,
                )
                if api_tts.protocol == "dashscope"
                else ApiTtsProvider(api_tts, settings.server.temp_dir)
            )
            registry.register_tts(provider)
    if settings.faster_whisper.enabled:
        registry.register_asr(FasterWhisperProvider(settings.faster_whisper))
    for http_asr in settings.http_asr:
        if http_asr.enabled:
            registry.register_asr(LocalHttpAsrProvider(
            http_asr, registry.worker_supervisor, on_capabilities_changed=registry.notify_capabilities_changed,
        ))
    for api_asr in settings.api_asr:
        if api_asr.enabled:
            provider = DashScopeAsrProvider(api_asr) if api_asr.protocol == "dashscope" else ApiAsrProvider(api_asr)
            registry.register_asr(provider)
    load_provider_extensions(registry, settings)
    return registry


def create_app(
    settings: Settings | None = None,
    registry: ProviderRegistry | None = None,
    playback: PlaybackCoordinator | None = None,
    audio_session_keepalive: WindowsAudioSessionKeepalive | None = None,
    roles_root: Path | None = None,
    rabilink_audio_stale_timeout_seconds: float = _RABILINK_AUDIO_STALE_TIMEOUT_SECONDS,
    speaker_recognition: SpeakerRecognitionService | None = None,
) -> FastAPI:
    current = settings or load_settings()
    assistant_audio_token = os.environ.pop("RABISPEECH_ASSISTANT_AUDIO_TOKEN", "")
    capture_only = os.environ.get("RABISPEECH_ASSISTANT_CAPTURE_ONLY") == "1"
    if capture_only:
        if not assistant_audio_token or current.server.host != "127.0.0.1":
            raise RuntimeError("Private assistant capture requires loopback and a launch credential.")
        current = replace(
            current,
            remote_audio=replace(current.remote_audio, enabled=False),
            local_tts=replace(current.local_tts, enabled=False),
            faster_whisper=replace(current.faster_whisper, enabled=False),
            speaker_recognition=replace(current.speaker_recognition, enabled=False),
            http_asr=tuple(item for item in current.http_asr if item.id == "fireredasr2"),
            api_tts=(), api_asr=(), provider_extensions=(),
        )
        roles_root = current.server.temp_dir.parent / "roles"
    persona_roles_root = (roles_root or current.config_path.parents[2] / "data" / "roles").expanduser().resolve()
    rabilink_audio_stale_timeout = get_timeout_seconds("speech.remoteAudio.stale", rabilink_audio_stale_timeout_seconds)
    if rabilink_audio_stale_timeout <= 0:
        raise ValueError("RabiLink audio stale timeout must be greater than zero.")
    persona_cache_dirs = _persona_tts_cache_dirs(persona_roles_root)
    _validate_tts_cache_layout(current.server.tts_audio_dir, persona_roles_root, persona_cache_dirs)
    providers = registry or default_registry(current, persona_roles_root)
    transcoder = AudioTranscoder(current.server.temp_dir, current.server.ffmpeg)
    logger = logging.getLogger("rabispeech")
    event_hub = SpeechEventHub()
    providers.set_capabilities_event_sink(event_hub.publish)
    audio_stream_events = AudioStreamEventStore(current.remote_audio.settings_path.parent / "audio-stream-events")
    remote_audio = RemoteAudioHub(
        RemoteAudioServerConfig(
            enabled=current.remote_audio.enabled,
            host=current.remote_audio.host,
            port=current.remote_audio.port,
            token=current.remote_audio.token,
            settings_path=current.remote_audio.settings_path,
            discovery_port=current.remote_audio.discovery_port,
            discovery_port_end=current.remote_audio.discovery_port_end,
            service_name=socket.gethostname(),
        ),
        local_player=PlaybackCoordinator._default_player,
        local_stopper=PlaybackCoordinator._default_stopper,
        event_sink=event_hub.publish,
        event_store=audio_stream_events,
    )
    playback_queue = playback or PlaybackCoordinator(
        current.server.playback_dir,
        player=remote_audio.play,
        stopper=remote_audio.stop_playback,
        event_sink=event_hub.publish,
    )
    mixer_keepalive = audio_session_keepalive or WindowsAudioSessionKeepalive(logger=logger)
    speaker_profiles = SpeakerProfileRegistry(current.server.records_dir.parent / "speaker-profiles.json")
    speaker_recognizer = speaker_recognition or SpeakerRecognitionService(
        current.speaker_recognition,
        current.server.records_dir.parent / "speaker-embeddings.json",
    )
    records = SpeechRecordStore(current.server.records_dir, speaker_profiles, event_sink=event_hub.publish)
    tts_audio_stores = TtsAudioStoreRegistry(current.server.tts_audio_retention_minutes)
    fallback_tts_audio = tts_audio_stores.get(current.server.tts_audio_dir)
    asr_audio_store = tts_audio_stores.get(current.server.records_dir.parent / "asr-audio")
    for cache_dir in persona_cache_dirs:
        if cache_dir.is_dir():
            tts_audio_stores.get(cache_dir)

    pending_audio_ids: dict[str, str] = {}

    def speaker_model_shared(policy: ModelSharingPolicy | None) -> bool:
        return policy is None or policy.allows("speaker", "speaker", speaker_recognizer.settings.model_id)

    async def microphone_transcriber(audio_path: Path, config: MicrophoneConfig, *, assistant_local=False,
                                     compute_device_id: str | None = None, policy: ModelSharingPolicy | None = None) -> TranscriptionResult:
        record_id = pending_audio_ids.get(str(audio_path)) or f"speech-{uuid4().hex}"
        remote = None
        manager_configured = os.environ.get("RABIROUTE_MANAGER_URL", "").strip() or os.environ.get("GATEWAY_MANAGER_URL", "").strip()
        if not assistant_local and (manager_configured or compute_device_id):
            remote = await selected_remote_transcription(_manager_loopback_url(), audio_path, model=config.asr_model,
                                                         language=config.language, prompt=config.prompt, device_id=compute_device_id)
        result = remote or await _transcribe(
            providers,
            audio_path,
            model="fireredasr2-aed" if assistant_local else config.asr_model,
            provider="fireredasr2" if assistant_local else None,
            language=config.language,
            prompt=config.prompt,
            # Hot-delivery quality decisions require auditable word confidence.
            # Providers without it remain fail-closed and record-only.
            word_timestamps=True,
            policy=policy,
        )
        if speaker_model_shared(policy):
            result = speaker_recognizer.analyze(
                audio_path, result, record_id=record_id, session_id=config.session_id,
                profile_names=speaker_profiles.profile_names(),
            )
        return speaker_profiles.resolve_transcription(
            result,
            session_id=config.session_id,
            record_id=record_id,
        )

    async def microphone_submitter(
        result: TranscriptionResult,
        session_id: str,
        utterance: SpeechUtteranceMetadata,
        input_source: SpeechInputSource,
    ) -> dict[str, object]:
        base = _manager_loopback_url()
        async with httpx.AsyncClient(timeout=get_timeout_seconds("speech.manager.request", 45)) as client:
            response = await client.post(
                f"{base}/api/speech/messages",
                json={
                    "recordId": result.record_id,
                    "text": result.text,
                    "sessionId": session_id,
                    "source": input_source.source,
                    "transport": input_source.transport,
                    "channelType": input_source.channel_type,
                    "messageAdapterType": input_source.message_adapter_type,
                    "routeProfileId": input_source.route_profile_id,
                    **({"processingPolicy": input_source.processing_policy} if input_source.message_adapter_type == "rabilink" else {}),
                    "sourceDeviceId": input_source.device_id,
                    "sourceDeviceName": input_source.device_name,
                    "sourceDeviceKind": input_source.device_kind,
                    "sourceStreamId": input_source.stream_id,
                    "audioFormat": input_source.audio_format,
                    "channels": input_source.channels,
                    "sampleRate": input_source.sample_rate,
                    "recordedAt": utterance.started_at,
                    "startedAt": utterance.started_at,
                    "completedAt": utterance.completed_at,
                    "peak": utterance.peak,
                    "rms": utterance.rms,
                    "provider": result.provider,
                    "model": result.model,
                    "language": result.language,
                    "duration": result.duration,
                    "segments": [asdict(segment) for segment in result.segments],
                },
            )
            try:
                payload = response.json()
            except ValueError:
                payload = {}
            if not isinstance(payload, dict):
                payload = {}
            if response.is_error:
                detail = str(payload.get("message") or f"HTTP {response.status_code}").strip()
                raise RuntimeError(f"RabiRoute speech delivery failed: {detail}")
            data = payload.get("data")
            if not isinstance(data, dict) or data.get("status") not in {"delivered", "recorded"}:
                raise RuntimeError("RabiRoute speech delivery returned no terminal receipt.")
            return {
                "status": data["status"],
                "message_id": str(data.get("messageId") or "").strip(),
                "reason": str(data.get("reason") or "").strip(),
                "detail": str(data.get("detail") or "").strip(),
                "deliveries": data.get("deliveries") if isinstance(data.get("deliveries"), list) else [],
            }

    def publish_microphone_event(event_type: str, payload: object) -> None:
        event_hub.publish(event_type, payload)
        if event_type != "microphone_event" or not isinstance(payload, dict):
            return
        details = payload.get("details")
        safe_details = details if isinstance(details, dict) else {}
        audio_stream_events.append({
            "time": payload.get("time"),
            "direction": "pipeline",
            "stage": payload.get("stage"),
            "kind": payload.get("kind"),
            "level": payload.get("level"),
            "message": payload.get("message"),
            "client_id": remote_audio.selected_client_id,
            "source_device_id": remote_audio.selected_source_device_id,
            "device_model": remote_audio.selected_device_model,
            "record_id": safe_details.get("message_id"),
            "route_id": safe_details.get("route_id"),
            "details": safe_details,
        })

    def persist_asr_record(
        result: TranscriptionResult,
        *,
        source: str,
        audio_path: Path,
        session_id: str | None = None,
        route_id: str | None = None,
        recorded_at: float | None = None,
        record_id: str | None = None,
        input_source: SpeechInputSource | None = None,
        transcription_state: str = "ready",
    ) -> dict[str, object]:
        retained = asr_audio_store.retain(audio_path)
        return records.append_asr(
            result,
            source=source,
            session_id=session_id,
            route_id=route_id,
            recorded_at=recorded_at,
            record_id=record_id,
            audio_file=_asr_audio_record_file(asr_audio_store.relative_path(retained)),
            audio_expires_at=asr_audio_store.expires_at(retained),
            source_device_id=input_source.device_id if input_source else None,
            source_device_name=input_source.device_name if input_source else None,
            source_device_kind=input_source.device_kind if input_source else None,
            source_stream_id=input_source.stream_id if input_source else None,
            message_adapter_type=input_source.message_adapter_type if input_source else None,
            processing_policy=input_source.processing_policy if input_source else "agent",
            capture_id=input_source.capture_id if input_source else "",
            route_profile_id=input_source.route_profile_id if input_source else None,
            transcription_state=transcription_state,
        )

    def record_audio_state(config, started_at, audio_path, input_source, state):
        key = str(audio_path)
        record_id = pending_audio_ids.setdefault(key, f"speech-{uuid4().hex}")
        with wave.open(key, "rb") as audio:
            duration = audio.getnframes() / audio.getframerate()
        persist_asr_record(TranscriptionResult(text="", language=config.language or "", duration=duration, provider="", model=config.asr_model, record_id=record_id),
            source="microphone", audio_path=audio_path, session_id=config.session_id, recorded_at=started_at,
            record_id=record_id, input_source=input_source, transcription_state=state)
        if state == "processing" and input_source.processing_policy == "agent" and input_source.message_adapter_type == "speech":
            event_hub.publish("voice_received", {
                "id": record_id, "time": started_at, "duration": duration,
                "device_id": input_source.device_id, "device_name": input_source.device_name,
            })
        if state != "processing":
            pending_audio_ids.pop(key, None)

    def record_completed_audio(result, config, started_at, audio_path, input_source):
        persist_asr_record(result, source="microphone", audio_path=audio_path, session_id=config.session_id,
            route_id=config.route_id, recorded_at=started_at, record_id=result.record_id, input_source=input_source)
        pending_audio_ids.pop(str(audio_path), None)

    async def record_privately(*_args):
        return {"status": "recorded", "reason": "assistant_local"}

    microphone = MicrophoneService(
        state_path=current.server.temp_dir.parent / "microphone.json",
        temp_dir=current.server.temp_dir,
        transcriber=(lambda audio, config: microphone_transcriber(audio, config, assistant_local=True)) if capture_only else microphone_transcriber,
        submitter=record_privately if capture_only else microphone_submitter,
        assistant_transcriber=lambda audio, config: microphone_transcriber(audio, config, assistant_local=True),
        stream_transcriber=lambda audio, config, policy: microphone_transcriber(audio, config, assistant_local=capture_only, policy=policy),
        background_transcriber=lambda audio, config, device: microphone_transcriber(audio, config, compute_device_id=device),
        playback_active=lambda: bool(playback_queue.snapshot().get("current")),
        stop_playback=lambda: playback_queue.stop(clear_pending=True),
        record_transcription=None if capture_only else record_completed_audio,
        record_audio_state=None if capture_only else record_audio_state,
        remote_audio=None if capture_only else remote_audio,
        event_sink=None if capture_only else publish_microphone_event,
    )
    remote_audio.set_feed(microphone.feed_remote)
    virtual_audio_lock = asyncio.Lock()
    virtual_audio_expiry: dict[str, asyncio.TimerHandle] = {}
    virtual_audio_generation: dict[str, int] = {}
    tts_cleanup_deadline: asyncio.TimerHandle | None = None
    tts_cleanup_task: asyncio.Task[None] | None = None
    tts_cleanup_closed = False
    provider_warmup_gate = asyncio.Event()

    def cancel_virtual_audio_expiry(stream_id: str | None = None) -> None:
        targets = [stream_id] if stream_id else list(virtual_audio_expiry)
        for target in targets:
            virtual_audio_generation[target] = virtual_audio_generation.get(target, 0) + 1
            handle = virtual_audio_expiry.pop(target, None)
            if handle is not None:
                handle.cancel()

    async def expire_virtual_audio_stream(stream_id: str, generation: int) -> None:
        async with virtual_audio_lock:
            if generation != virtual_audio_generation.get(stream_id) or not remote_audio.has_virtual_client(stream_id):
                return
            virtual_audio_expiry.pop(stream_id, None)
            remote_audio.stop_virtual_client(stream_id)
            logger.warning(
                "Stopped stale RabiLink audio stream %s after %.1f seconds without PCM",
                stream_id,
                rabilink_audio_stale_timeout,
            )

    def arm_virtual_audio_expiry(stream_id: str) -> None:
        cancel_virtual_audio_expiry(stream_id)
        generation = virtual_audio_generation.get(stream_id, 0)
        virtual_audio_expiry[stream_id] = asyncio.get_running_loop().call_later(
            rabilink_audio_stale_timeout,
            lambda: asyncio.create_task(
                expire_virtual_audio_stream(stream_id, generation),
                name="rabispeech-rabilink-audio-expiry",
            ),
        )

    def cancel_tts_cleanup_deadline() -> None:
        nonlocal tts_cleanup_deadline
        if tts_cleanup_deadline is not None:
            tts_cleanup_deadline.cancel()
            tts_cleanup_deadline = None

    async def run_tts_cleanup() -> None:
        nonlocal tts_cleanup_task
        retry_at: float | None = None
        try:
            await asyncio.to_thread(tts_audio_stores.cleanup)
        except Exception:
            logger.exception("TTS cache expiry cleanup failed")
            retry_at = time.time() + _TTS_CLEANUP_RETRY_SECONDS
        finally:
            tts_cleanup_task = None
            if not tts_cleanup_closed:
                arm_tts_cleanup_deadline(retry_at)

    def arm_tts_cleanup_deadline(expires_at: float | None = None) -> None:
        nonlocal tts_cleanup_deadline, tts_cleanup_task
        if tts_cleanup_closed:
            return
        try:
            deadline = tts_audio_stores.next_expiry() if expires_at is None else float(expires_at)
        except Exception:
            logger.exception("TTS cache expiry scan failed")
            deadline = time.time() + _TTS_CLEANUP_RETRY_SECONDS
        if deadline is None:
            cancel_tts_cleanup_deadline()
            return
        loop = asyncio.get_running_loop()
        delay = max(0.01, deadline - time.time() + 0.01)
        scheduled_at = loop.time() + delay
        if tts_cleanup_deadline is not None and tts_cleanup_deadline.when() <= scheduled_at:
            return
        cancel_tts_cleanup_deadline()

        def start_cleanup() -> None:
            nonlocal tts_cleanup_deadline, tts_cleanup_task
            tts_cleanup_deadline = None
            if tts_cleanup_closed or tts_cleanup_task is not None:
                return
            tts_cleanup_task = asyncio.create_task(run_tts_cleanup(), name="rabispeech-tts-cache-expiry")

        tts_cleanup_deadline = loop.call_later(delay, start_cleanup)

    def speaker_capability() -> dict[str, object]:
        capability = dict(speaker_profiles.capabilities())
        capability["mode"] = "record_embedding_matching"
        capability["stores_voice_embeddings"] = True
        capability["voiceprint"] = speaker_recognizer.capability()
        return capability

    @asynccontextmanager
    async def lifespan(_api: FastAPI):
        await providers.open()
        if capture_only:
            try:
                yield
            finally:
                try:
                    await microphone.stop(persist=False)
                finally:
                    await providers.close()
            return
        nonlocal tts_cleanup_closed, tts_cleanup_task
        providers.set_capabilities_event_sink(event_hub.publish)
        async def warmup_providers() -> None:
            try:
                await provider_warmup_gate.wait()
                # Let the health response flush before Python/model imports can
                # briefly hold the GIL on a cold Windows filesystem.
                await asyncio.sleep(1.0)
                await providers.warmup()
            except Exception:
                logger.exception("RabiSpeech provider warmup failed; providers remain available for a later request.")

        fallback_warmup = asyncio.get_running_loop().call_later(30.0, provider_warmup_gate.set)
        provider_warmup_task = asyncio.create_task(
            warmup_providers(),
            name="rabispeech-provider-warmup",
        )
        try:
            await remote_audio.start()
            mixer_keepalive.start()
            await microphone.restore()
            tts_cleanup_task = asyncio.create_task(
                run_tts_cleanup(),
                name="rabispeech-tts-cache-initial-cleanup",
            )
            yield
        finally:
            failures: list[BaseException] = []

            async def cleanup(operation):
                try:
                    await operation
                except BaseException as error:
                    failures.append(error)

            tts_cleanup_closed = True
            fallback_warmup.cancel()
            cancel_virtual_audio_expiry()
            cancel_tts_cleanup_deadline()
            if tts_cleanup_task is not None:
                await cleanup(tts_cleanup_task)
            if not provider_warmup_task.done():
                provider_warmup_task.cancel()
            with suppress(asyncio.CancelledError):
                try:
                    await provider_warmup_task
                except Exception as error:
                    failures.append(error)
            await cleanup(close_all_day_capture())
            await cleanup(microphone.stop(persist=False))
            await cleanup(remote_audio.stop())
            await cleanup(providers.close())
            try:
                mixer_keepalive.stop()
            except Exception as error:
                failures.append(error)
            providers.set_capabilities_event_sink(None)
            if failures:
                raise RuntimeError("RabiSpeech shutdown has unconfirmed resources") from failures[0]

    api = FastAPI(
        title="RabiSpeech Local API",
        version="0.1.0",
        description="TTS and ASR provider gateway. Local providers are the default; explicitly configured API providers are optional.",
        lifespan=lifespan,
    )

    close_all_day_capture = register_all_day_capture(api, microphone, _require_loopback)

    @api.get("/health")
    async def health(response: Response) -> dict[str, object]:
        provider_warmup_gate.set()
        response.headers["x-rabispeech-model-sharing"] = "2"
        return {
            "ok": True,
            "service": "RabiSpeech",
        }

    @api.get("/v1/events")
    async def events(request: Request) -> StreamingResponse:
        _require_loopback(request)
        return StreamingResponse(event_hub.stream(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})

    @api.get("/v1/capabilities")
    async def capabilities(request: Request) -> dict[str, object]:
        provider_capabilities = await asyncio.to_thread(providers.capabilities)
        public_providers = public_capabilities(provider_capabilities)
        if request.headers.get("x-rabilink-tunnel-local"):
            rows = shared_model_rows(request, model_rows(provider_capabilities))
            allowed = {(row["capability"], row["provider"], row["model"]) for row in rows}
            for kind in ("tts", "asr"):
                for provider, detail in list(public_providers[kind].items()):
                    if isinstance(detail.get("models"), list):
                        detail["models"] = [model for model in detail["models"] if (kind, provider, model.get("id")) in allowed]
                    if (kind, provider, detail.get("model")) not in allowed:
                        detail.pop("model", None)
                        if public_providers["defaults"].get(kind) == provider:
                            public_providers["defaults"].pop(kind, None)
                    if not any(row[0] == kind and row[1] == provider for row in allowed):
                        del public_providers[kind][provider]
        policy = request_model_policy(request)
        return {
            "object": "rabispeech.capabilities",
            "rabilinkAudioStream": {"version": 1, "processingPolicies": ["transcribe", "agent"], "processingPolicyFrozen": True},
            "providers": public_providers,
            "api": api_index(),
            "relay_safe": _provider_capabilities_are_local(provider_capabilities),
            "streaming": False,
            "microphone": {"running": microphone.snapshot()["running"], "state": microphone.snapshot()["state"], "scope": "loopback-only"},
            "audio_stream": remote_audio.snapshot(),
            "speaker_identity": speaker_capability() if speaker_model_shared(policy) else {"voiceprint": {"enabled": False}},
        }

    @api.get("/v1/models")
    async def models(request: Request) -> dict[str, object]:
        rows = await asyncio.to_thread(lambda: model_rows(providers.capabilities()))
        return {"object": "list", "data": shared_model_rows(request, rows), "api": api_index()}

    @api.get("/v1/models/{model_id:path}")
    async def model_detail(model_id: str, request: Request) -> dict[str, object]:
        normalized = model_id.strip().strip("/").lower()
        rows = await asyncio.to_thread(lambda: model_rows(providers.capabilities()))
        for row in shared_model_rows(request, rows):
            if str(row.get("id") or "").lower() == normalized:
                return row
        raise HTTPException(status_code=404, detail=f"Unknown local model: {model_id}")

    @api.get("/v1/playback/status")
    async def playback_status() -> dict[str, object]:
        return playback_queue.snapshot()

    @api.get("/v1/audio-streams")
    async def audio_streams(request: Request) -> dict[str, object]:
        _require_loopback(request)
        return remote_audio.snapshot()

    @api.get("/v1/audio-streams/events")
    async def audio_stream_event_history(
        request: Request,
        limit: int = 200,
        client_id: str | None = None,
        source_device_id: str | None = None,
        before_sequence: int | None = None,
    ) -> dict[str, object]:
        _require_loopback(request)
        events = await asyncio.to_thread(
            remote_audio.list_events,
            limit=limit,
            client_id=client_id,
            source_device_id=source_device_id,
            before_sequence=before_sequence,
        )
        return {
            "ok": True,
            "events": events,
        }

    @api.post("/v1/audio-streams/token")
    async def audio_stream_token(request: Request) -> dict[str, object]:
        _require_loopback(request)
        if not current.remote_audio.enabled or not current.remote_audio.token:
            raise HTTPException(status_code=409, detail="Remote audio streaming is not enabled.")
        return {"token": current.remote_audio.token}

    @api.put("/v1/audio-streams/selection")
    async def audio_stream_selection(request: Request, body: AudioStreamSelectionBody) -> dict[str, object]:
        _require_loopback(request)
        was_running = bool(microphone.snapshot().get("running")) and not microphone.assistant_background_active()
        if was_running:
            await microphone.stop(persist=False)
        try:
            result = await remote_audio.select(body.source, body.client_id)
            if was_running:
                await microphone.start({}, persist=False)
            return result
        except ValueError as exc:
            if was_running and not microphone.snapshot().get("running"):
                await microphone.start({}, persist=False)
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @api.post("/v1/audio-streams/rabilink/start")
    async def rabilink_audio_stream_start(request: Request, body: RabiLinkAudioStreamBody) -> dict[str, object]:
        _require_loopback(request)
        policy = request_model_policy(request)
        async with virtual_audio_lock:
            was_running = bool(microphone.snapshot().get("running"))
            try:
                remote_audio.start_virtual_client(
                    client_id=body.stream_id,
                    name=body.name,
                    kind=body.device_kind,
                    device_model=body.device_model or "",
                    source_device_id=body.source_device_id or body.session_id or body.stream_id,
                    message_adapter_type="rabilink",
                    route_profile_id=body.route_profile_id or "",
                    processing_policy=body.processingPolicy,
                    capture_id=body.captureId,
                    session_id=body.session_id or "",
                    resume_running=was_running,
                    model_policy=policy,
                )
                if not was_running and remote_audio.source != "unavailable":
                    await microphone.start({}, persist=False)
                arm_virtual_audio_expiry(body.stream_id)
                return remote_audio.snapshot()
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            except Exception:
                if remote_audio.has_virtual_client(body.stream_id):
                    remote_audio.stop_virtual_client(body.stream_id)
                raise

    @api.post("/v1/audio-streams/rabilink/chunk")
    async def rabilink_audio_stream_chunk(request: Request) -> dict[str, object]:
        _require_loopback(request)
        stream_id = str(request.query_params.get("streamId") or "").strip()
        try:
            sequence = int(str(request.query_params.get("sequence") or ""))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="RabiLink audio chunk sequence must be an integer.") from exc
        payload = await request.body()
        chunk_id = str(request.query_params.get("chunkId") or "").strip()
        async with virtual_audio_lock:
            try:
                remote_audio.assert_virtual_policy(stream_id, request.query_params.get("processingPolicy"))
                accepted = remote_audio.feed_virtual_client(
                    stream_id,
                    payload,
                    sequence=sequence,
                    chunk_id=chunk_id or None,
                )
            except ValueError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not accepted:
            raise HTTPException(status_code=409, detail="RabiLink audio stream is not active or capture is not ready.")
        arm_virtual_audio_expiry(stream_id)
        return {
            "ok": True,
            "accepted_bytes": len(payload),
            "sequence": sequence,
            "chunk_id": chunk_id,
            "sha256": hashlib.sha256(payload).hexdigest(),
        }

    @api.post("/v1/audio-streams/rabilink/ambiguous/resolve")
    async def resolve_rabilink_ambiguous_chunk(request: Request, body: RabiLinkAmbiguousResolutionBody) -> dict[str, object]:
        _require_loopback(request)
        async with virtual_audio_lock:
            try:
                return remote_audio.resolve_ambiguous_chunk(
                    body.source_device_id,
                    body.chunk_id,
                    body.accepted_bytes,
                    body.sha256.strip().lower(),
                    body.decision,
                    body.operator,
                )
            except ValueError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc

    @api.get("/v1/audio-streams/rabilink/ledger/tuples")
    async def rabilink_durable_tuple_page(request: Request) -> dict[str, object]:
        _require_loopback(request)
        source_device_id = str(request.query_params.get("sourceDeviceId") or "").strip()
        try:
            after_source_sequence = int(str(request.query_params.get("afterSourceSequence") or "0"))
            limit = int(str(request.query_params.get("limit") or "500"))
            return remote_audio.durable_tuple_page(
                source_device_id,
                after_source_sequence=after_source_sequence,
                limit=limit,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @api.post("/v1/audio-streams/rabilink/sources/retire")
    async def retire_rabilink_source(request: Request, body: RabiLinkSourceRetirementBody) -> dict[str, object]:
        _require_loopback(request)
        async with virtual_audio_lock:
            try:
                return remote_audio.retire_durable_source(
                    body.source_device_id,
                    phone_spool_empty=body.phone_spool_empty,
                    maximum_phone_retention_elapsed=body.maximum_phone_retention_elapsed,
                    operator_confirmation=body.operator_confirmation,
                )
            except ValueError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc

    @api.post("/v1/audio-streams/rabilink/keepalive")
    async def rabilink_audio_stream_keepalive(request: Request) -> dict[str, object]:
        _require_loopback(request)
        stream_id = str(request.query_params.get("streamId") or "").strip()
        async with virtual_audio_lock:
            if not stream_id or not remote_audio.has_virtual_client(stream_id):
                raise HTTPException(status_code=409, detail="RabiLink audio stream is not active.")
            arm_virtual_audio_expiry(stream_id)
        return {"ok": True, "received_bytes": 0}

    @api.post("/v1/audio-streams/rabilink/stop")
    async def rabilink_audio_stream_stop(request: Request, body: RabiLinkAudioStreamBody) -> dict[str, object]:
        _require_loopback(request)
        async with virtual_audio_lock:
            if not remote_audio.has_virtual_client(body.stream_id):
                raise HTTPException(status_code=409, detail="The requested RabiLink audio stream is not active.")
            try:
                remote_audio.assert_virtual_policy(body.stream_id, body.processingPolicy if "processingPolicy" in body.model_fields_set else None)
                cancel_virtual_audio_expiry(body.stream_id)
                remote_audio.stop_virtual_client(body.stream_id)
                return remote_audio.snapshot()
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @api.put("/v1/playback/settings")
    @api.patch("/v1/playback/settings")
    async def playback_settings(
        request: Request,
        body: PlaybackSettingsBody,
    ) -> dict[str, object]:
        _require_loopback(request)
        return playback_queue.set_volume(body.volume)

    @api.post("/v1/playback/audio")
    async def playback_audio(
        file: Annotated[UploadFile, File()],
        model: Annotated[str, Form()] = "remote",
        voice: Annotated[str, Form()] = "default",
        text: Annotated[str, Form()] = "",
    ) -> dict[str, Any]:
        """Queue completed remote WAV in the existing local host FIFO."""
        audio = await file.read(32 * 1024 * 1024 + 1)
        await file.close()
        if not audio or len(audio) > 32 * 1024 * 1024:
            raise HTTPException(413, "Playback WAV exceeds 32 MiB.")
        current.server.temp_dir.mkdir(parents=True, exist_ok=True)
        handle = tempfile.NamedTemporaryFile(prefix="peer-playback-", suffix=".wav", dir=current.server.temp_dir, delete=False)
        source = Path(handle.name)
        try:
            with handle:
                handle.write(audio)
            try:
                with wave.open(str(source), "rb") as wav:
                    if wav.getnchannels() not in (1, 2) or wav.getsampwidth() not in (1, 2, 3, 4) or not 8000 <= wav.getframerate() <= 192000:
                        raise ValueError("Unsupported PCM format.")
            except (wave.Error, EOFError, ValueError) as error:
                raise HTTPException(415, "Expected a completed PCM WAV.") from error
            return playback_queue.enqueue(source, provider="peer", model=model[:200], voice=voice[:200], text=text)
        finally:
            source.unlink(missing_ok=True)

    @api.post("/v1/playback/stop")
    async def playback_stop() -> dict[str, object]:
        return playback_queue.stop(clear_pending=True)

    @api.post("/v1/playback/cancel-session")
    async def playback_cancel_session(request: Request, body: dict[str, Any]) -> dict[str, object]:
        _require_loopback(request)
        if request.headers.get("x-rabilink-tunnel-local"):
            raise HTTPException(403, "Local playback cancellation only")
        try:
            return playback_queue.cancel_session(body.get("sessionId"))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @api.get("/v1/records")
    async def speech_records(
        limit: int = 200,
        kind: str | None = None,
        session_id: str | None = None,
        route_id: str | None = None,
        since: float | None = None,
        until: float | None = None,
        source_device_id: str | None = None,
        before: float | None = None,
    ) -> dict[str, object]:
        rows = await asyncio.to_thread(
            records.list,
            limit=limit,
            kind=kind,
            session_id=session_id,
            route_id=route_id,
            since=since,
            until=until,
            source_device_id=source_device_id,
            before=before,
        )
        return {
            "object": "list",
            "data": rows,
        }

    @api.get("/v1/records/{record_id}")
    async def speech_record_detail(record_id: str, request: Request) -> dict[str, object]:
        _require_loopback(request)
        record = await asyncio.to_thread(records.read, record_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Speech record was not found.")
        return record

    @api.get("/v1/records/{record_id}/audio")
    async def speech_record_audio(record_id: str, request: Request) -> FileResponse:
        _require_loopback(request)
        record = records.read(record_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Speech record was not found.")
        if record.get("kind") != "asr" or not record.get("audio_file"):
            raise HTTPException(status_code=404, detail="This speech record has no retained source audio.")
        expires_at = float(record.get("audio_expires_at") or 0)
        if expires_at and time.time() >= expires_at:
            raise HTTPException(status_code=410, detail="The retained source audio has expired.")
        filename = Path(str(record["audio_file"])).name
        try:
            source_audio = asr_audio_store.resolve(asr_audio_store.root / filename)
        except (FileNotFoundError, ValueError):
            raise HTTPException(status_code=410, detail="The retained source audio is no longer available.")
        return FileResponse(
            source_audio,
            media_type=_audio_media_type(source_audio),
            filename=source_audio.name,
            headers={"Cache-Control": "private, no-store"},
        )

    @api.get("/v1/speaker-profiles")
    async def speaker_profile_list(request: Request, session_id: str | None = None) -> dict[str, object]:
        _require_loopback(request)
        snapshot = await asyncio.to_thread(speaker_profiles.snapshot, session_id=session_id)
        return {
            **snapshot,
            "capability": speaker_capability(),
            "clusters": await asyncio.to_thread(speaker_recognizer.public_clusters),
        }

    @api.post("/v1/speaker-profiles")
    async def speaker_profile_create(request: Request, body: SpeakerProfileCreateBody) -> dict[str, object]:
        _require_loopback(request)
        try:
            return speaker_profiles.create_profile(body.display_name, body.aliases)
        except (ValueError, SpeakerRegistryStorageError) as exc:
            raise _speaker_http_error(exc) from exc

    @api.patch("/v1/speaker-profiles/{speaker_id}")
    async def speaker_profile_update(
        speaker_id: str,
        request: Request,
        body: SpeakerProfileUpdateBody,
    ) -> dict[str, object]:
        _require_loopback(request)
        try:
            return speaker_profiles.update_profile(
                speaker_id,
                display_name=body.display_name,
                aliases=body.aliases,
                aliases_provided="aliases" in body.model_fields_set,
            )
        except (ValueError, SpeakerRegistryNotFoundError, SpeakerRegistryStorageError) as exc:
            raise _speaker_http_error(exc) from exc

    @api.delete("/v1/speaker-profiles/{speaker_id}")
    async def speaker_profile_delete(speaker_id: str, request: Request) -> dict[str, object]:
        _require_loopback(request)
        try:
            result = speaker_profiles.delete_profile(speaker_id)
            result["removed_voice_samples"] = speaker_recognizer.forget_profile(speaker_id)
            return result
        except (ValueError, SpeakerRegistryNotFoundError, SpeakerRegistryStorageError) as exc:
            raise _speaker_http_error(exc) from exc

    @api.put("/v1/speaker-bindings")
    async def speaker_binding_put(request: Request, body: SpeakerBindingBody) -> dict[str, object]:
        _require_loopback(request)
        try:
            binding = speaker_profiles.bind(
                body.session_id,
                body.speaker_label,
                body.speaker_id,
                record_id=body.record_id,
            )
            binding["voice_sample_confirmed"] = speaker_recognizer.confirm(
                body.record_id,
                body.speaker_label,
                body.speaker_id,
            )
            return binding
        except (ValueError, SpeakerRegistryNotFoundError, SpeakerRegistryStorageError) as exc:
            raise _speaker_http_error(exc) from exc

    @api.put("/v1/speaker-identities")
    async def speaker_identity_put(request: Request, body: SpeakerIdentityBody) -> dict[str, object]:
        _require_loopback(request)
        try:
            result = speaker_profiles.identify_and_bind(
                body.session_id,
                body.speaker_label,
                record_id=body.record_id,
                speaker_id=body.speaker_id,
                display_name=body.display_name,
                aliases=body.aliases,
            )
            result["voice_sample_confirmed"] = speaker_recognizer.confirm(
                body.record_id,
                body.speaker_label,
                str(result["profile"]["id"]),
            )
            return result
        except (
            ValueError,
            SpeakerRegistryConflictError,
            SpeakerRegistryNotFoundError,
            SpeakerRegistryStorageError,
        ) as exc:
            raise _speaker_http_error(exc) from exc

    @api.delete("/v1/speaker-bindings")
    async def speaker_binding_delete(
        request: Request,
        session_id: str,
        record_id: str,
        speaker_label: str,
    ) -> dict[str, object]:
        _require_loopback(request)
        try:
            binding = speaker_profiles.unbind(session_id, speaker_label, record_id=record_id)
            binding["voice_sample_unconfirmed"] = speaker_recognizer.unconfirm(record_id, speaker_label)
            return binding
        except (ValueError, SpeakerRegistryNotFoundError, SpeakerRegistryStorageError) as exc:
            raise _speaker_http_error(exc) from exc

    def require_assistant_capture(request: Request, *, retired_source_requested: bool = False) -> None:
        _require_loopback(request)
        supplied = request.headers.get("x-rabispeech-assistant-token", "")
        if (not assistant_audio_token or not assistant_audio_token.isascii() or not supplied.isascii()
                or not compare_digest(supplied, assistant_audio_token)):
            raise HTTPException(status_code=403, detail="ASSISTANT_CAPTURE_ACCESS_DENIED")
        if retired_source_requested:
            raise HTTPException(status_code=409, detail="ASSISTANT_COMPANION_NOT_SELECTED")

    @api.get("/v1/internal/assistant-capture", include_in_schema=False)
    async def assistant_capture(request: Request, capture_id: str | None = None,
                                from_sample: int | None = None) -> StreamingResponse:
        require_assistant_capture(request, retired_source_requested="companion_client_id" in request.query_params)
        try:
            audio = microphone.assistant_audio(capture_id, from_sample)
        except ValueError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        return StreamingResponse(audio.chunks, media_type="application/octet-stream", headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-RabiSpeech-Capture-Id": audio.capture_id,
            "X-RabiSpeech-Start-Sample": str(audio.start_sample),
            "X-RabiSpeech-Sample-Rate": str(audio.sample_rate),
        })

    @api.post("/v1/internal/assistant-realtime", include_in_schema=False)
    async def assistant_realtime(request: Request, body: AssistantRealtimeBody) -> dict[str, bool]:
        require_assistant_capture(request)
        try:
            microphone.set_assistant_realtime(body.captureId, body.enabled)
        except ValueError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        return {"enabled": body.enabled}

    @api.post("/v1/internal/assistant-resident", include_in_schema=False)
    async def assistant_resident(request: Request, body: AssistantResidentBody) -> dict[str, object]:
        require_assistant_capture(request)
        try:
            snapshot = await microphone.configure_assistant(body.enabled, body.model, body.computeDeviceId,
                                                           body.ownerId, release=body.release)
            return {"running": snapshot["running"]}
        except (ValueError, RuntimeError) as error:
            raise HTTPException(status_code=409, detail=str(error)) from error

    @api.post("/v1/internal/assistant-transcribe", include_in_schema=False)
    async def assistant_transcribe(request: Request) -> dict[str, object]:
        require_assistant_capture(request)
        if request.headers.get("content-type") != "audio/wav":
            raise HTTPException(status_code=415, detail="ASSISTANT_LOCAL_WAV_REQUIRED")
        maximum = min(current.server.max_upload_bytes, 44 + 35 * 16000 * 2)
        payload = bytearray()
        async for chunk in request.stream():
            if len(chunk) > maximum - len(payload):
                raise HTTPException(status_code=413, detail="ASSISTANT_LOCAL_AUDIO_TOO_LARGE")
            payload.extend(chunk)
        if len(payload) <= 44:
            raise HTTPException(status_code=422, detail="ASSISTANT_LOCAL_AUDIO_EMPTY")
        path = _store_bytes(payload, ".wav", current)
        try:
            try:
                with wave.open(str(path), "rb") as source:
                    if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, 16000):
                        raise HTTPException(status_code=422, detail="ASSISTANT_LOCAL_WAV_INVALID")
                    frames = source.getnframes()
                    if not frames or frames > 35 * 16000 or len(source.readframes(frames)) != frames * 2:
                        raise HTTPException(status_code=422, detail="ASSISTANT_LOCAL_WAV_INVALID")
            except (wave.Error, EOFError) as error:
                raise HTTPException(status_code=422, detail="ASSISTANT_LOCAL_WAV_INVALID") from error
            try:
                result = await _transcribe(
                    providers, path, model="fireredasr2-aed", provider="fireredasr2",
                    language=microphone.config.language, prompt=microphone.config.prompt, word_timestamps=True,
                )
            except (RuntimeError, ValueError, httpx.HTTPError) as error:
                logger.warning("Assistant local transcription failed: %s", type(error).__name__)
                raise HTTPException(status_code=503, detail="ASSISTANT_LOCAL_ASR_UNAVAILABLE") from error
            return {
                "text": result.text, "language": result.language, "provider": result.provider,
                "model": result.model, "segments": [asdict(segment) for segment in result.segments],
                "additions": result.recognition_metadata(),
            }
        finally:
            path.unlink(missing_ok=True)

    wake_listener = asyncio.Lock()

    @api.post("/v1/internal/assistant-keywords", include_in_schema=False)
    async def assistant_keywords(request: Request, body: AssistantWakeBody) -> dict[str, str]:
        require_assistant_capture(request)
        directory = current.assistant_wake_model_dir
        if directory is None:
            raise HTTPException(status_code=503, detail="ASSISTANT_WAKE_MODEL_MISSING")
        try:
            return await asyncio.to_thread(assistant_keyword_profile, directory, body.aliases)
        except ValueError as error:
            code = str(error).split(":", 1)[0]
            safe_code = code if code in {"ASSISTANT_WAKE_ALIAS_UNSUPPORTED", "ASSISTANT_WAKE_ALIAS_AMBIGUOUS"} else "ASSISTANT_WAKE_ALIAS_INVALID"
            raise HTTPException(status_code=422, detail=safe_code) from error
        except (OSError, RuntimeError, ImportError) as error:
            raise HTTPException(status_code=503, detail="ASSISTANT_WAKE_KEYWORDS_UNAVAILABLE") from error

    @api.post("/v1/internal/assistant-wake", include_in_schema=False)
    async def assistant_wake(request: Request, body: AssistantWakeCaptureBody) -> StreamingResponse:
        require_assistant_capture(request, retired_source_requested=body.companionClientId is not None)
        directory = current.assistant_wake_model_dir
        if directory is None:
            raise HTTPException(status_code=503, detail="ASSISTANT_WAKE_MODEL_MISSING")
        if wake_listener.locked():
            raise HTTPException(status_code=409, detail="ASSISTANT_WAKE_ALREADY_LISTENING")
        await wake_listener.acquire()
        try:
            sample_rate = 16000 if capture_only else microphone.config.sample_rate
            spotter = await asyncio.to_thread(AssistantWakeSpotter, directory, body.aliases, sample_rate)
            if capture_only:
                await microphone.start({"sample_rate": sample_rate}, persist=False)
            audio = microphone.assistant_audio(None, None)
            if audio.sample_rate != sample_rate:
                raise ValueError("ASSISTANT_WAKE_MICROPHONE_CHANGED")
        except BaseException as error:
            try:
                if capture_only:
                    await microphone.stop(persist=False)
            finally:
                wake_listener.release()
            if isinstance(error, (ValueError, MicrophoneBusyError)):
                raise HTTPException(status_code=409, detail=str(error)) from error
            if isinstance(error, (RuntimeError, ImportError)):
                detail = str(error) if str(error).startswith("ASSISTANT_WAKE_") else "ASSISTANT_WAKE_UNAVAILABLE"
                raise HTTPException(status_code=503, detail=detail) from error
            raise

        release_task: asyncio.Task | None = None

        async def release_wake():
            try:
                try:
                    await audio.chunks.aclose()
                finally:
                    if capture_only:
                        await microphone.stop(persist=False)
            finally:
                wake_listener.release()

        def start_release():
            nonlocal release_task
            if release_task is None:
                release_task = asyncio.create_task(release_wake())
            return release_task

        # Covers a transport that closes before entering the response generator.
        pending = asyncio.get_running_loop().call_later(5, start_release)

        async def wake_events():
            if release_task is not None:
                return
            pending.cancel()
            try:
                yield json.dumps({"type": "ready", "captureId": audio.capture_id, "sampleRate": audio.sample_rate}) + "\n"
                async for pcm in audio.chunks:
                    hit = await asyncio.to_thread(spotter.feed, pcm, microphone.assistant_wake_threshold())
                    if hit is not None:
                        keyword_start = audio.start_sample + hit.keyword_start_sample
                        background = microphone.recent_assistant_speech(audio.capture_id, audio.time_at(keyword_start))
                        yield json.dumps({
                            "type": "wake", "captureId": audio.capture_id, "sampleRate": audio.sample_rate,
                            "aliasIndex": hit.alias_index, "utteranceStartSample": audio.start_sample + hit.utterance_start_sample,
                            "observedThroughSample": audio.start_sample + hit.observed_through_sample,
                            "keywordStartSample": keyword_start,
                            "replayFromSample": audio.start_sample + hit.replay_from_sample,
                            "recentSpeech": background,
                        }, ensure_ascii=False) + "\n"
            finally:
                await asyncio.shield(start_release())

        return StreamingResponse(wake_events(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})

    @api.get("/v1/microphone/status")
    async def microphone_status() -> dict[str, object]:
        return microphone.snapshot()

    @api.get("/v1/microphone/devices")
    async def microphone_devices() -> dict[str, object]:
        try:
            devices = await asyncio.to_thread(microphone.devices)
            return {"object": "list", "data": devices}
        except Exception as exc:
            raise HTTPException(status_code=503, detail=f"Microphone device scan failed: {exc}") from exc

    @api.post("/v1/microphone/start")
    async def microphone_start(body: dict[str, Any] | None = None) -> dict[str, object]:
        try:
            return await microphone.start(body or {})
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @api.put("/v1/microphone/settings")
    async def microphone_settings(request: Request, body: dict[str, Any] | None = None) -> dict[str, object]:
        _require_loopback(request)
        try:
            return await microphone.update_settings(body or {})
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @api.post("/v1/microphone/stop")
    async def microphone_stop() -> dict[str, object]:
        return await microphone.stop()

    async def synthesize(body: SpeechBody, background_tasks: BackgroundTasks, policy: ModelSharingPolicy | None = None) -> FileResponse:
        try:
            persona_role_dir = resolve_persona_role_dir(persona_roles_root, body.voice)
            persona_defaults = persona_speech_defaults_for_role(persona_role_dir)
            if persona_defaults:
                body = SpeechBody(**{
                    **body.model_dump(),
                    "model": persona_defaults.get("model") or body.model,
                    "language": persona_defaults.get("language") or body.language,
                    "instructions": persona_defaults.get("instructions") or body.instructions,
                    "speed": persona_defaults.get("speed") or body.speed,
                })
            provider, selection = providers.tts(body.provider, body.model)
            if policy is not None:
                policy.check("tts", provider, selection)
            artifact = await providers.run_with_capability_events(provider, lambda: provider.synthesize(
                SpeechSynthesisRequest(
                    text=body.input,
                    model=selection.model,
                    voice=body.voice,
                    response_format=body.response_format,
                    speed=body.speed,
                    language=body.language,
                    instructions=body.instructions,
                    sample_rate=body.sample_rate,
                )
            ))
            prepared = await transcoder.prepare(artifact, body.response_format, body.sample_rate)
            cache_dir = persona_tts_cache_dir(persona_role_dir)
            selected_tts_audio = tts_audio_stores.get(cache_dir) if cache_dir is not None else fallback_tts_audio
            retained = selected_tts_audio.retain(prepared.path)
            arm_tts_cleanup_deadline(selected_tts_audio.expires_at(retained))
        except HTTPException:
            raise
        except KeyError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("TTS request failed")
            raise HTTPException(status_code=502, detail=f"TTS failed ({type(exc).__name__}). Check RabiSpeech logs.") from exc
        playback_job: dict[str, object] | None = None
        if body.play:
            try:
                playback_job = playback_queue.enqueue(
                    artifact.path,
                    provider=artifact.provider,
                    model=artifact.model,
                    voice=body.voice,
                    session_id=body.session_id,
                    route_id=body.route_id,
                    deadline=body.playback_deadline,
                    text=body.input,
                )
            except Exception as exc:
                logger.exception("Playback enqueue failed")
                raise HTTPException(status_code=502, detail=f"Playback failed ({type(exc).__name__}). Check RabiSpeech logs.") from exc
        try:
            records.append_tts(
                text=body.input,
                provider=artifact.provider,
                model=artifact.model,
                voice=body.voice,
                session_id=body.session_id,
                route_id=body.route_id,
                playback_job_id=str(playback_job["id"]) if playback_job else None,
                playback_status=str(playback_job["status"]) if playback_job else None,
                audio_file=_tts_audio_record_file(
                    persona_role_dir,
                    selected_tts_audio.relative_path(retained),
                ),
                audio_expires_at=selected_tts_audio.expires_at(retained),
            )
        except Exception:
            logger.exception("TTS record persistence failed")
        if artifact.cleanup:
            background_tasks.add_task(artifact.path.unlink, missing_ok=True)
        if prepared.cleanup and prepared.path != artifact.path:
            background_tasks.add_task(prepared.path.unlink, missing_ok=True)
        return FileResponse(
            retained,
            media_type=prepared.media_type,
            filename=f"speech.{body.response_format.lower()}",
            headers={
                "X-RabiSpeech-Provider": prepared.provider,
                "X-RabiSpeech-Model": prepared.model,
                **({"X-RabiSpeech-Playback-Job": str(playback_job["id"])} if playback_job else {}),
            },
        )

    @api.post("/v1/audio/speech")
    async def audio_speech(body: SpeechBody, background_tasks: BackgroundTasks, request: Request) -> FileResponse:
        return await synthesize(body, background_tasks, request_model_policy(request))

    @api.post("/api/v1/services/audio/tts/SpeechSynthesizer")
    async def dashscope_speech(body: DashScopeBody, background_tasks: BackgroundTasks, request: Request) -> FileResponse:
        input_data = body.input
        parameters = body.parameters
        text = str(input_data.get("text") or "").strip()
        if not text:
            raise HTTPException(status_code=422, detail="input.text is required.")
        command = SpeechBody(
            model=body.model,
            input=text,
            voice=str(input_data.get("voice") or parameters.get("voice") or "default"),
            response_format=str(input_data.get("format") or parameters.get("format") or "wav").lower(),
            speed=float(input_data.get("speech_rate") or parameters.get("speech_rate") or 1.0),
            provider=str(parameters.get("provider") or "") or None,
            language=str(input_data.get("language") or parameters.get("language") or "") or None,
            instructions=str(input_data.get("instructions") or parameters.get("instructions") or "") or None,
            sample_rate=int(input_data.get("sample_rate") or parameters.get("sample_rate") or 0) or None,
            play=bool(input_data.get("play") or parameters.get("play")),
            session_id=str(input_data.get("session_id") or parameters.get("session_id") or "") or None,
            route_id=str(input_data.get("route_id") or parameters.get("route_id") or "") or None,
        )
        return await synthesize(command, background_tasks, request_model_policy(request))

    def batch_selection(form: Any, model: str | None, provider: str | None,
                        language: str | None, prompt: str | None) -> tuple[str, str | None, str | None]:
        config = microphone.config
        # Explicit provider selection retains the generic provider-default contract.
        selected = model if "model" in form else ("asr-local" if "provider" in form else config.asr_model)
        if not selected or not selected.strip():
            raise HTTPException(status_code=422, detail="An explicit ASR model cannot be empty.")
        return selected, language if "language" in form else config.language, prompt if "prompt" in form else config.prompt

    @api.post("/v1/archive/transcriptions")
    async def archive_transcriptions(
        request: Request,
        file: Annotated[UploadFile, File()],
        job_key: Annotated[str, Form()],
        model: Annotated[str | None, Form()] = None,
        provider: Annotated[str | None, Form()] = None,
        language: Annotated[str | None, Form()] = None,
        prompt: Annotated[str | None, Form()] = None,
        response_format: Annotated[str, Form()] = "verbose_json",
        timestamp_granularities: Annotated[list[str] | None, Form()] = None,
        speaker_count: Annotated[int | None, Form()] = None,
    ) -> Response:
        _require_loopback(request)
        # Correlation only: the NAS job owner supplies leases and idempotent result commits.
        if not (1 <= len(job_key) <= 128) or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for c in job_key):
            raise HTTPException(status_code=422, detail="Invalid archive job key.")
        if response_format != "verbose_json":
            raise HTTPException(status_code=422, detail="Archive computation requires verbose_json.")
        model, language, prompt = batch_selection(await request.form(), model, provider, language, prompt)
        audio_path = await _store_upload(file, current)
        try:
            result = await _transcribe(providers, audio_path, model=model, provider=provider,
                language=language, prompt=prompt, word_timestamps="word" in (timestamp_granularities or []),
                speaker_count=speaker_count, policy=request_model_policy(request))
            return _transcription_response(result, "verbose_json")
        finally:
            audio_path.unlink(missing_ok=True)

    @api.post("/v1/audio/transcriptions")
    async def audio_transcriptions(
        request: Request,
        file: Annotated[UploadFile, File()],
        background_tasks: BackgroundTasks,
        model: Annotated[str | None, Form()] = None,
        language: Annotated[str | None, Form()] = None,
        prompt: Annotated[str | None, Form()] = None,
        response_format: Annotated[str, Form()] = "json",
        provider: Annotated[str | None, Form()] = None,
        timestamp_granularities: Annotated[list[str] | None, Form()] = None,
        speaker_count: Annotated[int | None, Form()] = None,
        session_id: Annotated[str | None, Form()] = None,
        route_id: Annotated[str | None, Form()] = None,
    ) -> Response:
        model, language, prompt = batch_selection(await request.form(), model, provider, language, prompt)
        policy = request_model_policy(request)
        audio_path = await _store_upload(file, current)
        background_tasks.add_task(audio_path.unlink, missing_ok=True)
        record_id = f"speech-{uuid4().hex}"
        result = await _transcribe(
            providers,
            audio_path,
            model=model,
            provider=provider,
            language=language,
            prompt=prompt,
            word_timestamps="word" in (timestamp_granularities or []),
            speaker_count=speaker_count,
            policy=policy,
        )
        if speaker_model_shared(policy):
            result = speaker_recognizer.analyze(
                audio_path, result, record_id=record_id, session_id=session_id,
                profile_names=speaker_profiles.profile_names(),
            )
        result = speaker_profiles.resolve_transcription(
            result,
            session_id=session_id,
            record_id=record_id,
        )
        try:
            persist_asr_record(
                result,
                source="api",
                audio_path=audio_path,
                session_id=session_id,
                route_id=route_id,
                record_id=record_id,
            )
        except Exception:
            logger.exception("ASR record persistence failed")
        return _transcription_response(result, response_format)

    @api.post("/api/v1/services/audio/asr/transcription")
    async def dashscope_transcription(body: DashScopeBody, background_tasks: BackgroundTasks, request: Request) -> JSONResponse:
        policy = request_model_policy(request)
        payload, suffix = _dashscope_audio(body.input)
        if len(payload) > current.server.max_upload_bytes:
            raise HTTPException(status_code=413, detail="Audio upload is too large.")
        audio_path = _store_bytes(payload, suffix, current)
        background_tasks.add_task(audio_path.unlink, missing_ok=True)
        language_hints = body.parameters.get("language_hints") or []
        language = str(language_hints[0]) if isinstance(language_hints, list) and language_hints else None
        record_id = f"speech-{uuid4().hex}"
        result = await _transcribe(
            providers,
            audio_path,
            model=body.model,
            provider=str(body.parameters.get("provider") or "") or None,
            language=language,
            prompt=str(body.parameters.get("prompt") or "") or None,
            word_timestamps=bool(body.parameters.get("enable_words")),
            speaker_count=int(body.parameters.get("speaker_count")) if body.parameters.get("speaker_count") else None,
            policy=policy,
        )
        session_id = str(body.parameters.get("session_id") or "") or None
        if speaker_model_shared(policy):
            result = speaker_recognizer.analyze(
                audio_path, result, record_id=record_id, session_id=session_id,
                profile_names=speaker_profiles.profile_names(),
            )
        result = speaker_profiles.resolve_transcription(
            result,
            session_id=session_id,
            record_id=record_id,
        )
        try:
            persist_asr_record(
                result,
                source="dashscope-compatible-api",
                audio_path=audio_path,
                session_id=session_id,
                route_id=str(body.parameters.get("route_id") or "") or None,
                record_id=record_id,
            )
        except Exception:
            logger.exception("ASR record persistence failed")
        request_id = str(uuid4())
        return JSONResponse(
            {
                "request_id": request_id,
                "output": {
                    "task_id": request_id,
                    "task_status": "SUCCEEDED",
                    "text": result.text,
                    "results": [{"text": result.text, "language": result.language, "duration": result.duration}],
                },
                "usage": {"duration": result.duration},
            }
        )

    if capture_only:
        allowed = {"/v1/internal/assistant-wake", "/v1/internal/assistant-capture", "/v1/internal/assistant-keywords",
                   "/v1/internal/assistant-realtime", "/v1/internal/assistant-transcribe"}
        api.router.routes[:] = [route for route in api.router.routes if getattr(route, "path", "") in allowed]
    return api


def _provider_capabilities_are_local(capabilities: dict[str, object]) -> bool:
    for kind in ("tts", "asr"):
        providers = capabilities.get(kind)
        if not isinstance(providers, dict):
            continue
        for detail in providers.values():
            if not isinstance(detail, dict) or detail.get("enabled", True) is False:
                continue
            if detail.get("local_only") is False:
                return False
    return True


def _persona_tts_cache_dirs(roles_root: Path) -> list[Path]:
    root = roles_root.expanduser().resolve()
    if not root.is_dir():
        return []
    cache_dirs: list[Path] = []
    for item in root.iterdir():
        if not item.is_dir():
            continue
        role_dir = resolve_persona_role_dir(root, item.name)
        if role_dir is None:
            continue
        cache_dir = persona_tts_cache_dir(role_dir)
        if cache_dir is not None:
            cache_dirs.append(cache_dir)
    return cache_dirs


def _paths_overlap(first: Path, second: Path) -> bool:
    return (
        first == second
        or first.is_relative_to(second)
        or second.is_relative_to(first)
    )


def _validate_tts_cache_layout(fallback_root: Path, roles_root: Path, persona_cache_dirs: list[Path]) -> None:
    fallback = fallback_root.expanduser().resolve()
    roles = roles_root.expanduser().resolve()
    if _paths_overlap(fallback, roles):
        raise ValueError("Fallback TTS cache and persona roles root must not overlap.")
    for cache_dir in persona_cache_dirs:
        cache = cache_dir.expanduser().resolve()
        if not cache.is_relative_to(roles):
            raise ValueError("Persona TTS cache must stay inside the configured roles root.")
        if _paths_overlap(fallback, cache):
            raise ValueError("Fallback and persona TTS caches must not overlap.")


def _tts_audio_record_file(persona_role_dir: Path | None, cache_relative_path: str) -> str:
    prefix = (
        (persona_role_dir.name, "voice", "cache", "tts-audio")
        if persona_role_dir is not None
        else ("output", "tts-audio")
    )
    return (Path(*prefix) / cache_relative_path).as_posix()

def _asr_audio_record_file(cache_relative_path: str) -> str:
    return (Path("output") / "asr-audio" / cache_relative_path).as_posix()


def _audio_media_type(path: Path) -> str:
    guessed, _encoding = mimetypes.guess_type(path.name)
    return guessed if guessed and guessed.startswith("audio/") else "application/octet-stream"


def _require_loopback(request: Request) -> None:
    host = (request.client.host if request.client else "").split("%", 1)[0]
    if host == "testclient":
        return
    try:
        if ipaddress.ip_address(host).is_loopback:
            return
    except ValueError:
        pass
    raise HTTPException(status_code=403, detail="This RabiSpeech control API is loopback-only.")


def _speaker_http_error(error: Exception) -> HTTPException:
    if isinstance(error, SpeakerRegistryNotFoundError):
        return HTTPException(status_code=404, detail=str(error).strip("'"))
    if isinstance(error, SpeakerRegistryConflictError):
        return HTTPException(status_code=409, detail=str(error))
    if isinstance(error, SpeakerRegistryStorageError):
        return HTTPException(status_code=503, detail=str(error))
    return HTTPException(status_code=422, detail=str(error))


async def _transcribe(
    registry: ProviderRegistry,
    audio_path: Path,
    *,
    model: str,
    provider: str | None,
    language: str | None,
    prompt: str | None,
    word_timestamps: bool,
    speaker_count: int | None = None,
    policy: ModelSharingPolicy | None = None,
) -> TranscriptionResult:
    try:
        selected, selection = registry.asr(provider, model)
        if policy is not None:
            policy.check("asr", selected, selection)
        return await registry.run_with_capability_events(selected, lambda: selected.transcribe(
            TranscriptionRequest(
                audio_path=audio_path,
                model=selection.model,
                language=language,
                prompt=prompt,
                word_timestamps=word_timestamps,
                speaker_count=speaker_count,
            )
        ))
    except HTTPException:
        if policy is not None:
            audio_path.unlink(missing_ok=True)
        raise
    except KeyError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"ASR failed: {exc}") from exc


async def _store_upload(upload: UploadFile, settings: Settings) -> Path:
    suffix = Path(upload.filename or "audio.wav").suffix.lower()
    allowed = {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".webm", ".mp4", ".aac"}
    if suffix not in allowed:
        suffix = ".audio"
    settings.server.temp_dir.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile(prefix="rabispeech-asr-", suffix=suffix, dir=settings.server.temp_dir, delete=False)
    target = Path(handle.name)
    total = 0
    try:
        while chunk := await upload.read(1024 * 1024):
            total += len(chunk)
            if total > settings.server.max_upload_bytes:
                raise HTTPException(status_code=413, detail="Audio upload is too large.")
            handle.write(chunk)
    except Exception:
        handle.close()
        target.unlink(missing_ok=True)
        raise
    finally:
        handle.close()
        await upload.close()
    if total == 0:
        target.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail="Audio upload is empty.")
    return target


def _store_bytes(payload: bytes, suffix: str, settings: Settings) -> Path:
    settings.server.temp_dir.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile(prefix="rabispeech-asr-", suffix=suffix, dir=settings.server.temp_dir, delete=False)
    handle.write(payload)
    handle.close()
    return Path(handle.name)


def _dashscope_audio(input_data: dict[str, Any]) -> tuple[bytes, str]:
    candidates = [input_data.get("audio"), input_data.get("audio_data"), input_data.get("file_url")]
    messages = input_data.get("messages")
    if isinstance(messages, list):
        candidates.extend(messages)
    data_uri = _find_data_uri(candidates)
    if not data_uri:
        raise HTTPException(
            status_code=422,
            detail="This local-only endpoint requires an audio data URI; public HTTP file URLs are not fetched.",
        )
    header, encoded = data_uri.split(",", 1)
    mime = header[5:].split(";", 1)[0].lower()
    suffix = {"audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/flac": ".flac", "audio/ogg": ".ogg"}.get(mime, ".audio")
    try:
        return base64.b64decode(encoded, validate=True), suffix
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Invalid Base64 audio data URI.") from exc


def _find_data_uri(value: object) -> str:
    if isinstance(value, str):
        return value if value.startswith("data:audio/") and ";base64," in value else ""
    if isinstance(value, list):
        for item in value:
            found = _find_data_uri(item)
            if found:
                return found
    if isinstance(value, dict):
        for item in value.values():
            found = _find_data_uri(item)
            if found:
                return found
    return ""


def _transcription_response(result: TranscriptionResult, response_format: str) -> Response:
    kind = response_format.strip().lower() or "json"
    if kind == "text":
        return PlainTextResponse(result.text)
    if kind in {"srt", "vtt"}:
        return PlainTextResponse(subtitle_text(result.segments, kind), media_type="text/plain; charset=utf-8")
    if kind == "json":
        return JSONResponse({"text": result.text})
    if kind != "verbose_json":
        raise HTTPException(status_code=422, detail=f"Unsupported response_format: {kind}")
    return JSONResponse(
        {
            "task": "transcribe",
            "language": result.language,
            "duration": result.duration,
            "text": result.text,
            "provider": result.provider,
            "model": result.model,
            "segments": [asdict(segment) for segment in result.segments],
            **result.recognition_metadata(),
        }
    )


def _manager_loopback_url() -> str:
    raw = (
        os.environ.get("RABIROUTE_MANAGER_URL", "").strip()
        or os.environ.get("GATEWAY_MANAGER_URL", "").strip()
    ).rstrip("/")
    if not raw:
        raise RuntimeError("RABIROUTE_MANAGER_URL or GATEWAY_MANAGER_URL is required.")
    parsed = urlparse(raw)
    if parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise RuntimeError("RABIROUTE_MANAGER_URL must be an HTTP loopback URL.")
    return raw
