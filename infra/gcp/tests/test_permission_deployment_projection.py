"""Validate permission caller and enforcement deployment projections."""

import json
import tempfile
import unittest
from pathlib import Path

import test_deployment_profile as profiles
from test_browser_origin_configuration import with_aliases
from test_portfolio_hub_trust_configuration import selected

profile = profiles.profile
pipeline = profiles.pipeline


def _full_user_instance():
    value = with_aliases(user=["https://hub.foliocrew.app"])
    value["userHubTrust"]["ownerRecoveryWebSubject"] = "102894855052714235808"
    artifacts = profile.compile_user_hub_trust_artifacts(value)
    user = artifacts["deployment-config.candidate.json"]
    origins = profile.compile_browser_origin_artifacts(value, "user")
    user = profile.add_browser_origins(
        user,
        profile.canonical(origins["browser-origins.candidate.json"]),
        expected_sha256=origins["manifest.json"]["browserOriginsSha256"],
    )
    portfolio = profile.compile_target(value, "portfolio")
    user = profile.add_user_private_rollout(
        user,
        portfolio,
        phase="active",
        owner="a" * 64,
        portfolio_subject="114736375604807718876",
        expected_sha256=profile.digest(user),
    )
    user = profile.add_user_invitations(
        user,
        admin_secret_version="1",
        mail_secret_version="1",
        callback_subject="106362717166800242710",
        restrict_workspace_access=True,
        expected_sha256=profile.digest(user),
    )
    return value, user


class PermissionDeploymentProjectionTests(unittest.TestCase):
    def test_user_permission_callers_compact_hub_ref_and_project_inputs(self):
        value, full_user = _full_user_instance()
        config_account = value["targets"]["config"]["runtimeAccountId"]
        config_subject = "115909004860419228588"
        extra_subject = "119999999999999999999"

        # Legacy full hubDeployment without userPermissionCallers remains valid.
        self.assertNotIn("scopeSha256", full_user["userHubTrust"]["hubDeployment"])
        profile.parse_target(profile.canonical(full_user))

        extended = profile.add_user_permission_callers(
            full_user,
            [(config_subject, config_account)],
            expected_sha256=profile.digest(full_user),
        )
        encoded = profile.canonical(extended)
        self.assertLessEqual(len(encoded), 4000)
        self.assertIn("scopeSha256", extended["userHubTrust"]["hubDeployment"])
        expected_email = f"{config_account}@{value['project']['id']}.iam.gserviceaccount.com"
        self.assertEqual(
            profile.terraform_inputs(extended)["permission_callers"],
            {config_subject: expected_email},
        )

        # Sorting is canonical by numeric subject and multi-caller entries stay valid.
        multi = profile.add_user_permission_callers(
            full_user,
            [(extra_subject, "fa-extra-caller"), (config_subject, config_account)],
            expected_sha256=profile.digest(full_user),
        )
        self.assertEqual(
            multi["userPermissionCallers"],
            [[config_subject, config_account], [extra_subject, "fa-extra-caller"]],
        )

    def test_user_permission_callers_reject_invalid_and_reused_identities(self):
        value, full_user = _full_user_instance()
        config_account = value["targets"]["config"]["runtimeAccountId"]
        pin = profile.digest(full_user)

        with self.assertRaises(profile.ProfileError):
            profile.add_user_permission_callers(
                full_user,
                [("115909004860419228588", config_account)],
                expected_sha256="0" * 64,
            )

        bare_user = profile.compile_target(value, "user")
        with self.assertRaises(profile.ProfileError):
            profile.add_user_permission_callers(
                bare_user,
                [("115909004860419228588", config_account)],
                expected_sha256=profile.digest(bare_user),
            )

        cfg = profile.compile_target(value, "config")
        with self.assertRaises(profile.ProfileError):
            profile.add_user_permission_callers(
                cfg,
                [("115909004860419228588", config_account)],
                expected_sha256=profile.digest(cfg),
            )

        reused_cases = [
            # Reuse Hub / Web / Portfolio / Invitation subjects
            [(value["userHubTrust"]["hubSubject"], "fa-extra-one")],
            [("102894855052714235808", "fa-extra-one")],
            [("114736375604807718876", "fa-extra-one")],
            [("106362717166800242710", "fa-extra-one")],
            # Reuse User / Hub / Web / Portfolio / workspace-admission accounts
            [("115909004860419228588", value["targets"]["user"]["runtimeAccountId"])],
            [
                (
                    "115909004860419228588",
                    value["targets"]["agent-hub"]["runtimeAccountId"],
                )
            ],
            [("115909004860419228588", value["targets"]["web"]["runtimeAccountId"])],
            [
                (
                    "115909004860419228588",
                    value["targets"]["portfolio"]["runtimeAccountId"],
                )
            ],
            [("115909004860419228588", "workspace-admission")],
            # Duplicates or >4 callers or empty
            [
                ("115909004860419228588", config_account),
                ("115909004860419228588", "fa-other-caller"),
            ],
            [
                ("115909004860419228588", config_account),
                ("116909004860419228588", config_account),
            ],
            [(str(115909004860419228580 + idx), f"fa-caller-{idx}") for idx in range(5)],
            [],
        ]
        for bad in reused_cases:
            with self.subTest(bad=bad), self.assertRaises(profile.ProfileError):
                profile.add_user_permission_callers(full_user, bad, expected_sha256=pin)

        valid = profile.add_user_permission_callers(
            full_user,
            [
                ("115909004860419228588", config_account),
                ("116909004860419228588", "fa-other-one"),
            ],
            expected_sha256=pin,
        )
        with self.assertRaises(profile.ProfileError):
            profile.validate_target(
                {
                    **valid,
                    "userPermissionCallers": list(reversed(valid["userPermissionCallers"])),
                }
            )

    def test_config_permission_enforcement_projection_and_validation(self):
        configured = selected()
        cfg = profile.compile_target(configured, "config")
        candidate = profile.enable_config_permission_enforcement(
            cfg, expected_sha256=profile.digest(cfg)
        )
        self.assertLessEqual(len(profile.canonical(candidate)), 4000)
        number = configured["project"]["number"]
        region = configured["region"]
        self.assertEqual(
            profile.terraform_inputs(candidate),
            {
                **profile.terraform_inputs(cfg),
                "user_permission_origin": f"https://user-api-{number}.{region}.run.app",
                "enforce_permissions": True,
            },
        )
        with self.assertRaises(profile.ProfileError):
            profile.validate_target({**candidate, "enforcePermissions": 1})
        with self.assertRaises(profile.ProfileError):
            profile.enable_config_permission_enforcement(cfg, expected_sha256="0" * 64)
        portfolio = profile.compile_target(configured, "portfolio")
        with self.assertRaises(profile.ProfileError):
            profile.enable_config_permission_enforcement(
                portfolio, expected_sha256=profile.digest(portfolio)
            )

    def test_pipeline_requires_explicit_consumer_markers(self):
        value, full_user = _full_user_instance()
        user_candidate = profile.add_user_permission_callers(
            full_user,
            [("115909004860419228588", value["targets"]["config"]["runtimeAccountId"])],
            expected_sha256=profile.digest(full_user),
        )
        cfg = profile.compile_target(value, "config")
        config_candidate = profile.enable_config_permission_enforcement(
            cfg, expected_sha256=profile.digest(cfg)
        )

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            user_marker = {
                "schemaVersion": 1,
                "target": "user",
                "configurationContract": "user-permission-callers.v1",
                "terraformVariable": "permission_callers",
            }
            with self.assertRaisesRegex(RuntimeError, "permission caller"):
                pipeline.require_consumer_marker(
                    root / "user-permission-callers.consumer.json",
                    user_marker,
                    "User source has not adopted the reviewed permission caller configuration.",
                )
            (root / "user-permission-callers.consumer.json").write_text(json.dumps(user_marker))
            pipeline.require_consumer_marker(
                root / "user-permission-callers.consumer.json",
                user_marker,
                "User source has not adopted the reviewed permission caller configuration.",
            )

            config_marker = {
                "schemaVersion": 1,
                "target": "config",
                "configurationContract": "config-permission-enforcement.v1",
                "terraformVariable": "enforce_permissions",
            }
            (root / "permission-enforcement.consumer.json").write_text(
                json.dumps({**config_marker, "terraformVariable": "wrong"})
            )
            expected_err = (
                "Config source has not adopted the reviewed permission enforcement configuration."
            )
            with self.assertRaisesRegex(RuntimeError, "permission enforcement"):
                pipeline.require_consumer_marker(
                    root / "permission-enforcement.consumer.json",
                    config_marker,
                    expected_err,
                )
            (root / "permission-enforcement.consumer.json").write_text(json.dumps(config_marker))
            pipeline.require_consumer_marker(
                root / "permission-enforcement.consumer.json",
                config_marker,
                expected_err,
            )

        self.assertIn("userPermissionCallers", user_candidate)
        self.assertTrue(config_candidate["enforcePermissions"])
