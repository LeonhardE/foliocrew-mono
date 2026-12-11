/** Browser-owned ciphertext and public pins only; every shared mutation is atomic. */
import {
  VaultError,
  type ChannelFollowsAgentSync,
  type HoldingsAgentSync,
  type UserListAgentSync,
} from "./encrypted-types";
export interface EncryptedStorage {
  setArchiveContext?(
    owner: string,
    credentialId: string,
    prfSalt: string,
    archiveIv?: string,
  ): void;
  stageKeyRenewal?(owner: string, record: any): Promise<boolean>;
  updateKeyRenewal?(owner: string, record: any, previous: any): Promise<void>;
  finishKeyRenewal?(
    owner: string,
    pin: any,
    archive: any,
    record: any,
    pending: any,
  ): Promise<void>;
  commitLifecycle?(owner: string, pin: any, archive: any, registryRecord?: any): Promise<void>;
  stageArchiveChange?(owner: string, record: any): Promise<boolean>;
  finishArchiveChange?(
    owner: string,
    pin: any,
    archive: any,
    record: any,
    operationId: string,
  ): Promise<void>;
  discardArchiveChange?(owner: string, pin: any, archive: any, operationId: string): Promise<void>;
  updateArchiveChange?(owner: string, record: any, previous: any): Promise<void>;
  finishArchiveDeletion?(
    owner: string,
    pin: any,
    archive: any,
    registryRecord: any,
    pending: any,
  ): Promise<void>;
  get(key: string): Promise<any>;
  put(key: string, value: any): Promise<void>;
  remove(key: string): Promise<void>;
  insert(key: string, value: any): Promise<boolean>;
  removeOperation(key: string, operationId: string): Promise<boolean>;
  archivePersistentPublication?(
    key: string,
    expected: any,
    fingerprint: string,
    signal?: AbortSignal,
  ): Promise<boolean>;
  reconcileHoldingsOutbox?(
    key: string,
    expected: any,
    signal?: AbortSignal,
    queueAgentSync?: boolean,
  ): Promise<boolean>;
  finishHoldingsAgentSync?(
    owner: string,
    sync: HoldingsAgentSync,
    signal?: AbortSignal,
  ): Promise<void>;
  updateChannelFollowsAgentSync?(
    owner: string,
    vaultId: string,
    marker: ChannelFollowsAgentSync,
    stage: boolean,
    signal?: AbortSignal,
  ): Promise<void>;
  updateWatchlistAgentSync?(
    owner: string,
    vaultId: string,
    marker: UserListAgentSync,
    stage: boolean,
    signal?: AbortSignal,
  ): Promise<void>;
  recoverWatchlistAgentSync?(
    owner: string,
    vaultId: string,
    signal?: AbortSignal,
  ): Promise<UserListAgentSync | null>;
  finishSourceCreation?(key: string, expected: any, signal?: AbortSignal): Promise<boolean>;
  finishSourceMutation?(key: string, expected: any, signal?: AbortSignal): Promise<boolean>;
  stageDevice(key: string, record: any, expected: any, blockedByKey?: string): Promise<boolean>;
  commitVault(owner: string, record: any): Promise<void>;
  list(prefix: string): Promise<{ key: string; value: any }[]>;
  compareTaskRecord(key: string, value: any, expectedRevision: number): Promise<boolean>;
  reconcileTaskOutbox?(key: string, expected: any, signal?: AbortSignal): Promise<boolean>;
  stageUploadCancellation?(key: string, record: any, signal?: AbortSignal): Promise<boolean>;
  finishUploadCancellation?(key: string, expected: any, signal?: AbortSignal): Promise<boolean>;
}
export const holdingsAgentSyncPrefix = (owner: string, vaultId: string) =>
  `${owner}:holdings-agent-sync:${vaultId}:`;
export const channelFollowsAgentSyncKey = (owner: string, vaultId: string) =>
  `${owner}:channel-follows-agent-sync:${vaultId}`;
export const watchlistAgentSyncKey = (owner: string, vaultId: string) =>
  `${owner}:watchlist-agent-sync:${vaultId}`;
const lockedWatchlistAgentSyncKey = (owner: string, vaultId: string) =>
  `${owner}:locked-watchlist-agent-sync:${vaultId}`;
const validRevision = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const validVaultId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);
// Unlike serialization equality, preserve every own field when comparing a saved row.
export const sameEncryptedRecord = (a: any, b: any): boolean => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== b.length) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameEncryptedRecord(a[key], b[key]))
  );
};
const archiveBinding = (archive: any) =>
  archive === null
    ? { deleted: true }
    : {
        credentialId: archive.credentialId,
        prfSalt: archive.prfSalt,
        archiveIv: archive.iv,
      };
const matchesArchive = (binding: any, context: any) =>
  !binding ||
  (binding.credentialId === context.credentialId &&
    binding.prfSalt === context.prfSalt &&
    (!binding.archiveIv || binding.archiveIv === context.archiveIv));
export function assertPinAdvance(current: any, record: any) {
  const pin = record.pin;
  if (!pin || typeof pin.ownerSubject !== "string" || !Array.isArray(record.history))
    throw new VaultError("untrusted_vault");
  if (!current) return;
  if (
    current.ownerSubject !== pin.ownerSubject ||
    current.vaultId !== pin.vaultId ||
    current.rootKeyId !== pin.rootKeyId
  )
    throw new VaultError("untrusted_vault");
  if (
    !Number.isSafeInteger(current.registrySequence) ||
    !Number.isSafeInteger(current.keyEpoch) ||
    (current.registryEpoch ?? 1) > (pin.registryEpoch ?? 1) ||
    current.registrySequence > pin.registrySequence ||
    current.keyEpoch > pin.keyEpoch
  )
    throw new VaultError("rollback_detected");
  if (
    !record.history.some(
      (p: any) =>
        (p.registryEpoch ?? 1) === (current.registryEpoch ?? 1) &&
        p.registrySequence === current.registrySequence &&
        p.checkpointDigest === current.checkpointDigest &&
        p.keyEpoch === current.keyEpoch,
    )
  )
    throw new VaultError("registry_conflict");
}
export class BrowserEncryptedStorage implements EncryptedStorage {
  private database?: Promise<IDBDatabase>;
  async close() {
    if (this.database) (await this.database).close();
    this.database = undefined;
  }
  private archiveContext?: {
    owner: string;
    credentialId: string;
    prfSalt: string;
    archiveIv?: string;
  };
  setArchiveContext(owner: string, credentialId: string, prfSalt: string, archiveIv?: string) {
    this.archiveContext = { owner, credentialId, prfSalt, archiveIv };
  }
  private guarded<T>(
    key: string,
    action: (s: IDBObjectStore, done: (v: T) => void, fail: (e: unknown) => void) => void,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.atomic<T>((s, done, fail) => {
      const context = this.archiveContext;
      if (!context || !key.startsWith(context.owner + ":")) {
        action(s, done, fail);
        return;
      }
      const renewal = s.get(context.owner + ":key-renewal");
      renewal.onsuccess = () => {
        if (renewal.result) fail(new VaultError("key_renewal_pending"));
      };
      const pending = s.get(context.owner + ":archive-change");
      pending.onsuccess = () => {
        if (pending.result) {
          fail(new VaultError("archive_change_pending"));
          return;
        }
        const binding = s.get(context.owner + ":archive-binding");
        binding.onsuccess = () => {
          if (!matchesArchive(binding.result, context)) {
            fail(new VaultError("archive_session_stale"));
            return;
          }
          action(s, done, fail);
        };
      };
    }, signal);
  }
  private lifecycleAdvance(current: any, pin: any) {
    if (
      !pin ||
      !Array.isArray(pin.fingerprints) ||
      pin.fingerprints.length !== pin.lifecycleVersion
    )
      throw new VaultError("untrusted_lifecycle");
    if (
      current &&
      (current.ownerSubject !== pin.ownerSubject ||
        current.vaultId !== pin.vaultId ||
        current.rootKeyId !== pin.rootKeyId ||
        current.lifecycleVersion > pin.lifecycleVersion ||
        current.archiveRevision > pin.archiveRevision ||
        current.fingerprints.some((v: string, i: number) => v !== pin.fingerprints[i]) ||
        (current.lifecycleVersion === pin.lifecycleVersion &&
          current.archiveDigest !== pin.archiveDigest))
    )
      throw new VaultError("rollback_detected");
  }
  commitLifecycle(owner: string, pin: any, archive: any, registryRecord?: any) {
    return this.atomic<void>((s, done, fail) => {
      const req = s.get(owner + ":lifecycle");
      req.onsuccess = () => {
        try {
          if (pin.ownerSubject !== owner || (archive !== null && archive.ownerSubject !== owner))
            throw new VaultError("wrong_account");
          this.lifecycleAdvance(req.result, pin);
          const commit = () => {
            s.put(pin, owner + ":lifecycle");
            // A known archive may advance during a pending operation; its outbox remains intact.
            s.put(archiveBinding(archive), owner + ":archive-binding");
            done();
          };
          if (registryRecord) {
            const previous = s.get(owner + ":pin");
            previous.onsuccess = () => {
              try {
                if (
                  registryRecord.pin?.ownerSubject !== owner ||
                  registryRecord.pin.vaultId !== pin.vaultId ||
                  registryRecord.pin.rootKeyId !== pin.rootKeyId ||
                  Object.keys(registryRecord).some((key) => !["pin", "history"].includes(key))
                )
                  throw new VaultError("untrusted_vault");
                assertPinAdvance(previous.result, registryRecord);
                s.put(registryRecord.pin, owner + ":pin");
                commit();
              } catch (e) {
                fail(e);
              }
            };
          } else commit();
        } catch (e) {
          fail(e);
        }
      };
    });
  }
  stageArchiveChange(owner: string, record: any) {
    return this.atomic<boolean>((s, done, fail) => {
      const deletion = record.profile === "folioview.archive-deletion-candidate.v1";
      const renewal = s.get(owner + ":key-renewal");
      renewal.onsuccess = () => {
        if (renewal.result) fail(new VaultError("key_renewal_pending"));
      };
      if (record.ownerSubject !== owner) {
        fail(new VaultError("wrong_account"));
        return;
      }
      const current = s.get(owner + ":archive-change");
      current.onsuccess = () => {
        if (current.result) {
          done(same(current.result, record));
          return;
        }
        const context = this.archiveContext,
          binding = s.get(owner + ":archive-binding");
        binding.onsuccess = () => {
          if (
            (deletion && (!context || context.owner !== owner)) ||
            (context && !matchesArchive(binding.result, context))
          ) {
            fail(new VaultError("archive_session_stale"));
            return;
          }
          const cursor = s.openCursor(IDBKeyRange.bound(owner + ":", owner + ":\uffff"));
          let blocked = false;
          cursor.onsuccess = () => {
            const row = cursor.result;
            if (row) {
              const key = String(row.key),
                v = row.value;
              const otherVaultBootstrap =
                deletion &&
                v?.ownerSubject === owner &&
                v?.pending?.ownerSubject === owner &&
                v?.pending?.profile === "folioview.pending-device.v1" &&
                v?.pending?.kind === "bootstrap" &&
                typeof v?.pending?.vaultId === "string" &&
                v.pending.vaultId !== record.vaultId;
              if (
                (key.includes(":pending-device:") && !otherVaultBootstrap) ||
                key.includes(":device-change:") ||
                key.includes(":agent-registration:") ||
                key.includes(":agent-approval:") ||
                key.includes(":agent-preparation:") ||
                key.includes(":persistent-owner:") ||
                (key.includes(":task-draft:") && !v.deleted) ||
                (deletion &&
                  [
                    ":outbox:",
                    ":task-outbox:",
                    ":upload-cancellation:",
                    ":source-create:",
                    ":source-mutation:",
                  ].some((part) => key.includes(part)))
              )
                blocked = true;
              row.continue();
            } else if (blocked) fail(new VaultError("archive_local_pending"));
            else {
              s.put(record, owner + ":archive-change");
              done(true);
            }
          };
        };
      };
    });
  }
  finishArchiveChange(owner: string, pin: any, archive: any, record: any, operationId: string) {
    return this.atomic<void>((s, done, fail) => {
      const pending = s.get(owner + ":archive-change");
      pending.onsuccess = () => {
        if (pending.result?.operationId !== operationId) {
          fail(new VaultError("operation_conflict"));
          return;
        }
        const current = s.get(owner + ":lifecycle");
        current.onsuccess = () => {
          try {
            this.lifecycleAdvance(current.result, pin);
            const pinRead = s.get(owner + ":pin");
            pinRead.onsuccess = () => {
              try {
                assertPinAdvance(pinRead.result, record);
                if (record.device)
                  s.put(
                    { ownerSubject: owner, device: record.device },
                    owner + ":device:" + pin.vaultId,
                  );
                else s.delete(owner + ":device:" + pin.vaultId);
                s.put(record.pin, owner + ":pin");
                s.put(pin, owner + ":lifecycle");
                s.put(archiveBinding(archive), owner + ":archive-binding");
                s.delete(owner + ":archive-change");
                done();
              } catch (e) {
                fail(e);
              }
            };
          } catch (e) {
            fail(e);
          }
        };
      };
    });
  }
  finishArchiveDeletion(owner: string, pin: any, archive: any, registryRecord: any, pending: any) {
    return this.atomic<void>((s, done, fail) => {
      const read = s.get(owner + ":archive-change");
      read.onsuccess = () => {
        if (
          pending?.ownerSubject !== owner ||
          pending?.profile !== "folioview.archive-deletion-candidate.v1" ||
          !sameEncryptedRecord(read.result, pending)
        ) {
          fail(new VaultError("operation_conflict"));
          return;
        }
        const previous = s.get(owner + ":lifecycle"),
          root = s.get(owner + ":pin");
        previous.onsuccess = () => {
          root.onsuccess = () => {
            try {
              if (
                pin.ownerSubject !== owner ||
                registryRecord.pin?.ownerSubject !== owner ||
                pin.vaultId !== pending.vaultId ||
                pin.rootKeyId !== pending.rootKeyId ||
                registryRecord.pin.vaultId !== pin.vaultId ||
                registryRecord.pin.rootKeyId !== pin.rootKeyId
              )
                throw new VaultError("wrong_account");
              this.lifecycleAdvance(previous.result, pin);
              assertPinAdvance(root.result, registryRecord);
              s.put(pin, owner + ":lifecycle");
              s.put(registryRecord.pin, owner + ":pin");
              s.put(archiveBinding(archive), owner + ":archive-binding");
              s.delete(owner + ":archive-change");
              done();
            } catch (e) {
              fail(e);
            }
          };
        };
      };
    });
  }
  discardArchiveChange(owner: string, pin: any, archive: any, operationId: string) {
    return this.atomic<void>((s, done, fail) => {
      const pending = s.get(owner + ":archive-change");
      pending.onsuccess = () => {
        if (pending.result?.operationId !== operationId) {
          fail(new VaultError("operation_conflict"));
          return;
        }
        const current = s.get(owner + ":lifecycle");
        current.onsuccess = () => {
          try {
            this.lifecycleAdvance(current.result, pin);
            s.put(pin, owner + ":lifecycle");
            s.put(archiveBinding(archive), owner + ":archive-binding");
            s.delete(owner + ":archive-change");
            done();
          } catch (e) {
            fail(e);
          }
        };
      };
    });
  }
  updateArchiveChange(owner: string, record: any, previous: any) {
    return this.atomic<void>((s, done, fail) => {
      const req = s.get(owner + ":archive-change");
      req.onsuccess = () => {
        if (record.ownerSubject !== owner || !same(req.result, previous)) {
          fail(new VaultError("operation_conflict"));
          return;
        }
        s.put(record, owner + ":archive-change");
        done();
      };
    });
  }
  stageKeyRenewal(owner: string, record: any) {
    return this.atomic<boolean>((s, done, fail) => {
      if (record.ownerSubject !== owner || !record.operationId || !record.pending) {
        fail(new VaultError("wrong_account"));
        return;
      }
      const current = s.get(owner + ":key-renewal");
      current.onsuccess = () => {
        if (current.result) {
          done(same(current.result, record));
          return;
        }
        const binding = s.get(owner + ":archive-binding");
        binding.onsuccess = () => {
          if (
            !this.archiveContext ||
            this.archiveContext.owner !== owner ||
            !matchesArchive(binding.result, this.archiveContext)
          ) {
            fail(new VaultError("archive_session_stale"));
            return;
          }
          const cursor = s.openCursor(IDBKeyRange.bound(owner + ":", owner + ":\uffff"));
          let blocked = false;
          cursor.onsuccess = () => {
            const row = cursor.result;
            if (row) {
              const key = String(row.key),
                v = row.value;
              // A different vault's unfinished bootstrap cannot replace the current
              // server vault. Preserve it, but do not let it prevent this renewal.
              const otherVaultBootstrap =
                v?.ownerSubject === owner &&
                v?.pending?.ownerSubject === owner &&
                v?.pending?.profile === "folioview.pending-device.v1" &&
                v?.pending?.kind === "bootstrap" &&
                typeof v?.pending?.vaultId === "string" &&
                v.pending.vaultId !== record.vaultId &&
                key === owner + ":pending-device:" + v.pending.vaultId;
              if (
                key === owner + ":archive-change" ||
                (key.includes(":pending-device:") && !otherVaultBootstrap) ||
                key.includes(":device-change:") ||
                key.includes(":agent-registration:") ||
                key.includes(":agent-approval:") ||
                key.includes(":agent-preparation:") ||
                key.includes(":persistent-owner:") ||
                key.includes(":outbox:") ||
                key.includes(":upload-cancellation:") ||
                (key.includes(":task-outbox:") && !v.deleted)
              )
                blocked = true;
              row.continue();
            } else if (blocked) fail(new VaultError("key_renewal_local_pending"));
            else {
              s.put(record, owner + ":key-renewal");
              done(true);
            }
          };
        };
      };
    });
  }
  updateKeyRenewal(owner: string, record: any, previous: any) {
    return this.atomic<void>((s, done, fail) => {
      const current = s.get(owner + ":key-renewal");
      current.onsuccess = () => {
        if (
          record.ownerSubject !== owner ||
          record.vaultId !== previous.vaultId ||
          record.operationId !== previous.operationId ||
          !same(current.result, previous)
        ) {
          fail(new VaultError("operation_conflict"));
          return;
        }
        s.put(record, owner + ":key-renewal");
        done();
      };
    });
  }
  finishKeyRenewal(owner: string, pin: any, archive: any, record: any, pending: any) {
    return this.atomic<void>((s, done, fail) => {
      const current = s.get(owner + ":key-renewal");
      current.onsuccess = () => {
        if (
          !same(current.result, pending) ||
          pending.ownerSubject !== owner ||
          pin.ownerSubject !== owner ||
          archive.ownerSubject !== owner ||
          record.pin?.ownerSubject !== owner ||
          pin.vaultId !== pending.vaultId ||
          record.pin.vaultId !== pin.vaultId ||
          archive.vaultId !== pin.vaultId ||
          record.pin.rootKeyId !== pin.rootKeyId ||
          archive.rootKeyId !== pin.rootKeyId
        ) {
          fail(new VaultError("operation_conflict"));
          return;
        }
        const previousLife = s.get(owner + ":lifecycle");
        previousLife.onsuccess = () => {
          try {
            this.lifecycleAdvance(previousLife.result, pin);
            const previousPin = s.get(owner + ":pin");
            previousPin.onsuccess = () => {
              try {
                assertPinAdvance(previousPin.result, record);
                if (record.device)
                  s.put(
                    { ownerSubject: owner, device: record.device },
                    owner + ":device:" + pin.vaultId,
                  );
                else s.delete(owner + ":device:" + pin.vaultId);
                s.put(record.pin, owner + ":pin");
                s.put(pin, owner + ":lifecycle");
                s.put(archiveBinding(archive), owner + ":archive-binding");
                s.delete(owner + ":key-renewal");
                done();
              } catch (e) {
                fail(e);
              }
            };
          } catch (e) {
            fail(e);
          }
        };
      };
    });
  }
  private open() {
    if (typeof indexedDB === "undefined") throw new VaultError("storage_unavailable");
    return (this.database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("folioview.encrypted.v1", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("records"))
          request.result.createObjectStore("records");
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(new VaultError("storage_unavailable"));
      request.onblocked = () => reject(new VaultError("storage_unavailable"));
    }));
  }
  private async atomic<T>(
    action: (store: IDBObjectStore, done: (v: T) => void, fail: (e: unknown) => void) => void,
    signal?: AbortSignal,
  ): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction("records", "readwrite");
      let result: T;
      let error: unknown;
      const fail = (e: unknown) => {
        error = e;
        tx.abort();
      };
      const abort = () => {
        try {
          fail(new VaultError("locked"));
        } catch (failure) {
          // Completion may precede delivery of oncomplete. A finished transaction
          // cannot be rolled back; let its existing handlers settle normally.
          if (!(failure instanceof Error) || failure.name !== "InvalidStateError") throw failure;
        }
      };
      const cleanup = () => signal?.removeEventListener("abort", abort);
      tx.oncomplete = () => {
        cleanup();
        resolve(result);
      };
      tx.onabort = tx.onerror = () => {
        cleanup();
        reject(error instanceof VaultError ? error : new VaultError("storage_unavailable"));
      };
      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
      try {
        action(
          tx.objectStore("records"),
          (v) => {
            result = v;
          },
          fail,
        );
      } catch (e) {
        fail(e);
      }
    });
  }
  async get(key: string) {
    const db = await this.open();
    return new Promise<any>((resolve, reject) => {
      const tx = db.transaction("records", "readonly"),
        req = tx.objectStore("records").get(key);
      let result: any;
      req.onsuccess = () => {
        result = req.result;
      };
      tx.oncomplete = () => resolve(result ?? null);
      tx.onabort = tx.onerror = () => reject(new VaultError("storage_unavailable"));
    });
  }
  async put(key: string, value: any) {
    await this.guarded<void>(key, (s, done) => {
      s.put(value, key);
      done();
    });
  }
  async list(prefix: string) {
    const db = await this.open();
    return new Promise<{ key: string; value: any }[]>((resolve, reject) => {
      const tx = db.transaction("records", "readonly"),
        rows: { key: string; value: any }[] = [];
      const req = tx
        .objectStore("records")
        .openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff"));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          rows.push({ key: String(cursor.key), value: cursor.value });
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve(rows);
      tx.onabort = tx.onerror = () => reject(new VaultError("storage_unavailable"));
    });
  }
  compareTaskRecord(key: string, value: any, expectedRevision: number) {
    return this.guarded<boolean>(key, (s, done, fail) => {
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 ||
        value?.revision !== expectedRevision + 1
      ) {
        fail(new VaultError("operation_conflict"));
        return;
      }
      const req = s.get(key);
      req.onsuccess = () => {
        if ((req.result?.revision ?? 0) !== expectedRevision) {
          done(false);
          return;
        }
        s.put(value, key);
        done(true);
      };
    });
  }
  private uploadCancellationBinding(key: string, record: any) {
    const context = this.archiveContext;
    const id = (v: any) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
    const fields = ["ownerSubject", "vaultId", "kind", "slot", "originalKey", "original", "packet"];
    if (
      !context ||
      !record ||
      Object.keys(record).length !== fields.length ||
      fields.some((f) => !Object.hasOwn(record, f)) ||
      record.ownerSubject !== context.owner ||
      !id(record.vaultId) ||
      !id(record.slot) ||
      !["task", "holdings"].includes(record.kind) ||
      record.packet?.kind !== record.kind ||
      record.original?.ownerSubject !== context.owner ||
      record.original?.vaultId !== record.vaultId ||
      key !==
        `${context.owner}:upload-cancellation:${record.vaultId}:${record.kind}:${record.slot}` ||
      record.originalKey !==
        (record.kind === "task"
          ? `${context.owner}:task-outbox:${record.vaultId}:${record.slot}`
          : `${context.owner}:outbox:${record.slot}`) ||
      (record.kind === "task"
        ? record.original.pending?.taskId !== record.slot ||
          record.original.kind !== "outbox" ||
          record.original.slot !== record.slot ||
          !Number.isSafeInteger(record.original.revision) ||
          record.original.revision < 1 ||
          !Number.isSafeInteger(record.original.revision + 1) ||
          record.original.deleted === true
        : record.original.pending?.source?.resourceRef?.resourceId !== record.slot)
    )
      throw new VaultError("wrong_account");
    return context;
  }
  stageUploadCancellation(key: string, record: any, signal?: AbortSignal) {
    const expected = structuredClone(record),
      context = this.uploadCancellationBinding(key, expected);
    return this.guarded<boolean>(
      key,
      (s, done, fail) => {
        const prior = s.get(key);
        prior.onsuccess = () => {
          if (this.archiveContext !== context) {
            fail(new VaultError("archive_session_stale"));
            return;
          }
          if (prior.result !== undefined) {
            done(sameEncryptedRecord(prior.result, expected));
            return;
          }
          const original = s.get(expected.originalKey);
          original.onsuccess = () => {
            if (this.archiveContext !== context) {
              fail(new VaultError("archive_session_stale"));
              return;
            }
            if (!sameEncryptedRecord(original.result, expected.original)) {
              done(false);
              return;
            }
            s.put(expected, key);
            done(true);
          };
        };
      },
      signal,
    );
  }
  finishUploadCancellation(key: string, expected: any, signal?: AbortSignal) {
    const record = structuredClone(expected),
      context = this.uploadCancellationBinding(key, record);
    return this.guarded<boolean>(
      key,
      (s, done, fail) => {
        const saved = s.get(key);
        saved.onsuccess = () => {
          if (this.archiveContext !== context) {
            fail(new VaultError("archive_session_stale"));
            return;
          }
          if (!sameEncryptedRecord(saved.result, record)) {
            done(false);
            return;
          }
          const original = s.get(record.originalKey);
          original.onsuccess = () => {
            if (this.archiveContext !== context) {
              fail(new VaultError("archive_session_stale"));
              return;
            }
            // Preserve another tab's newer upload. Only this proven terminal cancellation is cleared.
            if (sameEncryptedRecord(original.result, record.original)) {
              if (record.kind === "task")
                s.put(
                  {
                    ownerSubject: record.ownerSubject,
                    vaultId: record.vaultId,
                    kind: "outbox",
                    slot: record.slot,
                    revision: record.original.revision + 1,
                    deleted: true,
                  },
                  record.originalKey,
                );
              else s.delete(record.originalKey);
            } else if (
              original.result &&
              (original.result.ownerSubject !== context.owner ||
                original.result.vaultId !== record.vaultId)
            ) {
              fail(new VaultError("wrong_account"));
              return;
            }
            s.delete(key);
            done(true);
          };
        };
      },
      signal,
    );
  }
  reconcileTaskOutbox(key: string, expected: any, signal?: AbortSignal) {
    const context = this.archiveContext,
      row = structuredClone(expected),
      identifier = (value: any) =>
        typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
    if (
      !context ||
      row?.ownerSubject !== context.owner ||
      !identifier(row?.vaultId) ||
      !identifier(row?.slot) ||
      row?.kind !== "outbox" ||
      !Number.isSafeInteger(row?.revision) ||
      row.revision < 1 ||
      !Number.isSafeInteger(row.revision + 1) ||
      row?.pending?.taskId !== row.slot ||
      Object.keys(row).length !== 6 ||
      !["ownerSubject", "vaultId", "slot", "kind", "revision", "pending"].every((name) =>
        Object.hasOwn(row, name),
      ) ||
      key !== context.owner + ":task-outbox:" + row.vaultId + ":" + row.slot
    )
      return Promise.reject(new VaultError("wrong_account"));
    return this.guarded<boolean>(
      key,
      (s, done, fail) => {
        const req = s.get(key);
        req.onsuccess = () => {
          try {
            if (this.archiveContext !== context) {
              fail(new VaultError("archive_session_stale"));
              return;
            }
            if (!sameEncryptedRecord(req.result, row)) {
              done(false);
              return;
            }
            s.put(
              {
                ownerSubject: row.ownerSubject,
                vaultId: row.vaultId,
                slot: row.slot,
                kind: "outbox",
                revision: row.revision + 1,
                deleted: true,
              },
              key,
            );
            done(true);
          } catch (error) {
            fail(error);
          }
        };
      },
      signal,
    );
  }
  async remove(key: string) {
    await this.guarded<void>(key, (s, done) => {
      s.delete(key);
      done();
    });
  }
  insert(key: string, value: any) {
    return this.guarded<boolean>(key, (s, done) => {
      const req = s.get(key);
      req.onsuccess = () => {
        if (req.result !== undefined) {
          done(false);
          return;
        }
        s.put(value, key);
        done(true);
      };
    });
  }
  removeOperation(key: string, operationId: string) {
    return this.guarded<boolean>(key, (s, done) => {
      const req = s.get(key);
      req.onsuccess = () => {
        if (req.result === undefined) {
          done(true);
          return;
        }
        if (req.result.pending?.operationId !== operationId) {
          done(false);
          return;
        }
        s.delete(key);
        done(true);
      };
    });
  }
  archivePersistentPublication(
    key: string,
    expected: any,
    fingerprint: string,
    signal?: AbortSignal,
  ) {
    const context = this.archiveContext,
      validId = (value: unknown) =>
        typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
    if (
      !context ||
      expected?.ownerSubject !== context.owner ||
      !validId(expected?.vaultId) ||
      !validId(expected?.connectionId) ||
      !validId(expected?.clientId) ||
      expected?.kind !== "publication" ||
      !/^[A-Za-z0-9_-]{22,128}$/.test(expected?.pending?.operationId ?? "") ||
      !/^[a-f0-9]{64}$/.test(fingerprint) ||
      Object.keys(expected).sort().join(",") !==
        "clientId,connectionId,kind,ownerSubject,pending,vaultId" ||
      key !== `${context.owner}:persistent-owner:${expected.vaultId}:${expected.connectionId}`
    )
      return Promise.reject(new VaultError("wrong_account"));
    const archiveKey = `${context.owner}:persistent-superseded:${expected.vaultId}:${expected.pending.operationId}:${fingerprint}`;
    return this.guarded<boolean>(
      key,
      (s, done, fail) => {
        const original = s.get(key);
        original.onsuccess = () => {
          if (this.archiveContext !== context) {
            fail(new VaultError("archive_session_stale"));
            return;
          }
          // Same operation IDs can be rebased by another tab. Compare all sealed
          // bytes before archiving and clearing, in one cancellable transaction.
          if (!sameEncryptedRecord(original.result, expected)) {
            done(false);
            return;
          }
          const archive = s.get(archiveKey);
          archive.onsuccess = () => {
            if (this.archiveContext !== context) {
              fail(new VaultError("archive_session_stale"));
              return;
            }
            if (archive.result !== undefined && !sameEncryptedRecord(archive.result, expected)) {
              fail(new VaultError("operation_conflict"));
              return;
            }
            if (archive.result === undefined) s.put(expected, archiveKey);
            s.delete(key);
            done(true);
          };
        };
      },
      signal,
    );
  }
  reconcileHoldingsOutbox(
    key: string,
    expected: any,
    signal?: AbortSignal,
    queueAgentSync = false,
  ) {
    const context = this.archiveContext,
      source = expected?.pending?.source?.resourceRef;
    if (
      !context ||
      expected?.ownerSubject !== context.owner ||
      typeof expected?.vaultId !== "string" ||
      !expected.vaultId ||
      source?.kind !== "holdings" ||
      source.sourceService !== "portfolio" ||
      typeof source.resourceId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(source.resourceId) ||
      key !== context.owner + ":outbox:" + source.resourceId ||
      Object.keys(expected).length !== 3 ||
      !Object.hasOwn(expected, "pending")
    )
      return Promise.reject(new VaultError("wrong_account"));
    return this.guarded<boolean>(
      key,
      (s, done, fail) => {
        const req = s.get(key);
        req.onsuccess = () => {
          try {
            if (this.archiveContext !== context) {
              fail(new VaultError("archive_session_stale"));
              return;
            }
            if (!sameEncryptedRecord(req.result, expected)) {
              done(false);
              return;
            }
            if (!queueAgentSync) {
              s.delete(key);
              done(true);
              return;
            }
            // The source is already committed. Keep a public revision pointer and remove
            // the upload ciphertext in the same archive-fenced IndexedDB transaction.
            const cancel = s.get(
              `${context.owner}:upload-cancellation:${expected.vaultId}:holdings:${source.resourceId}`,
            );
            cancel.onsuccess = () => {
              if (this.archiveContext !== context) {
                fail(new VaultError("archive_session_stale"));
                return;
              }
              if (cancel.result) {
                fail(new VaultError("upload_cancellation_pending"));
                return;
              }
              const marker: HoldingsAgentSync = {
                vaultId: expected.vaultId,
                source: expected.pending.source,
                revision: expected.pending.expectedRevision + 1,
              };
              const markerKey =
                holdingsAgentSyncPrefix(context.owner, marker.vaultId) + source.resourceId;
              const previous = s.get(markerKey);
              previous.onsuccess = () => {
                if (this.archiveContext !== context) {
                  fail(new VaultError("archive_session_stale"));
                  return;
                }
                const existing = previous.result;
                if (
                  existing?.source?.resourceRef?.incarnation !== source.incarnation ||
                  existing.source.sourceEpoch < marker.source.sourceEpoch ||
                  (existing.source.sourceEpoch === marker.source.sourceEpoch &&
                    existing.revision <= marker.revision)
                ) {
                  s.put(marker, markerKey);
                }
                s.delete(key);
                done(true);
              };
            };
          } catch (error) {
            fail(error);
          }
        };
      },
      signal,
    );
  }
  finishHoldingsAgentSync(owner: string, expected: HoldingsAgentSync, signal?: AbortSignal) {
    const context = this.archiveContext;
    if (!context || owner !== context.owner) return Promise.reject(new VaultError("wrong_account"));
    const key =
      holdingsAgentSyncPrefix(owner, expected.vaultId) + expected.source.resourceRef.resourceId;
    return this.guarded<void>(
      key,
      (store, done, fail) => {
        const read = store.get(key);
        read.onsuccess = () => {
          if (this.archiveContext !== context) {
            fail(new VaultError("archive_session_stale"));
            return;
          }
          if (sameEncryptedRecord(read.result, expected)) store.delete(key);
          done();
        };
      },
      signal,
    );
  }
  updateChannelFollowsAgentSync(
    owner: string,
    vaultId: string,
    marker: ChannelFollowsAgentSync,
    stage: boolean,
    signal?: AbortSignal,
  ) {
    return this.updateUserListAgentSync(
      owner,
      channelFollowsAgentSyncKey(owner, vaultId),
      marker,
      stage,
      signal,
    );
  }
  updateWatchlistAgentSync(
    owner: string,
    vaultId: string,
    marker: UserListAgentSync,
    stage: boolean,
    signal?: AbortSignal,
  ) {
    return this.updateUserListAgentSync(
      owner,
      watchlistAgentSyncKey(owner, vaultId),
      marker,
      stage,
      signal,
    );
  }
  // A Market save may finish without loading or unlocking the private workspace.
  // This slot can carry a server-confirmed revision for a previously pinned vault.
  stageLockedWatchlistAgentSync(
    owner: string,
    revision: number,
    expectedVaultId?: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (!/^[a-f0-9]{64}$/.test(owner) || !validRevision(revision))
      return Promise.reject(new VaultError("invalid_data"));
    return this.atomic<string | null>((store, done) => {
      const pin = store.get(owner + ":pin");
      const lifecycle = store.get(owner + ":lifecycle");
      const binding = store.get(owner + ":archive-binding");
      const pending = store.get(owner + ":archive-change");
      pending.onsuccess = () => {
        const verified = pin.result;
        const known = lifecycle.result;
        const vaultId = verified?.vaultId;
        if (
          verified?.ownerSubject !== owner ||
          !validVaultId(vaultId) ||
          typeof verified.rootKeyId !== "string" ||
          !verified.rootKeyId ||
          (expectedVaultId !== undefined && vaultId !== expectedVaultId) ||
          binding.result?.deleted === true ||
          pending.result ||
          (known &&
            (known.ownerSubject !== owner ||
              known.vaultId !== vaultId ||
              known.rootKeyId !== verified.rootKeyId))
        ) {
          done(null);
          return;
        }
        const key = lockedWatchlistAgentSyncKey(owner, vaultId);
        const read = store.get(key);
        read.onsuccess = () => {
          const previous = read.result;
          if (
            previous?.rootKeyId !== verified.rootKeyId ||
            !validRevision(previous.revision) ||
            previous.revision < revision
          )
            store.put({ rootKeyId: verified.rootKeyId, revision }, key);
          done(vaultId);
        };
      };
    }, signal);
  }
  recoverWatchlistAgentSync(owner: string, vaultId: string, signal?: AbortSignal) {
    const context = this.archiveContext;
    if (!context || owner !== context.owner || !validVaultId(vaultId))
      return Promise.reject(new VaultError("wrong_account"));
    const key = watchlistAgentSyncKey(owner, vaultId);
    const lockedKey = lockedWatchlistAgentSyncKey(owner, vaultId);
    return this.guarded<UserListAgentSync | null>(
      key,
      (store, done, fail) => {
        const stored = store.get(key);
        const pin = store.get(owner + ":pin");
        const staged = store.get(lockedKey);
        staged.onsuccess = () => {
          if (this.archiveContext !== context) {
            fail(new VaultError("archive_session_stale"));
            return;
          }
          const current = stored.result;
          const marker: UserListAgentSync | null =
            validRevision(current?.revision) && typeof current.confirmed === "boolean"
              ? { revision: current.revision, confirmed: current.confirmed }
              : null;
          const deferred = staged.result;
          if (
            !validRevision(deferred?.revision) ||
            typeof deferred.rootKeyId !== "string" ||
            pin.result?.ownerSubject !== owner ||
            pin.result.vaultId !== vaultId ||
            pin.result.rootKeyId !== deferred.rootKeyId
          ) {
            done(marker);
            return;
          }
          // Merge and clear in the same transaction so a second tab's save cannot be lost.
          store.delete(lockedKey);
          if (marker && marker.revision > deferred.revision) {
            done(marker);
            return;
          }
          const confirmed = { revision: deferred.revision, confirmed: true };
          store.put(confirmed, key);
          done(confirmed);
        };
      },
      signal,
    );
  }
  private updateUserListAgentSync(
    owner: string,
    key: string,
    marker: UserListAgentSync,
    stage: boolean,
    signal?: AbortSignal,
  ) {
    const context = this.archiveContext;
    if (!context || owner !== context.owner) return Promise.reject(new VaultError("wrong_account"));
    return this.guarded<void>(
      key,
      (store, done, fail) => {
        const read = store.get(key);
        read.onsuccess = () => {
          if (this.archiveContext !== context) {
            fail(new VaultError("archive_session_stale"));
            return;
          }
          const stored = read.result;
          const storedRevision = stored?.revision;
          if (
            stage &&
            (!Number.isSafeInteger(storedRevision) ||
              storedRevision < marker.revision ||
              (storedRevision === marker.revision && !stored.confirmed && marker.confirmed))
          )
            store.put(marker, key);
          if (!stage && sameEncryptedRecord(stored, marker)) store.delete(key);
          done();
        };
      },
      signal,
    );
  }
  finishSourceCreation(key: string, expected: any, signal?: AbortSignal) {
    const context = this.archiveContext;
    if (
      !context ||
      expected?.ownerSubject !== context.owner ||
      typeof expected?.vaultId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(expected.vaultId) ||
      typeof expected?.pending?.sourceId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(expected.pending.sourceId) ||
      key !== context.owner + ":source-create:" + expected.vaultId ||
      Object.keys(expected).length !== 3 ||
      !Object.hasOwn(expected, "pending")
    )
      return Promise.reject(new VaultError("wrong_account"));
    return this.finishPublicSourceControl(key, expected, context, signal);
  }
  private finishPublicSourceControl(
    key: string,
    expected: any,
    context: any,
    signal?: AbortSignal,
  ) {
    return this.atomic<boolean>((s, done, fail) => {
      const req = s.get(key);
      req.onsuccess = () => {
        if (this.archiveContext !== context) {
          fail(new VaultError("archive_session_stale"));
          return;
        }
        if (!sameEncryptedRecord(req.result, expected)) {
          done(false);
          return;
        }
        s.delete(key);
        done(true);
      };
    }, signal);
  }
  /** ACK cleanup only: public controls survive renewal/archive/device changes. */
  finishSourceMutation(key: string, expected: any, signal?: AbortSignal) {
    const context = this.archiveContext,
      source = expected?.pending?.source?.resourceRef;
    if (
      !context ||
      expected?.ownerSubject !== context.owner ||
      typeof expected?.vaultId !== "string" ||
      !expected.vaultId ||
      source?.kind !== "holdings" ||
      source.sourceService !== "portfolio" ||
      typeof source.resourceId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(source.resourceId) ||
      key !== context.owner + ":source-mutation:" + source.resourceId ||
      Object.keys(expected).length !== 3 ||
      !Object.hasOwn(expected, "pending")
    )
      return Promise.reject(new VaultError("wrong_account"));
    return this.finishPublicSourceControl(key, expected, context, signal);
  }
  stageDevice(key: string, record: any, expected: any, blockedByKey?: string) {
    return this.guarded<boolean>(key, (s, done) => {
      const stage = () => {
        const req = s.get(key);
        req.onsuccess = () => {
          const current = req.result?.pending ?? null;
          if (!same(current, expected ?? null) && !same(current, record.pending)) {
            done(false);
            return;
          }
          s.put(record, key);
          done(true);
        };
      };
      if (blockedByKey) {
        const blocked = s.get(blockedByKey);
        blocked.onsuccess = () => (blocked.result === undefined ? stage() : done(false));
      } else stage();
    });
  }
  async commitVault(owner: string, record: any) {
    await this.guarded<void>(owner + ":pin", (s, done, fail) => {
      const pinKey = owner + ":pin",
        pendingKey = owner + ":pending-device:" + record.pin.vaultId;
      const req = s.get(pinKey);
      req.onsuccess = () => {
        try {
          if (record.pin.ownerSubject !== owner) throw new VaultError("wrong_account");
          assertPinAdvance(req.result, record);
          const commit = () => {
            // Historical reads only advance public pins. Explicit promotion is
            // separately fenced against another tab's different local device.
            if (record.device !== undefined)
              s.put(
                { ownerSubject: owner, device: record.device },
                owner + ":device:" + record.pin.vaultId,
              );
            s.put(record.pin, pinKey);
            const pending = s.get(pendingKey);
            pending.onsuccess = () => {
              if (record.pending && same(pending.result?.pending, record.pending))
                s.delete(pendingKey);
              done();
            };
          };
          if (record.device !== undefined && record.deviceReplacementKeyIds !== undefined) {
            const ids = record.deviceReplacementKeyIds;
            if (
              !Array.isArray(ids) ||
              ids.length !== 2 ||
              ids.some((id: unknown) => typeof id !== "string")
            )
              throw new VaultError("operation_conflict");
            const existing = s.get(owner + ":device:" + record.pin.vaultId);
            existing.onsuccess = () => {
              const old = existing.result?.device;
              if (
                old &&
                !same(old, record.device) &&
                !same([old.signingKeyId, old.encryptionKeyId].sort(), [...ids].sort())
              ) {
                fail(new VaultError("operation_conflict"));
                return;
              }
              commit();
            };
          } else commit();
        } catch (e) {
          fail(e);
        }
      };
    });
  }
}

/** Ephemeral 2-split encrypted unlock session (non-extractable IDB key + sessionStorage ciphertext). */

export const SESSION_STORAGE_KEY = "folioview.unlock-session.v1";
export const UNLOCK_IDB_NAME = "folioview.unlock-session.v1";
export const UNLOCK_IDB_STORE = "keys";
export const UNLOCK_IDB_SLOT_KEY = "active";
export const UNLOCK_SESSION_IDLE_TTL_MS = 2 * 60 * 60 * 1000;
export const UNLOCK_SESSION_HARD_TTL_MS = 8 * 60 * 60 * 1000;
export const UNLOCK_BROADCAST_PREFIX = "folioview-owner-unlock-bc-v1:";

const unlockUtf8 = new TextEncoder();

type CachedSessionRecord = {
  v: 1;
  keyId: string;
  ownerSubject: string;
  vaultId: string;
  rootKeyId: string;
  credentialId: string;
  prfSalt: string;
  archiveIv: string;
  issuedAt: number;
  hardExpiresAt: number;
  idleExpiresAt: number;
  iv: string;
  ciphertext: string;
};

type CachedKeyRow = {
  keyId: string;
  key: CryptoKey;
  ownerSubject: string;
  hardExpiresAt: number;
};

function cacheB64(bytes: Uint8Array): string {
  let s = "";
  for (const byte of bytes) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function cacheUnb64(value: string, max = 4096): Uint8Array | null {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > max * 2 ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  )
    return null;
  try {
    const out = Uint8Array.from(
      atob(
        value
          .replace(/-/g, "+")
          .replace(/_/g, "/")
          .padEnd(Math.ceil(value.length / 4) * 4, "="),
      ),
      (c) => c.charCodeAt(0),
    );
    return out.length <= max && cacheB64(out) === value ? out : null;
  } catch {
    return null;
  }
}

function buildUnlockCacheAad(fields: {
  v: 1;
  keyId: string;
  ownerSubject: string;
  vaultId: string;
  rootKeyId: string;
  credentialId: string;
  prfSalt: string;
  archiveIv: string;
  issuedAt: number;
  hardExpiresAt: number;
}): Uint8Array {
  return unlockUtf8.encode(
    JSON.stringify({
      v: fields.v,
      keyId: fields.keyId,
      ownerSubject: fields.ownerSubject,
      vaultId: fields.vaultId,
      rootKeyId: fields.rootKeyId,
      credentialId: fields.credentialId,
      prfSalt: fields.prfSalt,
      archiveIv: fields.archiveIv,
      issuedAt: fields.issuedAt,
      hardExpiresAt: fields.hardExpiresAt,
    }),
  );
}

function openUnlockKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(UNLOCK_IDB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(UNLOCK_IDB_STORE))
        request.result.createObjectStore(UNLOCK_IDB_STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("idb_unavailable"));
    request.onblocked = () => reject(new Error("idb_blocked"));
  });
}

async function runUnlockKeyIdb<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore, done: (value: T) => void, fail: (err: unknown) => void) => void,
): Promise<T> {
  const db = await openUnlockKeyDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      const done = (value: T) => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      const fail = (err: unknown) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
      const tx = db.transaction(UNLOCK_IDB_STORE, mode);
      tx.onerror = () => fail(tx.error ?? new Error("idb_tx_failed"));
      tx.onabort = () => fail(tx.error ?? new Error("idb_tx_aborted"));
      action(tx.objectStore(UNLOCK_IDB_STORE), done, fail);
    });
  } finally {
    db.close();
  }
}

export function supportsUnlockSessionCache(): boolean {
  if (
    typeof window === "undefined" ||
    typeof indexedDB === "undefined" ||
    typeof crypto === "undefined" ||
    !crypto.subtle
  )
    return false;
  try {
    void window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export async function clearUnlockSessionCache(): Promise<void> {
  try {
    if (typeof window !== "undefined") window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors (e.g., restricted private browsing contexts).
  }
  if (typeof indexedDB === "undefined") return;
  try {
    await runUnlockKeyIdb<void>("readwrite", (store, done, fail) => {
      const req = store.clear();
      req.onsuccess = () => done();
      req.onerror = () => fail(req.error);
    });
  } catch {
    // Best-effort cleanup.
  }
}

export async function saveUnlockSessionCache(args: {
  ownerSubject: string;
  vaultId: string;
  rootKeyId: string;
  credentialId: string;
  prfSalt: string;
  archiveIv: string;
  secretBytes: Uint8Array;
  nowMs?: number;
  isCancelled?: () => boolean;
}): Promise<void> {
  if (!supportsUnlockSessionCache() || args.secretBytes.byteLength !== 32 || args.isCancelled?.())
    return;
  const now = args.nowMs ?? Date.now();
  const issuedAt = Math.floor(now);
  const hardExpiresAt = issuedAt + UNLOCK_SESSION_HARD_TTL_MS;
  const idleExpiresAt = Math.min(hardExpiresAt, issuedAt + UNLOCK_SESSION_IDLE_TTL_MS);
  const keyId = cacheB64(crypto.getRandomValues(new Uint8Array(16)));
  try {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    if (args.isCancelled?.()) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aad = buildUnlockCacheAad({
      v: 1,
      keyId,
      ownerSubject: args.ownerSubject,
      vaultId: args.vaultId,
      rootKeyId: args.rootKeyId,
      credentialId: args.credentialId,
      prfSalt: args.prfSalt,
      archiveIv: args.archiveIv,
      issuedAt,
      hardExpiresAt,
    });
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad as BufferSource },
      key,
      args.secretBytes as BufferSource,
    );
    if (args.isCancelled?.()) return;
    const keyRow: CachedKeyRow = {
      keyId,
      key,
      ownerSubject: args.ownerSubject,
      hardExpiresAt,
    };
    await runUnlockKeyIdb<void>("readwrite", (store, done, fail) => {
      const req = store.put(keyRow, UNLOCK_IDB_SLOT_KEY);
      req.onsuccess = () => done();
      req.onerror = () => fail(req.error);
    });
    if (args.isCancelled?.()) {
      await clearUnlockSessionCache();
      return;
    }
    const record: CachedSessionRecord = {
      v: 1,
      keyId,
      ownerSubject: args.ownerSubject,
      vaultId: args.vaultId,
      rootKeyId: args.rootKeyId,
      credentialId: args.credentialId,
      prfSalt: args.prfSalt,
      archiveIv: args.archiveIv,
      issuedAt,
      hardExpiresAt,
      idleExpiresAt,
      iv: cacheB64(iv),
      ciphertext: cacheB64(new Uint8Array(encrypted)),
    };
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(record));
    if (args.isCancelled?.()) await clearUnlockSessionCache();
  } catch {
    await clearUnlockSessionCache();
  }
}

function isUnlockCacheShape(value: unknown): value is CachedSessionRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Partial<CachedSessionRecord>;
  return (
    r.v === 1 &&
    typeof r.keyId === "string" &&
    r.keyId.length > 0 &&
    typeof r.ownerSubject === "string" &&
    r.ownerSubject.length > 0 &&
    typeof r.vaultId === "string" &&
    typeof r.rootKeyId === "string" &&
    typeof r.credentialId === "string" &&
    typeof r.prfSalt === "string" &&
    typeof r.archiveIv === "string" &&
    Number.isSafeInteger(r.issuedAt) &&
    Number.isSafeInteger(r.hardExpiresAt) &&
    Number.isSafeInteger(r.idleExpiresAt) &&
    typeof r.iv === "string" &&
    typeof r.ciphertext === "string"
  );
}

function isValidUnlockRecord(
  value: unknown,
  args: {
    ownerSubject: string;
    vaultId: string;
    rootKeyId: string;
    credentialId: string;
    prfSalt: string;
    archiveIv: string;
  },
  now: number,
): value is CachedSessionRecord {
  if (!isUnlockCacheShape(value)) return false;
  return (
    value.ownerSubject === args.ownerSubject &&
    value.vaultId === args.vaultId &&
    value.rootKeyId === args.rootKeyId &&
    value.credentialId === args.credentialId &&
    value.prfSalt === args.prfSalt &&
    value.archiveIv === args.archiveIv &&
    value.issuedAt <= now + 60_000 &&
    now < value.idleExpiresAt &&
    now < value.hardExpiresAt
  );
}

export function hasActiveUnlockSessionCache(ownerSubject: string, nowMs?: number): boolean {
  if (!supportsUnlockSessionCache() || !ownerSubject) return false;
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return false;
  }
  if (!raw) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    void clearUnlockSessionCache();
    return false;
  }
  if (!isUnlockCacheShape(parsed)) {
    void clearUnlockSessionCache();
    return false;
  }
  const now = Math.floor(nowMs ?? Date.now());
  if (
    parsed.issuedAt > now + 60_000 ||
    now >= parsed.idleExpiresAt ||
    now >= parsed.hardExpiresAt
  ) {
    void clearUnlockSessionCache();
    return false;
  }
  return parsed.ownerSubject === ownerSubject;
}

export async function restoreUnlockSessionCache(args: {
  ownerSubject: string;
  vaultId: string;
  rootKeyId: string;
  credentialId: string;
  prfSalt: string;
  archiveIv: string;
  nowMs?: number;
}): Promise<ArrayBuffer | null> {
  if (!supportsUnlockSessionCache()) return null;
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) {
    // Sweep any orphaned non-extractable key from a previous closed tab.
    await clearUnlockSessionCache();
    return null;
  }
  const now = Math.floor(args.nowMs ?? Date.now());
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    await clearUnlockSessionCache();
    return null;
  }
  if (!isValidUnlockRecord(parsed, args, now)) {
    await clearUnlockSessionCache();
    return null;
  }
  const iv = cacheUnb64(parsed.iv, 12);
  const ciphertext = cacheUnb64(parsed.ciphertext, 128);
  if (!iv || iv.length !== 12 || !ciphertext || ciphertext.length < 16) {
    await clearUnlockSessionCache();
    return null;
  }
  let row: CachedKeyRow | undefined;
  try {
    row = await runUnlockKeyIdb<CachedKeyRow | undefined>("readonly", (store, done, fail) => {
      const req = store.get(UNLOCK_IDB_SLOT_KEY);
      req.onsuccess = () => done(req.result as CachedKeyRow | undefined);
      req.onerror = () => fail(req.error);
    });
  } catch {
    await clearUnlockSessionCache();
    return null;
  }
  if (
    !row ||
    row.keyId !== parsed.keyId ||
    row.ownerSubject !== args.ownerSubject ||
    !Number.isSafeInteger(row.hardExpiresAt) ||
    now >= row.hardExpiresAt ||
    !row.key
  ) {
    await clearUnlockSessionCache();
    return null;
  }
  try {
    const aad = buildUnlockCacheAad({
      v: 1,
      keyId: parsed.keyId,
      ownerSubject: parsed.ownerSubject,
      vaultId: parsed.vaultId,
      rootKeyId: parsed.rootKeyId,
      credentialId: parsed.credentialId,
      prfSalt: parsed.prfSalt,
      archiveIv: parsed.archiveIv,
      issuedAt: parsed.issuedAt,
      hardExpiresAt: parsed.hardExpiresAt,
    });
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource },
      row.key,
      ciphertext as BufferSource,
    );
    if (decrypted.byteLength !== 32) {
      new Uint8Array(decrypted).fill(0);
      await clearUnlockSessionCache();
      return null;
    }
    const nextIdleExpiresAt = Math.min(parsed.hardExpiresAt, now + UNLOCK_SESSION_IDLE_TTL_MS);
    try {
      window.sessionStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify({ ...parsed, idleExpiresAt: nextIdleExpiresAt }),
      );
    } catch {
      new Uint8Array(decrypted).fill(0);
      await clearUnlockSessionCache();
      return null;
    }
    return decrypted;
  } catch {
    await clearUnlockSessionCache();
    return null;
  }
}

export function notifyUnlockBroadcast(uid: string, event: "available" | "locked"): void {
  if (
    typeof SharedWorker !== "undefined" ||
    typeof BroadcastChannel === "undefined" ||
    !uid ||
    uid.length > 128
  )
    return;
  try {
    const channel = new BroadcastChannel(UNLOCK_BROADCAST_PREFIX + uid);
    channel.postMessage({ event, uid });
    channel.close();
  } catch {
    // Ignore broadcast failures in restricted contexts.
  }
}

export function watchUnlockBroadcast(
  uid: string,
  available: () => void,
  locked: () => void,
): () => void {
  if (
    typeof SharedWorker !== "undefined" ||
    typeof BroadcastChannel === "undefined" ||
    !uid ||
    uid.length > 128
  )
    return () => {};
  try {
    const channel = new BroadcastChannel(UNLOCK_BROADCAST_PREFIX + uid);
    channel.onmessage = (message) => {
      const data = message?.data;
      if (!data || data.uid !== uid) return;
      if (data.event === "available") available();
      else if (data.event === "locked") locked();
    };
    return () => {
      channel.onmessage = null;
      channel.close();
    };
  } catch {
    return () => {};
  }
}
