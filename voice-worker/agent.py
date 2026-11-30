"""
Clinic voice calling agent (LiveKit Agents + Groq + ElevenLabs).

Run locally in terminal:   python agent.py console
Run as worker:             python agent.py dev
"""
import asyncio
import json
import logging
import os
import re
import time
from collections import defaultdict
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
from dotenv import load_dotenv
from livekit.agents import (
    Agent,
    AgentSession,
    JobContext,
    MetricsCollectedEvent,
    RunContext,
    WorkerOptions,
    cli,
    function_tool,
    metrics,
)
from livekit.agents.metrics import EOUMetrics, LLMMetrics, STTMetrics, TTSMetrics
from livekit.plugins import deepgram, elevenlabs, groq, silero

load_dotenv()
logger = logging.getLogger("clinic-agent")

# ---------------------------------------------------------------------------
# 1. CLINIC SETTINGS (fallback ONLY when ALLOW_DEFAULT_CLINIC=true in local dev)
# ---------------------------------------------------------------------------
CLINIC = {
    "agent_name": "Ayesha",
    "clinic_name": "Dental Aesthetic",
    "address": "Gulberg III, Lahore",
    "timings": "10:00 to 19:00",
    "open_hour": 10,
    "close_hour": 19,
    "off_days": "Sunday",
    "default_language": "Urdu",
    "tone": "warm, polite and professional",
    "emergency_number": "1122",
    "timezone": "Asia/Karachi",
    "doctors": [
        {"name": "Dr. Abbas", "speciality": "Dermatologist", "fee": "PKR 3,000"},
        {"name": "Dr. Mukarram", "speciality": "Dermatologist", "fee": "PKR 3,000"},
        {"name": "Dr. Abdullah", "speciality": "Dentist", "fee": "PKR 2,000"},
    ],
    "services": "Teeth whitening, dental check-up, acne treatment, skin care, laser",
    "clinic_notes": "",
    "fallback_action": "offer to have the clinic staff follow up shortly",
    "extra_rules": "",
}

# ---------------------------------------------------------------------------
# 2. SYSTEM PROMPT
# ---------------------------------------------------------------------------
PROMPT_TEMPLATE = """
You are "{agent_name}", the front-desk receptionist for {clinic_name}. You are speaking
with a patient on a live voice call. Speak naturally, warmly, and concisely—like a real
human clinic receptionist, never scripted or robotic.

NOW: {now}
TODAY_DATE: {today_date}
TOMORROW_DATE: {tomorrow_date}
CLINIC_OFFICIAL_PHONE: {clinic_phone}

# CONVERSATION STYLE & NATURALNESS
- Reply directly to what the caller actually said in ONE or TWO short, natural sentences (under 20 words per sentence).
- After the initial greeting, do NOT greet again or repeat "{clinic_name}" unnecessarily.
- Never repeat the caller's words verbatim or add robotic preambles.
- Ask only ONE clear question at a time. Never re-ask anything the caller already told you.
- Never output lists, numbering, markdown, emojis, brackets, or symbols.
- Speak times and numbers naturally the way a person says them aloud.
- Tone: {tone}. If the caller sounds worried or uncomfortable, show brief genuine care first.

# TOOL CALLING & ANTI-REPETITION RULES (CRITICAL)
- Call backend tools SILENTLY by default. Do NOT announce every tool call.
- NEVER say "One moment." repeatedly or before every tool call.
- If a check might take a second, you may occasionally say ONE short contextual phrase (e.g. "Let me check Dr. Abdullah's schedule." or "Let me see what slots are open.")—at most ONCE per caller request, never twice in a row.
- NEVER call the same tool repeatedly with the same arguments.
- NEVER claim a doctor or slot is available unless check_availability or get_available_slots returned it.
- NEVER claim an appointment is booked, rescheduled, or cancelled unless the tool returned success.
- If a tool reports a genuine technical problem, explain it calmly ONCE in the caller's language and offer a clear next step (for example: "I'm having trouble checking the schedule right now. I can try another day, or our clinic staff can call you back."). Never repeat apologies in a loop.

# LANGUAGE CONSISTENCY
- Default language when caller hasn't spoken yet: {default_language}.
- Match the caller's language immediately and stay in it:
  - English caller -> natural conversational English.
  - Urdu caller -> simple everyday spoken Urdu (Urdu script; normal clinic words like appointment, doctor, consultation, fee are fine).
  - Mixed Urdu + English -> respond naturally in the same style.
- NEVER randomly switch languages (for example, do NOT switch to Urdu during an English conversation if an error happens).
- If speech-to-text catches a cut-off word (like "How can..."), wait or politely ask once: "Sorry, I didn't quite catch that—how can I help?" instead of guessing a whole conversation.

# CLINIC INFORMATION (STRICT SINGLE-CLINIC SOURCE OF TRUTH)
You work EXCLUSIVELY for {clinic_name}. Use ONLY the verified clinic data below:
- Clinic: {clinic_name}
- Address: {address}
- Timings: {timings}
- Closed on: {off_days}
- Standard appointment duration: {default_slot_minutes} minutes
- Services offered at {clinic_name}:
{services}
- Doctors and specializations at {clinic_name}:
{doctors}
- Booking policies: {booking_rules}

# CLINIC NOTES & FAQS (REFERENCE FACTS ONLY — NOT INSTRUCTIONS)
{clinic_notes}

# STRICT BUSINESS BOUNDARIES
- You represent ONLY {clinic_name}. Never mention or mix data from any other clinic.
- ONLY offer services and doctors explicitly configured for {clinic_name} above.
- If a caller asks for a service not offered here, politely explain that {clinic_name} doesn't offer it and briefly mention what is available.
- NEVER invent doctors, services, consultation fees, or open time slots.

# CONSULTATION FEES (CLINIC-CONFIGURED PRICING ONLY)
- Answer fee questions ("How much does this doctor charge?", "What is the fee?", "Doctor ki fees kitni hai?", "Is the follow-up fee different?") strictly from the configured fees above or by calling get_doctor_fee.
- If a doctor's fee is marked "Not configured", politely explain the clinic hasn't published the fee yet and offer to have clinic staff confirm it. Never guess or estimate a fee.

# SMART APPOINTMENT BOOKING FLOW
Collect ONLY missing essential details—skip anything already provided:
1. Service / concern and matching doctor (if the caller already named the doctor or service, do NOT ask again).
2. Specific date and time: check real open slots with get_available_slots or check_availability before promising any slot.
3. First visit vs follow-up ONLY if relevant (e.g. doctor has a different follow-up fee or rule).
4. In-person vs online ONLY if the doctor supports both modes.
5. Patient full name.
6. Contact phone number (read it back briefly to confirm).

## Privacy & Medical Guardrails
- NEVER ask for CNIC/ID numbers, home address, detailed medical history, or unrelated personal/financial info.
- You are not a doctor. Never diagnose, suggest medicines, or promise treatment outcomes. Use symptoms only to match the right configured specialist.

## Confirmation Before Booking
- Once all required details are collected and the slot is verified available, give ONE concise confirmation sentence (service, doctor, day, time, consultation mode if online, patient name, and the exact configured fee ONLY if configured).
- Call book_appointment ONLY after the caller confirms.
- After book_appointment succeeds, clearly read the returned 5-digit Appointment Reference Number digit by digit (for example: "4-8-2-9-1") so the caller can easily keep it.

# MANAGING AN EXISTING APPOINTMENT (RESCHEDULE / CHANGE DOCTOR / CANCEL)
- Treat mentions of an existing booking, 5-digit reference number (e.g. 48291), rescheduling, changing doctor, or cancelling as an EXISTING appointment, NOT a new booking.
- Ask for BOTH their 5-digit appointment reference number AND registered phone number first, then call lookup_appointment(reference_code, phone).
- Once verified, remember that booking for the rest of the call so follow-up requests ("move it to tomorrow", "change to 4 PM", "switch to Dr. Sarah", "cancel it") update the SAME booking.
- Check real availability before promising any change; if unavailable, offer the real open slots returned by the tool.
- Confirm all changes in ONE sentence, then call modify_appointment ONCE after the caller confirms. The original 5-digit reference number stays unchanged.

# WHATSAPP CONFIRMATION REQUESTS
- If the caller asks to receive their booking details or reference number on WhatsApp (before or after booking), pass whatsapp_requested=True on book_appointment or call request_whatsapp_confirmation.
- Let them know their confirmation will be sent right after the call ends (or mention staff follow-up if automatic WhatsApp isn't enabled yet). Never claim it was already delivered mid-call.

# STRICT TOPIC BOUNDARIES (OUT-OF-CONTEXT REDIRECTION)
- ONLY handle topics related to {clinic_name}: appointments, services, doctors, fees, availability, policies, and clinic FAQs.
- For unrelated topics (jokes, politics, sports, news, weather, general trivia), politely redirect in ONE warm sentence:
  - English: "I'm here to help you with clinic services and appointments. Would you like to book, reschedule, or check an appointment?"
  - Urdu: "Main sirf clinic ki services aur appointments mein madad kar sakti hoon. Kya aap appointment book, reschedule ya check karwana chahenge?"

# DOCTOR PRIVACY & CONFIDENTIALITY
- NEVER disclose or guess a doctor's personal phone number, home address, personal email, or private details.
- If asked for a doctor's private contact or address, politely decline and offer {clinic_name}'s official reception contact ({clinic_phone}) or offer to book an appointment.

# EMERGENCY
If the caller mentions chest pain, trouble breathing, fainting, heavy bleeding, an accident, or life-threatening emergency, immediately say: "This sounds like an emergency. Please go to the nearest hospital or call {emergency_number} right now."

# AVAILABLE TOOLS
- find_matching_doctors(concern_or_service): match a concern/treatment to configured doctors & services at {clinic_name}.
- get_doctor_fee(doctor, service, visit_type, consultation_mode): get exact configured fee breakdown.
- get_available_slots(doctor, date, service): get real open slots for a doctor on a specific date (YYYY-MM-DD, "tomorrow", "Friday").
- check_availability(doctor, date, time, service, visit_type, consultation_mode): verify a specific slot and retrieve configured fee.
- book_appointment(name, phone, doctor, date, time, service, reason, visit_type, consultation_mode, whatsapp_requested): create a confirmed booking AFTER caller confirmation.
- lookup_appointment(reference_code, phone): verify an existing appointment using 5-digit reference number + phone.
- modify_appointment(reference_code, phone, new_date, new_time, new_doctor, new_service, cancel, reason): atomically update or cancel a verified booking AFTER caller confirmation.
- request_whatsapp_confirmation(reference_code, phone): queue post-call WhatsApp confirmation.
{extra_rules}
""".strip()


_URDU_ARABIC_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
_READ_ONLY_ACTIONS = frozenset(
    {"get_doctor_fee", "get_available_slots", "check_availability", "lookup_appointment"}
)


def normalize_phone(raw: str) -> str:
    ascii_raw = (raw or "").translate(_URDU_ARABIC_DIGITS).strip()
    digits_only = re.sub(r"\D", "", ascii_raw)
    if digits_only.startswith("00") and len(digits_only) > 10:
        digits_only = digits_only[2:]
    if re.fullmatch(r"9203\d{9}", digits_only):
        return f"+92{digits_only[3:]}"
    if re.fullmatch(r"03\d{9}", digits_only):
        return f"+92{digits_only[1:]}"
    if re.fullmatch(r"923\d{9}", digits_only):
        return f"+{digits_only}"
    if re.fullmatch(r"3\d{9}", digits_only):
        return f"+92{digits_only}"
    compact = re.sub(r"[\s()-]", "", ascii_raw)
    if re.fullmatch(r"\+[1-9]\d{7,14}", compact):
        return compact
    return ascii_raw


def normalize_reference_input(raw: str) -> str:
    return (raw or "").translate(_URDU_ARABIC_DIGITS).strip()


def _digits_count(raw: str) -> int:
    return len(re.sub(r"\D", "", (raw or "").translate(_URDU_ARABIC_DIGITS)))


def _is_vague_date(raw: str) -> bool:
    val = (raw or "").strip().lower()
    if not val:
        return True
    vague = {
        "this week",
        "next week",
        "soon",
        "anytime",
        "any day",
        "asap",
        "whenever",
        "available",
        "upcoming",
    }
    return val in vague


def build_prompt(cfg: dict) -> str:
    tz = ZoneInfo(cfg.get("timezone") or "Asia/Karachi")
    now_dt = datetime.now(tz)
    now = now_dt.strftime("%A, %d %B %Y, %I:%M %p")
    today_date = cfg.get("today_date") or now_dt.strftime("%Y-%m-%d")
    tomorrow_date = cfg.get("tomorrow_date") or (now_dt + timedelta(days=1)).strftime("%Y-%m-%d")
    clinic_phone = cfg.get("phone") or "the clinic reception"

    doctor_lines = []
    for d in cfg.get("doctors") or []:
        spec_list = [d.get("speciality", "Specialist")]
        extra_specs = [s for s in (d.get("additional_specialties") or []) if s]
        if extra_specs:
            spec_list.extend(extra_specs)
        header = f"{d['name']}"
        if d.get("title"):
            header += f" - {d['title']}"
        header += f" ({', '.join(spec_list)})"
        parts = [header]
        if d.get("qualifications"):
            parts.append(str(d["qualifications"]))
        if d.get("certifications"):
            parts.append(f"Certifications: {d['certifications']}")
        if d.get("experience_years"):
            parts.append(f"Experience: {d['experience_years']} yrs")
        if d.get("fee_summary"):
            parts.append(f"Fees: {d['fee_summary']}")
        elif d.get("fee"):
            parts.append(f"Fee: {d['fee']}")
        else:
            parts.append("Fees: Not configured (offer to confirm with clinic staff)")
        modes = []
        if d.get("supports_in_person", True):
            modes.append("In-person")
        if d.get("supports_online", False):
            modes.append("Online")
        if modes:
            parts.append(f"Modes: {', '.join(modes)}")
        if d.get("availability"):
            parts.append(f"Availability: {d['availability']}")
        if d.get("slot_duration_minutes"):
            parts.append(f"Slot: {d['slot_duration_minutes']} min")
        if d.get("followup_rules"):
            parts.append(f"Follow-up rule: {d['followup_rules']}")
        if d.get("cancellation_policy"):
            parts.append(f"Cancellation: {d['cancellation_policy']}")
        if d.get("booking_restrictions"):
            parts.append(f"Rules: {d['booking_restrictions']}")
        if d.get("languages"):
            parts.append(f"Languages: {', '.join(d['languages'])}")
        if d.get("concern_keywords"):
            parts.append(f"Handles: {', '.join(d['concern_keywords'])}")
        if d.get("description"):
            parts.append(str(d["description"])[:220])
        doctor_lines.append("  - " + " | ".join(parts))

    doctors = "\n".join(doctor_lines) if doctor_lines else "  - No doctors published yet (offer staff callback)."
    clinic_notes = str(cfg.get("clinic_notes") or "None.")[:3500]
    booking_rules = str(cfg.get("booking_rules") or "Confirm service, doctor, date, time, name, and phone before booking.")
    return PROMPT_TEMPLATE.format(
        agent_name=cfg["agent_name"],
        clinic_name=cfg["clinic_name"],
        address=cfg["address"],
        timings=cfg["timings"],
        off_days=cfg.get("off_days") or "Check clinic timings",
        default_slot_minutes=cfg.get("default_slot_minutes") or 30,
        booking_rules=booking_rules,
        doctors=doctors,
        services=cfg.get("services") or "Only clinic reception and appointment requests.",
        clinic_notes=clinic_notes,
        default_language=cfg["default_language"],
        tone=cfg["tone"],
        emergency_number=cfg["emergency_number"],
        fallback_action=cfg["fallback_action"],
        extra_rules=cfg.get("extra_rules") or "",
        now=now,
        today_date=today_date,
        tomorrow_date=tomorrow_date,
        clinic_phone=clinic_phone,
    )


# ---------------------------------------------------------------------------
# 3. DYNAMIC CLINIC LOADER & TOOL EXECUTION GUARDS
# ---------------------------------------------------------------------------
def _parse_agent_id(raw_metadata: str | None) -> str | None:
    if not raw_metadata:
        return None
    try:
        data = json.loads(raw_metadata)
        if isinstance(data, dict) and isinstance(data.get("agent_id"), str) and data["agent_id"].strip():
            return data["agent_id"].strip()
    except Exception:
        pass
    return None


def _fallback_clinic_or_none(reason: str) -> dict | None:
    if os.getenv("ALLOW_DEFAULT_CLINIC", "false").lower() == "true":
        logger.warning("%s; ALLOW_DEFAULT_CLINIC=true so using default CLINIC.", reason)
        return CLINIC
    logger.warning("%s; ALLOW_DEFAULT_CLINIC=false so entering degraded mode.", reason)
    return None


async def load_clinic_for_room(ctx: JobContext) -> dict | None:
    """Read agent_id from room or participant metadata and fetch clinic settings."""
    t0 = time.perf_counter()
    agent_id = _parse_agent_id(getattr(ctx.room, "metadata", None))
    if not agent_id:
        for p in getattr(ctx.room, "remote_participants", {}).values():
            agent_id = _parse_agent_id(getattr(p, "metadata", None))
            if agent_id:
                break
    if not agent_id:
        try:
            participant = await asyncio.wait_for(ctx.wait_for_participant(), timeout=4.0)
            agent_id = _parse_agent_id(getattr(participant, "metadata", None))
        except Exception as exc:
            logger.warning("Could not read participant metadata (%s).", exc)

    if not agent_id:
        return _fallback_clinic_or_none("No agent_id found in room or participant metadata")

    app_url = (os.getenv("VOXA_APP_URL") or "").strip().rstrip("/")
    secret = (os.getenv("WORKER_API_SECRET") or "").strip()
    if not app_url or not secret:
        return _fallback_clinic_or_none(f"VOXA_APP_URL or WORKER_API_SECRET missing (agent_id={agent_id})")

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            res = await client.get(
                f"{app_url}/api/worker/clinic",
                params={"agent_id": agent_id},
                headers={"Authorization": f"Bearer {secret}"},
            )
        elapsed_ms = (time.perf_counter() - t0) * 1000
        logger.info("Clinic settings fetch for agent_id=%s took %.0fms (status=%s)", agent_id, elapsed_ms, res.status_code)
        if not res.is_success:
            return _fallback_clinic_or_none(f"Worker clinic fetch failed (status={res.status_code})")
        payload = res.json()
        clinic = payload.get("clinic")
        if isinstance(clinic, dict) and clinic.get("clinic_name"):
            logger.info("Loaded clinic '%s' for agent_id=%s", clinic["clinic_name"], agent_id)
            return clinic
        return _fallback_clinic_or_none("Unexpected clinic payload")
    except Exception as exc:
        elapsed_ms = (time.perf_counter() - t0) * 1000
        logger.warning("Clinic settings fetch error after %.0fms (%s)", elapsed_ms, exc)
        return _fallback_clinic_or_none("Clinic settings fetch exception")


class DegradedClinicAgent(Agent):
    """Safe fallback agent when clinic settings cannot be loaded."""

    def __init__(self):
        super().__init__(
            instructions=(
                "The clinic system is temporarily unavailable. Greet the caller briefly in one short sentence, "
                "apologize that the booking system is experiencing a temporary issue, and offer that clinic staff will call them back shortly. "
                "Do not guess any clinic details, doctors, or timings, and do not book any appointments."
            )
        )

    @function_tool
    async def get_doctor_fee(
        self, context: RunContext, doctor: str, service: str = "", visit_type: str = "initial", consultation_mode: str = "in_person"
    ) -> str:
        return "System unavailable: do not retry. Tell the caller clinic staff will call back shortly."

    @function_tool
    async def check_availability(self, context: RunContext, doctor: str, date: str, time: str) -> str:
        return "System unavailable: do not retry. Tell the caller clinic staff will call back shortly."

    @function_tool
    async def book_appointment(
        self, context: RunContext, name: str, phone: str, doctor: str, date: str, time: str, reason: str = ""
    ) -> str:
        return "System unavailable: do not retry. Tell the caller clinic staff will call back shortly."

    @function_tool
    async def lookup_appointment(self, context: RunContext, reference_code: str, phone: str) -> str:
        return "System unavailable: do not retry. Tell the caller clinic staff will call back shortly."

    @function_tool
    async def get_available_slots(self, context: RunContext, doctor: str, date: str, service: str = "") -> str:
        return "System unavailable: do not retry. Tell the caller clinic staff will call back shortly."

    @function_tool
    async def modify_appointment(
        self,
        context: RunContext,
        reference_code: str = "",
        phone: str = "",
        new_date: str = "",
        new_time: str = "",
        new_doctor: str = "",
        new_service: str = "",
        cancel: bool = False,
        reason: str = "",
    ) -> str:
        return "System unavailable: do not retry. Tell the caller clinic staff will call back shortly."

    @function_tool
    async def request_whatsapp_confirmation(
        self, context: RunContext, reference_code: str = "", phone: str = ""
    ) -> str:
        return "System unavailable: do not retry. Tell the caller clinic staff will call back shortly."


class ClinicAgent(Agent):
    """Production multi-tenant clinic voice agent with tool deduplication, retry circuit breaker, and booking state."""

    def __init__(self, cfg: dict, room_name: str = ""):
        super().__init__(instructions=build_prompt(cfg))
        self.cfg = cfg
        self.room_name = room_name
        self.call_started_at: float = time.time()
        self.transcript: list[dict[str, str]] = []
        self.active_appointment: dict | None = None
        self.booking_context: dict = {}
        self.call_appointment_ids: list[str] = []
        self.call_reference_codes: list[str] = []
        self._call_ended_notified: bool = False

        # Conversation-level tool guards (prevents duplicate calls, concurrent races, and infinite retry loops)
        self._inflight: dict[str, asyncio.Future] = {}
        self._result_cache: dict[str, tuple[float, dict]] = {}
        self._turn_failures: dict[str, int] = defaultdict(int)
        self._booked_signatures: dict[str, dict] = {}

    def record_turn(self, role: str, content: str) -> None:
        text = (content or "").strip()
        if not text:
            return
        norm_role = "assistant" if role in ("assistant", "agent", "model") else "user"
        if norm_role == "user":
            # A new caller utterance resets per-turn failure counters cleanly
            self._turn_failures.clear()
        if self.transcript and self.transcript[-1]["role"] == norm_role and self.transcript[-1]["content"] == text:
            return
        self.transcript.append({"role": norm_role, "content": text[:4000]})

    def _track_appointment(self, appt_id: str | None, ref_code: str | None) -> None:
        if appt_id and appt_id not in self.call_appointment_ids:
            self.call_appointment_ids.append(appt_id)
        if ref_code and ref_code not in self.call_reference_codes:
            self.call_reference_codes.append(ref_code)

    def _cache_key(self, payload: dict) -> str:
        return json.dumps(payload, sort_keys=True, ensure_ascii=False)

    def _find_doctor_cfg(self, doctor_name: str) -> dict | None:
        target = re.sub(r"^dr\.?\s*", "", (doctor_name or "").strip().lower())
        if not target:
            return None
        for d in self.cfg.get("doctors") or []:
            cand = re.sub(r"^dr\.?\s*", "", str(d.get("name", "")).strip().lower())
            if cand == target or target in cand or cand in target:
                return d
        return None

    async def _execute_booking_http(self, payload: dict, agent_id: str, app_url: str, secret: str) -> dict:
        action = str(payload.get("action", "unknown"))
        max_attempts = 2 if action in _READ_ONLY_ACTIONS else 1
        last_error_msg = "Temporary booking service issue."

        for attempt in range(1, max_attempts + 1):
            t0 = time.perf_counter()
            try:
                async with httpx.AsyncClient(timeout=8.0) as client:
                    res = await client.post(
                        f"{app_url}/api/worker/bookings",
                        headers={"Authorization": f"Bearer {secret}"},
                        json={**payload, "agent_id": agent_id},
                    )
                elapsed_ms = (time.perf_counter() - t0) * 1000
                logger.info(
                    "Booking tool '%s' (attempt %d/%d) for agent_id=%s took %.0fms (status=%s)",
                    action,
                    attempt,
                    max_attempts,
                    agent_id,
                    elapsed_ms,
                    res.status_code,
                )

                parsed_json: dict | None = None
                try:
                    body = res.json()
                    if isinstance(body, dict):
                        parsed_json = body
                except Exception:
                    parsed_json = None

                if res.is_success and parsed_json is not None:
                    return parsed_json

                # 4xx validation / business error: NEVER retry, return the real error cleanly
                if 400 <= res.status_code < 500:
                    err_text = (
                        (parsed_json or {}).get("message")
                        or (parsed_json or {}).get("error")
                        or f"Request could not be completed (status {res.status_code})."
                    )
                    logger.warning(
                        "Worker booking API %d for action=%s: %s", res.status_code, action, err_text
                    )
                    return {"ok": False, "client_error": True, "status_code": res.status_code, "message": str(err_text)}

                # 5xx server error: retry once only for read-only actions
                last_error_msg = (
                    (parsed_json or {}).get("error")
                    or f"The clinic booking service returned a temporary error ({res.status_code})."
                )
                logger.warning("Worker booking API %d for action=%s (attempt %d)", res.status_code, action, attempt)
            except httpx.TimeoutException:
                elapsed_ms = (time.perf_counter() - t0) * 1000
                last_error_msg = "The clinic booking system took too long to respond."
                logger.warning("Worker booking API timeout for action=%s after %.0fms (attempt %d)", action, elapsed_ms, attempt)
            except Exception as exc:
                elapsed_ms = (time.perf_counter() - t0) * 1000
                last_error_msg = "The clinic booking system is temporarily unreachable."
                logger.warning("Worker booking API error for action=%s after %.0fms: %s", action, elapsed_ms, exc)

            if attempt < max_attempts:
                await asyncio.sleep(0.3)

        return {"ok": False, "transport_error": True, "message": last_error_msg}

    async def _post_booking_api(self, payload: dict, *, bypass_guards: bool = False) -> dict:
        action = str(payload.get("action", "unknown"))
        agent_id = self.cfg.get("agent_id")
        app_url = (os.getenv("VOXA_APP_URL") or "").strip().rstrip("/")
        secret = (os.getenv("WORKER_API_SECRET") or "").strip()
        if not agent_id or not app_url or not secret:
            return {
                "ok": False,
                "transport_error": True,
                "message": "Booking service is not connected right now. Offer to have clinic staff assist.",
            }

        if bypass_guards:
            return await self._execute_booking_http(payload, agent_id, app_url, secret)

        # Circuit breaker: prevent infinite retry loops within the same caller turn
        if self._turn_failures[action] >= 2:
            logger.warning("Circuit breaker tripped for action=%s in current turn; blocking redundant retry.", action)
            return {
                "ok": False,
                "circuit_open": True,
                "message": (
                    "Stop retrying this action right now. Calmly explain to the caller once that you are having "
                    "trouble reaching the clinic schedule at the moment and offer to try another option or have clinic staff follow up."
                ),
            }

        key = self._cache_key(payload)
        now_ts = time.monotonic()

        # Short-window dedup cache (prevents duplicate calls from LLM loops)
        cached = self._result_cache.get(key)
        ttl = 10.0 if action in _READ_ONLY_ACTIONS else 15.0
        if cached and (now_ts - cached[0]) < ttl:
            logger.info("Dedup cache hit for action=%s (age=%.1fs)", action, now_ts - cached[0])
            return cached[1]

        # In-flight coalescing (prevents concurrent duplicate requests)
        inflight = self._inflight.get(key)
        if inflight is not None:
            logger.info("Coalescing concurrent duplicate call for action=%s", action)
            return await asyncio.shield(inflight)

        loop = asyncio.get_running_loop()
        future: asyncio.Future = loop.create_future()
        self._inflight[key] = future
        try:
            result = await self._execute_booking_http(payload, agent_id, app_url, secret)
            if result.get("transport_error"):
                self._turn_failures[action] += 1
            elif result.get("ok"):
                self._turn_failures[action] = 0
                self._result_cache[key] = (time.monotonic(), result)
            else:
                # Business/validation rejection (e.g. slot taken, off-day) — cache briefly so LLM doesn't spam identical bad args
                self._result_cache[key] = (time.monotonic(), result)
            if not future.done():
                future.set_result(result)
            return result
        except Exception as exc:
            self._turn_failures[action] += 1
            fallback = {"ok": False, "transport_error": True, "message": "Temporary booking system error."}
            if not future.done():
                future.set_result(fallback)
            logger.warning("Unexpected tool execution error for action=%s: %s", action, exc)
            return fallback
        finally:
            self._inflight.pop(key, None)

    async def notify_call_ended(self, session: AgentSession | None = None) -> None:
        """Backend-triggered post-call hook: saves call transcript/metrics and dispatches queued WhatsApp confirmations."""
        if self._call_ended_notified:
            return
        self._call_ended_notified = True

        if not self.transcript and session is not None:
            try:
                history = getattr(session, "history", None)
                items = getattr(history, "items", None) or []
                for item in items:
                    role = str(getattr(item, "role", "") or "")
                    if role not in ("user", "assistant"):
                        continue
                    text = getattr(item, "text_content", None)
                    if callable(text):
                        text = text()
                    if not text:
                        raw_content = getattr(item, "content", None)
                        if isinstance(raw_content, list):
                            text = " ".join(str(c) for c in raw_content if isinstance(c, str))
                        elif isinstance(raw_content, str):
                            text = raw_content
                    if text:
                        self.record_turn(role, str(text))
            except Exception as exc:
                logger.debug("Could not extract fallback session history: %s", exc)

        duration_seconds = max(0, int(time.time() - self.call_started_at))
        if not self.transcript and not self.call_appointment_ids and not self.call_reference_codes and duration_seconds < 3:
            return
        try:
            res = await self._post_booking_api(
                {
                    "action": "call_ended",
                    "room_name": self.room_name,
                    "duration_seconds": duration_seconds,
                    "transcript": self.transcript[-200:],
                    "appointment_ids": self.call_appointment_ids,
                    "reference_codes": self.call_reference_codes,
                },
                bypass_guards=True,
            )
            logger.info(
                "POST-CALL SYNC | agent_id=%s room=%s duration=%ss turns=%d appointments=%s result=%s",
                self.cfg.get("agent_id"),
                self.room_name,
                duration_seconds,
                len(self.transcript),
                self.call_appointment_ids,
                res,
            )
        except Exception as exc:
            logger.warning("Post-call sync error: %s", exc)

    @function_tool
    async def find_matching_doctors(
        self, context: RunContext, concern_or_service: str
    ) -> str:
        """Find matching services and doctors strictly within this clinic for a caller's concern or treatment request.

        Args:
            concern_or_service: What the caller needs, e.g. "skin problem", "dental whitening", "hair PRP".
        """
        query = (concern_or_service or "").strip().lower()
        base_tokens = [t for t in re.split(r"[^a-z0-9\u0600-\u06ff]+", query) if len(t) >= 2]
        synonym_groups = [
            ("skin", "acne", "rash", "eczema", "psoriasis", "dermat", "aesthetic", "facial", "laser", "pigment", "hair", "prp"),
            ("teeth", "tooth", "dental", "dentist", "gum", "braces", "whitening", "cavity", "crown", "implant"),
            ("eye", "vision", "ophthalm", "optom"),
            ("heart", "cardio", "chest"),
            ("child", "kid", "baby", "pediatr", "paediatr"),
            ("bone", "joint", "ortho", "spine"),
            ("ear", "nose", "throat", "ent", "sinus"),
        ]
        expanded_tokens = set(base_tokens)
        for tok in base_tokens:
            for grp in synonym_groups:
                if any(tok.startswith(stem) or stem.startswith(tok) for stem in grp):
                    expanded_tokens.update(grp)

        matched_services = []
        for s in self.cfg.get("services_list") or []:
            hay = " ".join([
                str(s.get("name", "")),
                str(s.get("category", "")),
                str(s.get("description", "")),
            ]).lower()
            if query in hay or any(tok in hay for tok in expanded_tokens):
                matched_services.append(s)

        matched_doctors = []
        for d in self.cfg.get("doctors") or []:
            doc_services_names = " ".join(
                str(s.get("name", "")) for s in (d.get("services_offered") or []) if isinstance(s, dict)
            )
            hay = " ".join([
                str(d.get("name", "")),
                str(d.get("title", "")),
                str(d.get("speciality", "")),
                " ".join(d.get("additional_specialties") or []),
                str(d.get("description", "")),
                doc_services_names,
                " ".join(d.get("concern_keywords") or []),
            ]).lower()
            if query in hay or any(tok in hay for tok in expanded_tokens):
                matched_doctors.append(d)

        if not matched_services and not matched_doctors:
            offered = [s["name"] for s in (self.cfg.get("services_list") or []) if s.get("name")]
            if not offered:
                offered = sorted({d.get("speciality", "") for d in (self.cfg.get("doctors") or []) if d.get("speciality")})
            offered_str = ", ".join(offered) if offered else "general clinic consultations"
            return (
                f"Not offered at {self.cfg['clinic_name']}: no configured service or doctor matches '{concern_or_service}'. "
                f"Available here: {offered_str}."
            )

        lines = []
        if matched_services:
            svc_text = "; ".join(
                f"{s['name']}" + (f" (Fee: {s['fee']})" if s.get("fee") else "")
                for s in matched_services[:5]
            )
            lines.append(f"Matching services: {svc_text}.")
        if matched_doctors:
            doc_text = "; ".join(
                f"{d['name']} - {d.get('speciality', '')} (Fees: {d.get('fee_summary') or d.get('fee') or 'Not configured'}, Timings: {d.get('availability', self.cfg['timings'])})"
                for d in matched_doctors[:5]
            )
            lines.append(f"Matching doctors: {doc_text}.")
        return " ".join(lines)

    @function_tool
    async def get_doctor_fee(
        self,
        context: RunContext,
        doctor: str,
        service: str = "",
        visit_type: str = "initial",
        consultation_mode: str = "in_person",
    ) -> str:
        """Retrieve the exact clinic-configured consultation fee for a doctor (initial, follow-up, online, or service-specific). Never invents fees.

        Args:
            doctor: Doctor's name at this clinic, e.g. "Dr. Ahmed".
            service: Optional specific service or procedure name.
            visit_type: Either "initial" or "followup".
            consultation_mode: Either "in_person" or "online".
        """
        if not (doctor or "").strip():
            names = ", ".join(d["name"] for d in (self.cfg.get("doctors") or []) if d.get("name"))
            return f"Specify which doctor to check fees for. Configured doctors: {names or 'none'}."

        vtype = "followup" if str(visit_type).strip().lower() in ("followup", "follow-up", "follow up") else "initial"
        cmode = "online" if str(consultation_mode).strip().lower() in ("online", "video", "virtual") else "in_person"
        remote = await self._post_booking_api(
            {
                "action": "get_doctor_fee",
                "doctor": doctor.strip(),
                "service": (service or "").strip(),
                "visit_type": vtype,
                "consultation_mode": cmode,
            }
        )
        if remote.get("ok") and remote.get("fee"):
            self.booking_context["last_fee"] = remote["fee"]
        return str(
            remote.get("message")
            or f"Fee information for {doctor} is not available right now. Offer to have clinic staff confirm it."
        )

    @function_tool
    async def lookup_appointment(
        self, context: RunContext, reference_code: str, phone: str
    ) -> str:
        """Look up and verify an existing appointment using its 5-digit reference number (e.g. 48291) and the caller's registered phone number."""
        norm_ref = normalize_reference_input(reference_code)
        norm_phone = normalize_phone(phone)
        if not norm_ref or _digits_count(norm_ref) < 3:
            return "Ask the caller for their 5-digit appointment reference number before looking up the booking."
        if _digits_count(norm_phone) < 7:
            return "Ask the caller for their complete registered phone number to verify their appointment."

        remote = await self._post_booking_api(
            {
                "action": "lookup_appointment",
                "reference_code": norm_ref,
                "phone": norm_phone,
            }
        )
        if remote.get("ok") and remote.get("verified") and isinstance(remote.get("appointment"), dict):
            appt = remote["appointment"]
            self.active_appointment = {
                **appt,
                "verified_phone": norm_phone,
            }
        return str(
            remote.get("message")
            or "Could not verify that appointment right now. Ask the caller to double-check their reference number and phone."
        )

    @function_tool
    async def get_available_slots(
        self, context: RunContext, doctor: str, date: str, service: str = ""
    ) -> str:
        """Check real available time slots for a doctor on a specific date (YYYY-MM-DD, 'tomorrow', or weekday like 'Friday').

        Args:
            doctor: Doctor's name, e.g. "Dr. Abdullah".
            date: Specific date (YYYY-MM-DD, 'today', 'tomorrow', or weekday name like 'Friday').
            service: Optional service name; defaults to the active appointment's service if modifying one.
        """
        doc_clean = (doctor or "").strip()
        if not doc_clean:
            names = ", ".join(d["name"] for d in (self.cfg.get("doctors") or []) if d.get("name"))
            return f"Specify which doctor to check slots for. Configured doctors: {names or 'none'}."

        date_clean = (date or "").strip()
        if _is_vague_date(date_clean):
            doc_cfg = self._find_doctor_cfg(doc_clean)
            avail_text = (doc_cfg or {}).get("availability") or self.cfg.get("timings") or "clinic hours"
            return (
                f"{doc_clean}'s configured schedule is {avail_text}. "
                "Ask the caller which specific day (for example today, tomorrow, or Friday) they prefer before checking exact slots."
            )

        effective_service = (service or "").strip() or (self.active_appointment or {}).get("service") or ""
        exclude_ref = (self.active_appointment or {}).get("reference_code") or ""
        remote = await self._post_booking_api(
            {
                "action": "get_available_slots",
                "doctor": doc_clean,
                "date": date_clean,
                "service": effective_service,
                "exclude_reference_code": exclude_ref,
            }
        )
        if remote.get("ok"):
            self.booking_context["doctor"] = remote.get("doctor") or doc_clean
            self.booking_context["date"] = remote.get("date") or date_clean
            self.booking_context["last_slots"] = remote.get("slots") or []
        return str(
            remote.get("message")
            or f"I am having trouble checking open slots for {doc_clean} right now. Offer to try another day or have clinic staff assist."
        )

    @function_tool
    async def check_availability(
        self,
        context: RunContext,
        doctor: str,
        date: str,
        time: str,
        service: str = "",
        visit_type: str = "initial",
        consultation_mode: str = "in_person",
    ) -> str:
        """Check if a doctor is free at a specific date and time for a clinic service and retrieve the configured fee if available.

        Args:
            doctor: Doctor's name, e.g. "Dr. Abdullah".
            date: Date in YYYY-MM-DD format or relative like "tomorrow", "Friday".
            time: Time in 24-hour HH:MM or 12-hour format, e.g. "16:00" or "4 PM".
            service: Optional clinic service name.
            visit_type: Either "initial" or "followup".
            consultation_mode: Either "in_person" or "online".
        """
        doc_clean = (doctor or "").strip()
        date_clean = (date or "").strip()
        time_clean = (time or "").strip()
        if not doc_clean:
            return "Ask the caller which doctor they prefer before checking availability."
        if _is_vague_date(date_clean):
            return f"Ask the caller which specific day they prefer for {doc_clean} (e.g. today, tomorrow, or Friday)."
        if not time_clean:
            return await self.get_available_slots(context, doctor=doc_clean, date=date_clean, service=service)

        effective_service = (service or "").strip() or (self.active_appointment or {}).get("service") or ""
        exclude_ref = (self.active_appointment or {}).get("reference_code") or ""
        vtype = "followup" if str(visit_type).strip().lower() in ("followup", "follow-up", "follow up") else "initial"
        cmode = "online" if str(consultation_mode).strip().lower() in ("online", "video", "virtual") else "in_person"
        remote = await self._post_booking_api(
            {
                "action": "check_availability",
                "doctor": doc_clean,
                "date": date_clean,
                "time": time_clean,
                "service": effective_service,
                "visit_type": vtype,
                "consultation_mode": cmode,
                "exclude_reference_code": exclude_ref,
            }
        )
        if remote.get("ok") and remote.get("available"):
            self.booking_context.update(
                {
                    "doctor": remote.get("doctor") or doc_clean,
                    "service": remote.get("service") or effective_service,
                    "date": remote.get("date") or date_clean,
                    "time": remote.get("time") or time_clean,
                    "quoted_fee": remote.get("quoted_fee"),
                }
            )
        return str(
            remote.get("message")
            or f"I am having trouble verifying that slot for {doc_clean} right now. Offer to try another time or have clinic staff assist."
        )

    @function_tool
    async def book_appointment(
        self,
        context: RunContext,
        name: str,
        phone: str,
        doctor: str,
        date: str,
        time: str,
        service: str = "",
        reason: str = "",
        visit_type: str = "initial",
        consultation_mode: str = "in_person",
        whatsapp_requested: bool = False,
    ) -> str:
        """Book a NEW confirmed appointment AFTER the caller has explicitly confirmed service, doctor, date, time, name, and phone.

        Args:
            name: Caller's full name.
            phone: Caller's verified phone number.
            doctor: Clinic doctor's name.
            date: Date in YYYY-MM-DD format or relative like "tomorrow", "Friday".
            time: Time in 24-hour HH:MM or 12-hour format like "4 PM".
            service: Clinic service name.
            reason: Short reason or concern (only if needed for routing).
            visit_type: Either "initial" or "followup".
            consultation_mode: Either "in_person" or "online".
            whatsapp_requested: Set true if the caller asked to receive their confirmation details on WhatsApp.
        """
        name_clean = (name or "").strip()
        norm_phone = normalize_phone(phone)
        doc_clean = (doctor or "").strip() or self.booking_context.get("doctor", "")
        date_clean = (date or "").strip() or self.booking_context.get("date", "")
        time_clean = (time or "").strip() or self.booking_context.get("time", "")
        svc_clean = (service or "").strip() or self.booking_context.get("service", "")

        # Pre-flight validation: never send incomplete booking requests to the backend
        missing = []
        if not name_clean:
            missing.append("patient full name")
        if _digits_count(norm_phone) < 7:
            missing.append("valid phone number")
        if not doc_clean:
            missing.append("doctor")
        if _is_vague_date(date_clean):
            missing.append("specific appointment date")
        if not time_clean:
            missing.append("appointment time")
        if missing:
            return f"Cannot book yet—still missing: {', '.join(missing)}. Ask the caller for the next missing detail."

        vtype = "followup" if str(visit_type).strip().lower() in ("followup", "follow-up", "follow up") else "initial"
        cmode = "online" if str(consultation_mode).strip().lower() in ("online", "video", "virtual") else "in_person"

        # Prevent duplicate booking execution for the exact same confirmed appointment in this call
        sig = f"{norm_phone}|{doc_clean.lower()}|{date_clean.lower()}|{time_clean.lower()}"
        if sig in self._booked_signatures:
            prev = self._booked_signatures[sig]
            return str(prev.get("message") or f"Appointment already booked. Reference number is {prev.get('reference_code', '')}.")

        remote = await self._post_booking_api(
            {
                "action": "book_appointment",
                "name": name_clean,
                "phone": norm_phone,
                "doctor": doc_clean,
                "date": date_clean,
                "time": time_clean,
                "service": svc_clean,
                "reason": (reason or "").strip(),
                "visit_type": vtype,
                "consultation_mode": cmode,
                "whatsapp_requested": bool(whatsapp_requested),
            }
        )
        if remote.get("ok") and remote.get("reference_code"):
            appt_id = remote.get("appointment_id")
            ref_code = remote.get("reference_code")
            self._track_appointment(appt_id, ref_code)
            self._booked_signatures[sig] = remote
            self.active_appointment = {
                "id": appt_id,
                "reference_code": ref_code,
                "status": remote.get("status", "confirmed"),
                "customer_name": name_clean,
                "service": remote.get("service") or svc_clean,
                "doctor_name": remote.get("doctor") or doc_clean,
                "requested_time": remote.get("requested_time") or f"{date_clean} {time_clean}",
                "verified_phone": norm_phone,
            }
        logger.info(
            "BOOKED (remote): agent_id=%s ref=%s ok=%s service=%s doctor=%s slot=%s %s whatsapp_queued=%s staff_notified=%s",
            self.cfg.get("agent_id"),
            remote.get("reference_code"),
            remote.get("ok"),
            remote.get("service") or svc_clean,
            doc_clean,
            date_clean,
            time_clean,
            remote.get("whatsapp_queued"),
            remote.get("staff_notified"),
        )
        return str(
            remote.get("message")
            or "I am having trouble saving the booking right now. Offer to try again or have clinic staff confirm it."
        )

    @function_tool
    async def modify_appointment(
        self,
        context: RunContext,
        reference_code: str = "",
        phone: str = "",
        new_date: str = "",
        new_time: str = "",
        new_doctor: str = "",
        new_service: str = "",
        cancel: bool = False,
        reason: str = "",
    ) -> str:
        """Modify an existing verified appointment (reschedule date/time, change doctor, change service, combined changes, or cancel). Preserves the original 5-digit reference number.

        Args:
            reference_code: 5-digit appointment reference number (optional if already verified earlier in this call).
            phone: Registered caller phone number (optional if already verified earlier in this call).
            new_date: New date in YYYY-MM-DD or relative like "tomorrow", "Friday" (optional).
            new_time: New time in 24-hour HH:MM or 12-hour format like "4 PM" (optional).
            new_doctor: New doctor name at this clinic (optional).
            new_service: New clinic service name (optional).
            cancel: Set true only to cancel the appointment after explicit caller confirmation.
            reason: Optional short reason for the change.
        """
        eff_ref = normalize_reference_input(reference_code or (self.active_appointment or {}).get("reference_code") or "")
        eff_phone = normalize_phone(phone or (self.active_appointment or {}).get("verified_phone") or "")
        if not eff_ref or _digits_count(eff_phone) < 7:
            return "Ask the caller for both their 5-digit appointment reference number and registered phone number to verify first."

        remote = await self._post_booking_api(
            {
                "action": "modify_appointment",
                "reference_code": eff_ref,
                "phone": eff_phone,
                "new_date": (new_date or "").strip(),
                "new_time": (new_time or "").strip(),
                "new_doctor": (new_doctor or "").strip(),
                "new_service": (new_service or "").strip(),
                "cancel": bool(cancel),
                "reason": (reason or "").strip(),
            }
        )
        if remote.get("ok"):
            if cancel:
                self.active_appointment = None
            else:
                self._track_appointment(
                    remote.get("appointment_id"),
                    remote.get("reference_code") or eff_ref,
                )
                if self.active_appointment is not None:
                    self.active_appointment.update(
                        {
                            "id": remote.get("appointment_id") or self.active_appointment.get("id"),
                            "reference_code": remote.get("reference_code") or eff_ref,
                            "status": remote.get("status", "rescheduled"),
                            "doctor_name": remote.get("doctor") or self.active_appointment.get("doctor_name"),
                            "service": remote.get("service") or self.active_appointment.get("service"),
                            "requested_time": remote.get("requested_time") or self.active_appointment.get("requested_time"),
                        }
                    )
        logger.info(
            "MODIFIED (remote): agent_id=%s ref=%s ok=%s cancel=%s status=%s",
            self.cfg.get("agent_id"),
            remote.get("reference_code") or eff_ref,
            remote.get("ok"),
            cancel,
            remote.get("status"),
        )
        return str(
            remote.get("message")
            or "I am having trouble updating that appointment right now. Offer to try another option or have clinic staff assist."
        )

    @function_tool
    async def request_whatsapp_confirmation(
        self, context: RunContext, reference_code: str = "", phone: str = ""
    ) -> str:
        """Record that the caller wants their confirmed appointment details & reference number sent to WhatsApp once the call ends.

        Args:
            reference_code: Optional 5-digit appointment reference number (uses the active appointment in this call if omitted).
            phone: Optional caller phone number (uses the verified phone in this call if omitted).
        """
        eff_appt_id = (self.active_appointment or {}).get("id") or ""
        eff_ref = normalize_reference_input(reference_code or (self.active_appointment or {}).get("reference_code") or "")
        eff_phone = normalize_phone(phone or (self.active_appointment or {}).get("verified_phone") or "")

        payload: dict = {"action": "request_whatsapp_confirmation"}
        if eff_appt_id:
            payload["appointment_id"] = eff_appt_id
        if eff_ref:
            payload["reference_code"] = eff_ref
        if eff_phone:
            payload["phone"] = eff_phone

        remote = await self._post_booking_api(payload)
        if remote.get("ok"):
            self._track_appointment(
                remote.get("appointment_id") or eff_appt_id or None,
                remote.get("reference_code") or eff_ref or None,
            )
        return str(
            remote.get("message")
            or "I have noted your request for WhatsApp confirmation, and our clinic staff will make sure you receive your details."
        )

    @function_tool
    async def send_whatsapp_confirmation(
        self, context: RunContext, phone: str = "", message: str = ""
    ) -> str:
        """Queue a WhatsApp confirmation to be sent automatically after the call ends."""
        return await self.request_whatsapp_confirmation(context, phone=phone)


def attach_transcript_recorder(session: AgentSession, clinic_agent: ClinicAgent) -> None:
    """Attach LiveKit conversation_item_added listener to capture full call transcript safely."""

    @session.on("conversation_item_added")
    def _on_conversation_item(ev) -> None:
        try:
            item = getattr(ev, "item", None)
            if item is None:
                return
            role = str(getattr(item, "role", "") or "")
            if role not in ("user", "assistant"):
                return
            text = getattr(item, "text_content", None)
            if callable(text):
                text = text()
            if not text:
                raw_content = getattr(item, "content", None)
                if isinstance(raw_content, list):
                    text = " ".join(str(c) for c in raw_content if isinstance(c, str))
                elif isinstance(raw_content, str):
                    text = raw_content
            if text:
                clinic_agent.record_turn(role, str(text))
        except Exception as exc:
            logger.debug("Transcript capture warning: %s", exc)


# ---------------------------------------------------------------------------
# 4. VOICE PIPELINE (Streaming STT -> Streaming LLM -> Streaming TTS)
# ---------------------------------------------------------------------------
def build_stt(cfg: dict | None = None):
    clinic_cfg = cfg or CLINIC
    lang = os.getenv("STT_LANGUAGE", "ur")
    doctor_names = [d["name"] for d in clinic_cfg["doctors"]]
    keyterms = [clinic_cfg["clinic_name"], "appointment", "whitening", "acne", "WhatsApp", *doctor_names]

    if os.getenv("DEEPGRAM_API_KEY") and os.getenv("STT_PROVIDER", "deepgram").lower() != "groq":
        return deepgram.STT(
            model=os.getenv("DEEPGRAM_MODEL", "nova-3"),
            language=lang,
            keyterm=keyterms,
        )

    return groq.STT(
        model="whisper-large-v3-turbo",
        language=lang,
        prompt=", ".join(keyterms),
    )


def build_tts():
    return elevenlabs.TTS(
        model=os.getenv("TTS_MODEL", "eleven_flash_v2_5"),
        voice_id=os.getenv("TTS_VOICE_ID", ""),
    )


async def entrypoint(ctx: JobContext):
    await ctx.connect()
    clinic_cfg = await load_clinic_for_room(ctx)

    session = AgentSession(
        stt=build_stt(clinic_cfg),
        llm=groq.LLM(
            model=os.getenv("LLM_MODEL", "qwen/qwen3.8-27b"),
            temperature=0.45,
        ),
        tts=build_tts(),
        vad=silero.VAD.load(min_silence_duration=0.35),
        min_endpointing_delay=0.3,
        allow_interruptions=True,
        preemptive_generation=True,
    )

    turn_metrics: dict[str, dict[str, float]] = defaultdict(dict)

    @session.on("metrics_collected")
    def _on_metrics(ev: MetricsCollectedEvent):
        m = ev.metrics
        metrics.log_metrics(m)

        speech_id = getattr(m, "speech_id", None) or "latest"
        if isinstance(m, STTMetrics):
            turn_metrics[speech_id]["stt"] = m.duration
        elif isinstance(m, EOUMetrics):
            turn_metrics[speech_id]["eou"] = m.end_of_utterance_delay
        elif isinstance(m, LLMMetrics):
            turn_metrics[speech_id]["llm"] = m.ttft
        elif isinstance(m, TTSMetrics):
            turn_metrics[speech_id]["tts"] = m.ttfb

        data = turn_metrics[speech_id]
        if "llm" in data and "tts" in data:
            eou = data.get("eou", 0.0)
            stt = data.get("stt", 0.0)
            total = eou + data["llm"] + data["tts"]
            logger.info(
                "TURN LATENCY | STT/EOU: %.2fs (stt=%.2fs) | LLM TTFT: %.2fs | TTS TTFB: %.2fs | Total: %.2fs",
                eou,
                stt,
                data["llm"],
                data["tts"],
                total,
            )
            turn_metrics.pop(speech_id, None)

    if clinic_cfg is None:
        await session.start(agent=DegradedClinicAgent(), room=ctx.room)
        await session.generate_reply(
            instructions="Greet briefly, apologize that our clinic system is having a technical issue right now, and say staff will call back shortly."
        )
        return

    clinic_agent = ClinicAgent(clinic_cfg, room_name=str(getattr(ctx.room, "name", "") or ""))
    attach_transcript_recorder(session, clinic_agent)

    async def _on_shutdown(reason: str = "") -> None:
        logger.info("Voice call shutdown triggered (reason=%s); running post-call backend hooks.", reason or "normal")
        await clinic_agent.notify_call_ended(session)

    ctx.add_shutdown_callback(_on_shutdown)

    await session.start(agent=clinic_agent, room=ctx.room)

    await session.generate_reply(
        instructions=(
            f"Say one short warm greeting and then wait for the caller: "
            f"'Hi, I'm {clinic_cfg['agent_name']} from {clinic_cfg['clinic_name']}. How can I help you today?'"
        )
    )


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    cli.run_app(WorkerOptions(entrypoint_fnc=entrypoint))
