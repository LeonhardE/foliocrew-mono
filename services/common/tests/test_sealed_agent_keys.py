"""Dual-envelope HKDF-SHA256 + AES-256-GCM slot key tests and Python/Node interop."""

import copy
import json
import os
import shutil
import subprocess
import unittest
from pathlib import Path

from jwcrypto import jwk

from folioview_shared.encrypted.crypto import jwk_thumbprint
from folioview_shared.encrypted.errors import ContractError
from folioview_shared.encrypted.jsonutil import b64url_decode, b64url_encode
from folioview_shared.encrypted.provider_connections import provider_slot_id
from folioview_shared.encrypted.sealed_agent_keys import (
    SERVER_SEALED_AGENT_KEYS_PROFILE,
    TOKEN_SEALED_AGENT_KEYS_PROFILE,
    seal_server_agent_keys,
    seal_token_agent_keys,
    unseal_server_agent_keys,
    unseal_token_agent_keys,
    validate_server_sealed_agent_keys,
    validate_token_sealed_agent_keys,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
CORE_MJS = REPO_ROOT / "packages/encrypted-workspace/dist/core.mjs"


def _private_jwk(key):
    exported = key.export(private_key=True, as_dict=True)
    return {field: exported[field] for field in ("kty", "crv", "x", "y", "d")}


def _kid(private_jwk):
    return jwk_thumbprint({k: private_jwk[k] for k in ("kty", "crv", "x", "y")})


class SealedAgentKeysTests(unittest.TestCase):
    def setUp(self):
        self.owner = "owner_A"
        self.vault = "vault_A"
        self.connection = "connection_A1"
        self.fingerprint = "a" * 64
        self.wrapping_key = os.urandom(32)
        self.sig = _private_jwk(jwk.JWK.generate(kty="EC", crv="P-256"))
        self.enc = _private_jwk(jwk.JWK.generate(kty="EC", crv="P-256"))
        self.payload = {
            "privateSchemaVersion": 1,
            "agentSigningKeyId": _kid(self.sig),
            "agentEncryptionKeyId": _kid(self.enc),
            "agentSigningPrivateJwk": self.sig,
            "agentEncryptionPrivateJwk": self.enc,
        }

    def test_dual_envelope_round_trips_seal_identical_slot_keys_across_four_providers(self):
        token_env = seal_token_agent_keys(
            self.payload,
            wrapping_key=self.wrapping_key,
            owner_subject=self.owner,
            vault_id=self.vault,
            connection_id=self.connection,
            credential_fingerprint=self.fingerprint,
        )
        self.assertEqual(token_env["profile"], TOKEN_SEALED_AGENT_KEYS_PROFILE)
        self.assertNotIn(b64url_encode(self.wrapping_key), json.dumps(token_env))
        self.assertEqual(
            validate_token_sealed_agent_keys(
                token_env,
                owner_subject=self.owner,
                vault_id=self.vault,
                connection_id=self.connection,
                credential_fingerprint=self.fingerprint,
            ),
            token_env,
        )
        self.assertEqual(
            unseal_token_agent_keys(
                token_env,
                wrapping_key=self.wrapping_key,
                owner_subject=self.owner,
                vault_id=self.vault,
                connection_id=self.connection,
                credential_fingerprint=self.fingerprint,
            ),
            self.payload,
        )

        for provider in ("muse", "chatgpt", "claude", "gemini"):
            with self.subTest(provider=provider):
                slot_id = provider_slot_id(self.owner, provider)
                server_env = seal_server_agent_keys(
                    self.payload,
                    wrapping_key=self.wrapping_key,
                    owner_subject=self.owner,
                    vault_id=self.vault,
                    provider=provider,
                    slot_id=slot_id,
                    credential_fingerprint=self.fingerprint,
                )
                self.assertEqual(server_env["profile"], SERVER_SEALED_AGENT_KEYS_PROFILE)
                self.assertEqual(
                    validate_server_sealed_agent_keys(
                        server_env,
                        owner_subject=self.owner,
                        vault_id=self.vault,
                        provider=provider,
                        slot_id=slot_id,
                        credential_fingerprint=self.fingerprint,
                    ),
                    server_env,
                )
                self.assertEqual(
                    unseal_server_agent_keys(
                        server_env,
                        wrapping_key=self.wrapping_key,
                        owner_subject=self.owner,
                        vault_id=self.vault,
                        provider=provider,
                        slot_id=slot_id,
                        credential_fingerprint=self.fingerprint,
                    ),
                    self.payload,
                )

    def test_tampered_aad_ciphertext_tag_key_or_cross_profile_is_rejected(self):
        token_env = seal_token_agent_keys(
            self.payload,
            wrapping_key=self.wrapping_key,
            owner_subject=self.owner,
            vault_id=self.vault,
            connection_id=self.connection,
            credential_fingerprint=self.fingerprint,
        )
        slot_id = provider_slot_id(self.owner, "gemini")
        server_env = seal_server_agent_keys(
            self.payload,
            wrapping_key=self.wrapping_key,
            owner_subject=self.owner,
            vault_id=self.vault,
            provider="gemini",
            slot_id=slot_id,
            credential_fingerprint=self.fingerprint,
        )

        for field, value in (
            ("owner_subject", "owner_B"),
            ("vault_id", "vault_B"),
            ("connection_id", "connection_B"),
            ("credential_fingerprint", "b" * 64),
        ):
            kwargs = {
                "wrapping_key": self.wrapping_key,
                "owner_subject": self.owner,
                "vault_id": self.vault,
                "connection_id": self.connection,
                "credential_fingerprint": self.fingerprint,
                field: value,
            }
            with self.assertRaises(ContractError):
                unseal_token_agent_keys(token_env, **kwargs)

        for field in ("salt", "iv", "ciphertext", "tag"):
            tampered = copy.deepcopy(token_env)
            raw = bytearray(b64url_decode(tampered[field]))
            raw[0] ^= 1
            tampered[field] = b64url_encode(bytes(raw))
            with self.assertRaises(ContractError):
                unseal_token_agent_keys(
                    tampered,
                    wrapping_key=self.wrapping_key,
                    owner_subject=self.owner,
                    vault_id=self.vault,
                    connection_id=self.connection,
                    credential_fingerprint=self.fingerprint,
                )

        with self.assertRaises(ContractError):
            unseal_token_agent_keys(
                token_env,
                wrapping_key=os.urandom(32),
                owner_subject=self.owner,
                vault_id=self.vault,
                connection_id=self.connection,
                credential_fingerprint=self.fingerprint,
            )

        with self.assertRaises(ContractError):
            unseal_server_agent_keys(
                token_env,
                wrapping_key=self.wrapping_key,
                owner_subject=self.owner,
                vault_id=self.vault,
                provider="gemini",
                slot_id=slot_id,
                credential_fingerprint=self.fingerprint,
            )

        with self.assertRaises(ContractError):
            unseal_server_agent_keys(
                server_env,
                wrapping_key=self.wrapping_key,
                owner_subject=self.owner,
                vault_id=self.vault,
                provider="claude",
                slot_id=provider_slot_id(self.owner, "claude"),
                credential_fingerprint=self.fingerprint,
            )

        for bad_key in (b"short", "not-bytes", 123):
            with self.assertRaises(ContractError):
                seal_token_agent_keys(
                    self.payload,
                    wrapping_key=bad_key,
                    owner_subject=self.owner,
                    vault_id=self.vault,
                    connection_id=self.connection,
                    credential_fingerprint=self.fingerprint,
                )

        with self.assertRaises(ContractError):
            seal_token_agent_keys(
                {**self.payload, "agentSigningKeyId": self.payload["agentEncryptionKeyId"]},
                wrapping_key=self.wrapping_key,
                owner_subject=self.owner,
                vault_id=self.vault,
                connection_id=self.connection,
                credential_fingerprint=self.fingerprint,
            )

        with self.assertRaises(ContractError):
            seal_token_agent_keys(
                {**self.payload, "extra": "rejected"},
                wrapping_key=self.wrapping_key,
                owner_subject=self.owner,
                vault_id=self.vault,
                connection_id=self.connection,
                credential_fingerprint=self.fingerprint,
            )

    def test_bidirectional_python_node_sealed_key_interoperability(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for cross-language interop verification.")
        slot_id = provider_slot_id(self.owner, "claude")
        py_token = seal_token_agent_keys(
            self.payload,
            wrapping_key=self.wrapping_key,
            owner_subject=self.owner,
            vault_id=self.vault,
            connection_id=self.connection,
            credential_fingerprint=self.fingerprint,
        )
        py_server = seal_server_agent_keys(
            self.payload,
            wrapping_key=self.wrapping_key,
            owner_subject=self.owner,
            vault_id=self.vault,
            provider="claude",
            slot_id=slot_id,
            credential_fingerprint=self.fingerprint,
        )
        script = """
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  sealTokenAgentKeys,
  unsealTokenAgentKeys,
  sealServerAgentKeys,
  unsealServerAgentKeys,
  bytes,
} from "__CORE_MJS__";

const input = JSON.parse(readFileSync(0, "utf8"));
const key = bytes(input.wrappingKeyB64);
const tokenOut = await unsealTokenAgentKeys(input.pyToken, {
  wrappingKey: key,
  ownerSubject: input.owner,
  vaultId: input.vault,
  connectionId: input.connection,
  credentialFingerprint: input.fingerprint,
});
assert.deepEqual(tokenOut, input.payload);

const serverOut = await unsealServerAgentKeys(input.pyServer, {
  wrappingKey: key,
  ownerSubject: input.owner,
  vaultId: input.vault,
  provider: "claude",
  slotId: input.slotId,
  credentialFingerprint: input.fingerprint,
});
assert.deepEqual(serverOut, input.payload);

await assert.rejects(() =>
  unsealTokenAgentKeys(input.pyToken, {
    wrappingKey: key,
    ownerSubject: input.owner,
    vaultId: input.vault,
    connectionId: "wrong_connection",
    credentialFingerprint: input.fingerprint,
  }),
);

const nodeToken = await sealTokenAgentKeys(input.payload, {
  wrappingKey: key,
  ownerSubject: input.owner,
  vaultId: input.vault,
  connectionId: input.connection,
  credentialFingerprint: input.fingerprint,
});
const nodeServer = await sealServerAgentKeys(input.payload, {
  wrappingKey: key,
  ownerSubject: input.owner,
  vaultId: input.vault,
  provider: "claude",
  slotId: input.slotId,
  credentialFingerprint: input.fingerprint,
});
process.stdout.write(JSON.stringify({ nodeToken, nodeServer }));
""".replace("__CORE_MJS__", CORE_MJS.as_posix())
        result = subprocess.run(
            [node, "--input-type=module", "-e", script],
            input=json.dumps(
                {
                    "wrappingKeyB64": b64url_encode(self.wrapping_key),
                    "owner": self.owner,
                    "vault": self.vault,
                    "connection": self.connection,
                    "slotId": slot_id,
                    "fingerprint": self.fingerprint,
                    "payload": self.payload,
                    "pyToken": py_token,
                    "pyServer": py_server,
                }
            ),
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        produced = json.loads(result.stdout)
        self.assertEqual(
            unseal_token_agent_keys(
                produced["nodeToken"],
                wrapping_key=self.wrapping_key,
                owner_subject=self.owner,
                vault_id=self.vault,
                connection_id=self.connection,
                credential_fingerprint=self.fingerprint,
            ),
            self.payload,
        )
        self.assertEqual(
            unseal_server_agent_keys(
                produced["nodeServer"],
                wrapping_key=self.wrapping_key,
                owner_subject=self.owner,
                vault_id=self.vault,
                provider="claude",
                slot_id=slot_id,
                credential_fingerprint=self.fingerprint,
            ),
            self.payload,
        )


if __name__ == "__main__":
    unittest.main()
