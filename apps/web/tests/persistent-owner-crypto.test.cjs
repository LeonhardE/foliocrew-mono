const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { transformSync } = require("next/dist/build/swc");

function checkOwnerLoop(useFacts) {
  const repo = path.resolve(__dirname, "../../.."),
    directory = mkdtempSync(path.join(os.tmpdir(), "folioview-persistent-owner-"));
  try {
    for (const name of ["reference-history", "encrypted-types", "encrypted-persistent"]) {
      const filename = path.join(repo, "apps/web/lib", name + ".ts");
      let { code } = transformSync(readFileSync(filename, "utf8"), {
        filename,
        jsc: { parser: { syntax: "typescript" }, target: "es2022" },
        module: { type: "es6" },
      });
      code = code
        .replace(/from "\.\/encrypted-types"/g, 'from "./encrypted-types.mjs"')
        .replace(/from "\.\/reference-history"/g, 'from "./reference-history.mjs"')
        .replace(
          '"../../../packages/encrypted-workspace/dist/core.mjs"',
          JSON.stringify(
            pathToFileURL(path.join(repo, "packages/encrypted-workspace/dist/core.mjs")).href,
          ),
        );
      code = require("./shared-contract-imports.cjs").rewrite(code);
      writeFileSync(path.join(directory, name + ".mjs"), code);
    }
    const peer = path.join(directory, "peer.mjs");
    writeFileSync(
      peer,
      `
      import {readFileSync} from 'node:fs';
      import {PersistentOwner} from './encrypted-persistent.mjs';
      import {Registry,bytes,digest,parsed} from ${JSON.stringify(
        pathToFileURL(path.join(repo, "packages/encrypted-workspace/dist/core.mjs")).href,
      )};
      const v=JSON.parse(readFileSync(process.argv[2],'utf8'));
      const signer=jwk=>crypto.subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
      const reader=jwk=>crypto.subtle.importKey('jwk',jwk,{name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
      const context={actor:v.actor,ownerSubject:v.owner,vault:v.vault,
        root:await signer(v.rootPrivate),deviceSigningKey:await signer(v.devicePrivate),
        deviceSigningKeyId:v.deviceKid,now:()=>v.now,reader:async()=>reader(v.recoveryPrivate)};
      if (v.op==='transferredPublicationReceipt') {
        const history=v.vault.registryHistory;
        const sequence=parsed(bytes(history.at(-1).checkpoint.payload),true).registrySequence;
        if (sequence<=1) throw Error('Expected a nonzero registry offset');
        context.vault={...v.vault,registryHistory:history.slice(-1),
          userAuthority:{registryStart:{registrySequence:sequence}}};
        context.userRegistry=async (successors,at)=>{
          if (successors.length) throw Error('Unexpected registry successors');
          const checkpoint=parsed(bytes(history.at(-1).checkpoint.payload),true);
          return new Registry({rootJwk:v.vault.rootJwk,rootKeyId:v.vault.rootKeyId,
            ownerSubject:v.owner,vaultId:v.vault.vaultId,rootEpoch:1,registrySequence:sequence,
            checkpointDigest:await digest(checkpoint)}).load(history,at);
        };
      }
      const owner=new PersistentOwner(context);
      try{const result=['publicationReceipt','transferredPublicationReceipt'].includes(v.op)
        ?await owner.publicationReceipt(v.args.packet,v.args.receipt):await owner[v.op](v.args);process.stdout.write(JSON.stringify(result))}
      catch(error){process.stderr.write('Owner rejected: '+(error.code??'rejected'));process.exitCode=1;}
    `,
    );
    const python =
        process.env.FOLIOVIEW_TEST_PYTHON ||
        path.join(repo, "services/market-data-service/.venv/bin/python"),
      result = spawnSync(python, [path.join(__dirname, "fixtures/persistent_owner_loop.py")], {
        cwd: repo,
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: 1_048_576,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          FOLIOVIEW_TEST_DTO_FILE: path.join(directory, "dto.json"),
          FOLIOVIEW_TEST_HOLDINGS_FACTS: useFacts ? "1" : "0",
          FOLIOVIEW_NODE_BIN: process.execPath,
          FOLIOVIEW_OWNER_PEER: peer,
        },
      });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /OWNER AND AGENT FULL SYNTHETIC LOOP COMPLETE/);
    if (useFacts) assert.match(result.stdout, /FACTS_V2_OWNER_CLIENT_LOOP/);
    const { compile } = require("./resource-library-helpers.cjs");
    const transport = compile("../lib/server/owner-transport.ts", {
      "server-only": {},
      "node:crypto": require("node:crypto"),
      jose: {},
    });
    const dto = compile("../lib/server/persistent-owner-contracts.ts", {
      "server-only": {},
      "ajv/dist/2020": require("ajv/dist/2020"),
      "ajv-formats": require("ajv-formats"),
      "../../../../packages/encrypted-workspace/schemas.json": require("../../../packages/encrypted-workspace/schemas.json"),
      "../reference-history": compile("../lib/reference-history.ts"),
      "./owner-transport": transport,
    });
    for (const [route, method, body, operation] of JSON.parse(
      readFileSync(path.join(directory, "dto.json"), "utf8"),
    )) {
      assert.equal(
        dto.persistentResponse(route, method, body, operation ?? undefined),
        true,
        route,
      );
      assert.equal(
        dto.persistentResponse(
          route,
          method,
          { ...body, unexpectedCredential: "CANARY" },
          operation ?? undefined,
        ),
        false,
        route,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("persistent owner and independent Agent complete Root pairing, continuing consent, exact recovery and historical report decryption", () =>
  checkOwnerLoop(false));
test("browser Owner publishes typed holdings costs and the real isolated Agent client restores, reads frozen input and submits its report", () =>
  checkOwnerLoop(true));
