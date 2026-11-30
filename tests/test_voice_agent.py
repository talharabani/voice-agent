"""
Regression tests for voice-worker/agent.py covering:
1. Class/method integrity (all @function_tool methods bound on ClinicAgent, catching indentation defects).
2. Prompt anti-repetition & language-consistency guardrails (no forced "One moment." before tools).
3. Conversation-level tool guards:
   - Pre-flight validation (vague dates like "this week", incomplete booking args, short phone/ref).
   - Short-window deduplication cache and concurrent in-flight request coalescing.
   - Duplicate booking prevention via _booked_signatures.
   - Per-turn consecutive failure circuit breaker and automatic reset on next caller turn.
   - Real HTTP 4xx error propagation (0 retries) vs HTTP 5xx read-only retry (1 retry) and non-retry on mutating book_appointment.
4. Clinical synonym matching ("skin consultation" -> Dermatologist) and phone normalization (Urdu digits, local, E.164).
"""

import asyncio
import importlib.util
import os
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch


def _install_stubs():
    """Install lightweight stubs for LiveKit, dotenv, and httpx so agent.py runs offline in unit tests."""
    # dotenv
    dotenv_mod = types.ModuleType("dotenv")
    dotenv_mod.load_dotenv = lambda *a, **kw: None
    sys.modules["dotenv"] = dotenv_mod

    # httpx
    httpx_mod = types.ModuleType("httpx")

    class TimeoutException(Exception):
        pass

    class DummyAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, *args, **kwargs):
            raise RuntimeError("Mock httpx.AsyncClient.post in tests")

        async def get(self, *args, **kwargs):
            raise RuntimeError("Mock httpx.AsyncClient.get in tests")

    httpx_mod.TimeoutException = TimeoutException
    httpx_mod.AsyncClient = DummyAsyncClient
    sys.modules["httpx"] = httpx_mod

    # livekit.agents & submodules
    livekit_pkg = types.ModuleType("livekit")
    agents_mod = types.ModuleType("livekit.agents")
    metrics_mod = types.ModuleType("livekit.agents.metrics")
    plugins_mod = types.ModuleType("livekit.plugins")

    class Agent:
        def __init__(self, instructions: str = ""):
            self.instructions = instructions

    class AgentSession:
        pass

    class JobContext:
        pass

    class MetricsCollectedEvent:
        pass

    class RunContext:
        pass

    class WorkerOptions:
        def __init__(self, entrypoint_fnc=None):
            self.entrypoint_fnc = entrypoint_fnc

    class _Cli:
        @staticmethod
        def run_app(*args, **kwargs):
            pass

    def function_tool(fn):
        setattr(fn, "_is_function_tool", True)
        return fn

    agents_mod.Agent = Agent
    agents_mod.AgentSession = AgentSession
    agents_mod.JobContext = JobContext
    agents_mod.MetricsCollectedEvent = MetricsCollectedEvent
    agents_mod.RunContext = RunContext
    agents_mod.WorkerOptions = WorkerOptions
    agents_mod.cli = _Cli
    agents_mod.function_tool = function_tool
    agents_mod.metrics = types.SimpleNamespace(log_metrics=lambda *a, **kw: None)

    for cls_name in ("EOUMetrics", "LLMMetrics", "STTMetrics", "TTSMetrics"):
        setattr(metrics_mod, cls_name, type(cls_name, (), {}))

    for plugin_name in ("deepgram", "elevenlabs", "groq", "silero"):
        setattr(plugins_mod, plugin_name, types.SimpleNamespace())

    livekit_pkg.agents = agents_mod
    livekit_pkg.plugins = plugins_mod

    sys.modules["livekit"] = livekit_pkg
    sys.modules["livekit.agents"] = agents_mod
    sys.modules["livekit.agents.metrics"] = metrics_mod
    sys.modules["livekit.plugins"] = plugins_mod


_install_stubs()

AGENT_PATH = Path(__file__).resolve().parent.parent / "voice-worker" / "agent.py"
_spec = importlib.util.spec_from_file_location("voice_worker_agent", AGENT_PATH)
agent_mod = importlib.util.module_from_spec(_spec)
assert _spec is not None and _spec.loader is not None
_spec.loader.exec_module(agent_mod)


SAMPLE_CFG = {
    "agent_id": "11111111-1111-4111-8111-111111111111",
    "agent_name": "Ayesha",
    "clinic_name": "SKIN AESTHETIC",
    "address": "Gulberg, Lahore",
    "phone": "+923001112222",
    "timings": "Mon-Sat 10:00 to 19:00",
    "off_days": "Sunday",
    "default_language": "English",
    "tone": "warm, polite and professional",
    "emergency_number": "1122",
    "timezone": "Asia/Karachi",
    "default_slot_minutes": 30,
    "doctors": [
        {
            "name": "Dr. Abdullah",
            "speciality": "Dermatologist",
            "fee": "PKR 3,000",
            "availability": "Mon-Sat 10:00 to 19:00",
        }
    ],
    "services": "Acne Treatment, Laser Hair Removal",
    "services_list": [
        {"name": "Acne Treatment", "category": "Dermatology", "description": "Clinical acne care", "fee": "PKR 3,000"}
    ],
    "clinic_notes": "",
    "fallback_action": "offer staff follow up",
    "extra_rules": "",
}


class _FakeResponse:
    def __init__(self, status_code: int, body: dict | None = None):
        self.status_code = status_code
        self._body = body
        self.is_success = 200 <= status_code < 300

    def json(self):
        if self._body is None:
            raise ValueError("No JSON body")
        return self._body


class ClinicAgentGuardsTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.env_patcher = patch.dict(
            os.environ,
            {
                "VOXA_APP_URL": "https://clinic-test.example",
                "WORKER_API_SECRET": "test-secret",
            },
        )
        self.env_patcher.start()
        self.agent = agent_mod.ClinicAgent(SAMPLE_CFG, room_name="room-test-1")
        self.ctx = agent_mod.RunContext()

    def tearDown(self):
        self.env_patcher.stop()

    def test_all_tools_and_methods_bound_on_clinic_agent(self):
        expected_methods = [
            "_post_booking_api",
            "_execute_booking_http",
            "notify_call_ended",
            "record_turn",
            "find_matching_doctors",
            "get_doctor_fee",
            "lookup_appointment",
            "get_available_slots",
            "check_availability",
            "book_appointment",
            "modify_appointment",
            "request_whatsapp_confirmation",
            "send_whatsapp_confirmation",
        ]
        for name in expected_methods:
            self.assertTrue(
                hasattr(self.agent, name) and callable(getattr(self.agent, name)),
                f"Expected method '{name}' to be bound on ClinicAgent",
            )
        self.assertTrue(callable(agent_mod.attach_transcript_recorder))

    def test_prompt_removes_forced_one_moment_and_enforces_language_consistency(self):
        prompt = agent_mod.build_prompt(SAMPLE_CFG)
        self.assertNotIn('Before using a tool, say only "One moment."', prompt)
        self.assertNotIn("I'm sorry, I couldn't complete that. Our staff will confirm with you shortly.", prompt)
        self.assertIn('NEVER say "One moment." repeatedly', prompt)
        self.assertIn("Call backend tools SILENTLY by default", prompt)
        self.assertIn("NEVER randomly switch languages", prompt)
        self.assertIn("SKIN AESTHETIC", prompt)
        self.assertIn("Dr. Abdullah", prompt)

    def test_normalize_phone_variants(self):
        self.assertEqual(agent_mod.normalize_phone("03001234567"), "+923001234567")
        self.assertEqual(agent_mod.normalize_phone("923001234567"), "+923001234567")
        self.assertEqual(agent_mod.normalize_phone("+92 0300 1234567"), "+923001234567")
        self.assertEqual(agent_mod.normalize_phone("۰۳۰۰۱۲۳۴۵۶۷"), "+923001234567")

    async def test_find_matching_doctors_matches_skin_to_dermatologist(self):
        res = await self.agent.find_matching_doctors(self.ctx, "skin consultation")
        self.assertIn("Dr. Abdullah", res)
        self.assertIn("Dermatologist", res)

    async def test_preflight_validation_blocks_vague_dates_and_incomplete_bookings(self):
        calls = []

        class CountingClient:
            def __init__(self, *a, **kw):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, *a, **kw):
                calls.append(kw.get("json"))
                return _FakeResponse(200, {"ok": True})

        with patch.object(agent_mod.httpx, "AsyncClient", CountingClient):
            # Vague date "this week" should return configured schedule without HTTP call
            res_slots = await self.agent.get_available_slots(self.ctx, "Dr. Abdullah", "this week")
            self.assertIn("Mon-Sat 10:00 to 19:00", res_slots)
            self.assertIn("specific day", res_slots)
            self.assertEqual(len(calls), 0)

            # Incomplete book_appointment should not hit HTTP
            res_book = await self.agent.book_appointment(
                self.ctx, name="Ali", phone="123", doctor="Dr. Abdullah", date="this week", time=""
            )
            self.assertIn("Cannot book yet", res_book)
            self.assertIn("valid phone number", res_book)
            self.assertIn("specific appointment date", res_book)
            self.assertEqual(len(calls), 0)

            # Short reference / phone on lookup_appointment should not hit HTTP
            res_lookup = await self.agent.lookup_appointment(self.ctx, "12", "03001234567")
            self.assertIn("5-digit", res_lookup)
            self.assertEqual(len(calls), 0)

    async def test_concurrent_coalescing_and_dedup_cache(self):
        http_calls = []

        class SlowClient:
            def __init__(self, *a, **kw):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, url, **kw):
                http_calls.append(kw["json"])
                await asyncio.sleep(0.05)
                return _FakeResponse(
                    200,
                    {
                        "ok": True,
                        "available": True,
                        "doctor": "Dr. Abdullah",
                        "date": "2027-06-09",
                        "time": "16:00",
                        "message": "Available with Dr. Abdullah on 2027-06-09 at 16:00.",
                    },
                )

        with patch.object(agent_mod.httpx, "AsyncClient", SlowClient):
            # Two concurrent identical checks must coalesce into ONE HTTP call
            r1, r2 = await asyncio.gather(
                self.agent.check_availability(self.ctx, "Dr. Abdullah", "2027-06-09", "4 PM"),
                self.agent.check_availability(self.ctx, "Dr. Abdullah", "2027-06-09", "4 PM"),
            )
            self.assertEqual(r1, r2)
            self.assertEqual(len(http_calls), 1)

            # Immediate repeat within 10s must hit dedup cache (still 1 HTTP call)
            r3 = await self.agent.check_availability(self.ctx, "Dr. Abdullah", "2027-06-09", "4 PM")
            self.assertEqual(r3, r1)
            self.assertEqual(len(http_calls), 1)

    async def test_duplicate_booking_guard_prevents_second_http_call(self):
        http_calls = []

        class BookingClient:
            def __init__(self, *a, **kw):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, url, **kw):
                http_calls.append(kw["json"])
                return _FakeResponse(
                    200,
                    {
                        "ok": True,
                        "appointment_id": "appt-1",
                        "reference_code": "48291",
                        "status": "confirmed",
                        "doctor": "Dr. Abdullah",
                        "service": "Acne Treatment",
                        "requested_time": "2027-06-09 16:00",
                        "message": "Booked! Appointment Reference Number: 48291.",
                    },
                )

        with patch.object(agent_mod.httpx, "AsyncClient", BookingClient):
            first = await self.agent.book_appointment(
                self.ctx,
                name="Sara Khan",
                phone="03001234567",
                doctor="Dr. Abdullah",
                date="2027-06-09",
                time="16:00",
                service="Acne Treatment",
            )
            second = await self.agent.book_appointment(
                self.ctx,
                name="Sara Khan",
                phone="+923001234567",
                doctor="Dr. Abdullah",
                date="2027-06-09",
                time="16:00",
                service="Acne Treatment",
            )
            self.assertIn("48291", first)
            self.assertEqual(first, second)
            self.assertEqual(len(http_calls), 1)
            self.assertEqual(self.agent.call_reference_codes, ["48291"])

    async def test_4xx_propagates_real_error_without_retry_and_5xx_never_retries_booking(self):
        calls_4xx = []

        class Client4xx:
            def __init__(self, *a, **kw):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, url, **kw):
                calls_4xx.append(kw["json"])
                return _FakeResponse(422, {"error": "Invalid date format."})

        with patch.object(agent_mod.httpx, "AsyncClient", Client4xx):
            msg = await self.agent.get_available_slots(self.ctx, "Dr. Abdullah", "2027-99-99")
            self.assertIn("Invalid date format", msg)
            self.assertEqual(len(calls_4xx), 1, "4xx errors must NOT be retried")

        calls_5xx_book = []

        class Client5xx:
            def __init__(self, *a, **kw):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, url, **kw):
                calls_5xx_book.append(kw["json"])
                return _FakeResponse(503, {"error": "Service temporarily busy"})

        with patch.object(agent_mod.httpx, "AsyncClient", Client5xx):
            msg = await self.agent.book_appointment(
                self.ctx,
                name="Sara Khan",
                phone="03001234567",
                doctor="Dr. Abdullah",
                date="2027-06-10",
                time="15:00",
            )
            self.assertIn("Service temporarily busy", msg)
            self.assertEqual(len(calls_5xx_book), 1, "Mutating book_appointment must NEVER auto-retry on 5xx")

    async def test_circuit_breaker_trips_after_two_failures_and_resets_on_user_turn(self):
        attempts = []

        class TimeoutClient:
            def __init__(self, *a, **kw):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, url, **kw):
                attempts.append(kw["json"])
                raise agent_mod.httpx.TimeoutException("timed out")

        with patch.object(agent_mod.httpx, "AsyncClient", TimeoutClient), patch.object(
            agent_mod.asyncio, "sleep", return_value=None
        ):
            # Failure 1 (read-only retries once internally -> 2 HTTP tries)
            await self.agent.get_available_slots(self.ctx, "Dr. Abdullah", "2027-06-09")
            # Failure 2 (different date so not cached -> 2 more HTTP tries)
            await self.agent.get_available_slots(self.ctx, "Dr. Abdullah", "2027-06-10")
            count_before_trip = len(attempts)
            self.assertEqual(count_before_trip, 4)

            # 3rd call in same turn MUST be blocked by circuit breaker (0 HTTP tries)
            blocked_msg = await self.agent.get_available_slots(self.ctx, "Dr. Abdullah", "2027-06-11")
            self.assertIn("Stop retrying", blocked_msg)
            self.assertEqual(len(attempts), count_before_trip)

            # Caller speaks again -> circuit breaker resets cleanly
            self.agent.record_turn("user", "Okay, can you check Friday instead?")
            await self.agent.get_available_slots(self.ctx, "Dr. Abdullah", "2027-06-12")
            self.assertGreater(len(attempts), count_before_trip)


if __name__ == "__main__":
    unittest.main()
