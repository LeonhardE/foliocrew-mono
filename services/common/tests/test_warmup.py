"""Tests for bounded non-fatal startup warmup helpers."""

import os
import threading
import time
import unittest
from importlib.util import find_spec
from unittest.mock import patch

from fastapi.testclient import TestClient
from tests.test_delegated_keys import jwks, key

from folioview_shared.delegated_keys import KeyCache
from folioview_shared.http import create_app
from folioview_shared.service_identity import GOOGLE_JWKS_URL, GoogleCallerVerifier
from folioview_shared.warmup import make_startup_lifespan, run_startup_warmup

if find_spec("firebase_admin") is not None:
    from folioview_shared import auth
else:
    auth = None


class WarmupHelpersTests(unittest.TestCase):
    @unittest.skipIf(auth is None, "Private identity consumers supply the Firebase SDK")
    def test_warm_firebase_app_skips_when_unconfigured_or_emulator_in_cloud_run(self):
        with (
            patch.dict(os.environ, {}, clear=True),
            patch.object(auth, "_get_firebase_app") as getter,
        ):
            self.assertFalse(auth.warm_firebase_app())
            getter.assert_not_called()

        with (
            patch.dict(
                os.environ,
                {
                    "FIREBASE_PROJECT_ID": "demo-project",
                    "FIREBASE_AUTH_EMULATOR_HOST": "127.0.0.1:9099",
                    "K_SERVICE": "user-api",
                },
                clear=True,
            ),
            patch.object(auth, "_get_firebase_app") as getter,
        ):
            self.assertFalse(auth.warm_firebase_app())
            getter.assert_not_called()

    @unittest.skipIf(auth is None, "Private identity consumers supply the Firebase SDK")
    def test_warm_firebase_app_succeeds_and_swallows_init_failures(self):
        with (
            patch.dict(os.environ, {"FIREBASE_PROJECT_ID": "demo-project"}, clear=True),
            patch.object(auth, "_get_firebase_app", return_value=object()) as getter,
        ):
            self.assertTrue(auth.warm_firebase_app())
            getter.assert_called_once_with()

        with (
            patch.dict(os.environ, {"FIREBASE_PROJECT_ID": "demo-project"}, clear=True),
            patch.object(
                auth,
                "_get_firebase_app",
                side_effect=RuntimeError("offline metadata"),
            ),
        ):
            self.assertFalse(auth.warm_firebase_app())

    def test_google_caller_verifier_warm_populates_key_cache(self):
        sample = key("kid-warm")
        calls = []

        def transport(url, *, timeout_seconds, max_bytes):
            calls.append((url, timeout_seconds, max_bytes))
            return jwks(sample)

        verifier = GoogleCallerVerifier(
            "https://user.example.invalid",
            {"112010400000000710080": "caller@demo-project.iam.gserviceaccount.com"},
            keys=KeyCache(GOOGLE_JWKS_URL, transport=transport),
        )
        self.assertTrue(verifier.warm())
        self.assertEqual(verifier._keys.get_key("kid-warm"), sample)
        self.assertEqual(len(calls), 1)

    def test_run_startup_warmup_isolates_failures_and_bounds_hanging_hooks(self):
        release = threading.Event()
        self.addCleanup(release.set)

        def ok_hook():
            return True

        def failing_hook():
            raise RuntimeError("boom")

        def false_hook():
            return False

        def slow_hook():
            release.wait(timeout=2.0)
            return True

        started = time.monotonic()
        results = run_startup_warmup(
            ok_hook,
            failing_hook,
            false_hook,
            slow_hook,
            timeout_seconds=0.15,
        )
        elapsed = time.monotonic() - started
        self.assertEqual(results, (True, False, False, False))
        self.assertLess(elapsed, 0.8)

    def test_make_startup_lifespan_validates_timeout_and_runs_before_serving(self):
        for bad in (0, -1, 11, float("nan"), True):
            with self.subTest(timeout=bad), self.assertRaises(ValueError):
                make_startup_lifespan(timeout_seconds=bad)

        warmed = []
        app = create_app(
            "Warmup App",
            private=True,
            lifespan=make_startup_lifespan(lambda: warmed.append("done") or True),
        )

        @app.get("/api/v1/ok")
        def ok():
            return {"warmed": len(warmed)}

        with TestClient(app) as client:
            response = client.get("/api/v1/ok")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"warmed": 1})
        self.assertEqual(warmed, ["done"])


if __name__ == "__main__":
    unittest.main()
