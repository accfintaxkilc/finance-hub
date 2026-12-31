# KILC Finance Hub — Security Specification (Payload-First TDD)

## 1. Data Invariants
1. **Default-Deny Safety Net**: Every unlisted path is denied read and write access (`allow read, write: if false`).
2. **Verified Identity**: Every authenticated read/write requires `request.auth != null && request.auth.token.email_verified == true`.
3. **Admin Bootstrap & RBAC Integrity**: `lcfinanceparekediri@gmail.com` (verified email) is the bootstrapped Administrator. Other users cannot self-assign `Administrator` or `Manajemen` roles during registration or profile updates.
4. **PII Isolation**: `/userProfiles/{uid}` stores `email`. Only the profile owner (`uid == request.auth.uid`) or `isAdmin()` can read/list user profiles.
5. **Branch Scoping**: `Kepala Cabang` and `Staf Cabang` can only read/write proposals, settlements, and signatures scoped to their assigned `cabang` (`resource.data.Cabang == userProfile().cabang`).
6. **Permanent LPJ Finance Lock**: Once an `lpjSettlements` item has `checkedKeuangan == true`, non-admin users are strictly blocked from modifying or deleting it.
7. **Sequential 5-Party RAB Signature Chain**: On `docParafs`, `kacab` cannot be set before `pic`, `bot` cannot be set before `kacab`, `komersil` cannot be set before `bot`, and `dirut` cannot be set before `komersil`. Non-admin users can only write the signature slot matching their role & budget category.
8. **Strict Key & Type Enforcement**: Every `create` uses `hasAll()` + `hasOnly()`; every `update` uses `affectedKeys().hasOnly()` wrapped inside `isValid[Entity](incoming())`.
9. **Temporal Integrity**: `createdAt == request.time` on create and `updatedAt == request.time` on create/update; `createdAt` and `ownerId` are immutable on update.
10. **Immutable Audit Trail**: `auditLogs` are append-only (`allow update, delete: if false`) and `actorUid` must equal `request.auth.uid`.

## 2. The "Dirty Dozen" Attack Payloads
1. **Self-Admin Escalation (`userProfiles` create)**: Non-admin creates profile with `roleFinal: "Administrator"`, `statusAkun: "Aktif"`. → `PERMISSION_DENIED`.
2. **Role Tampering (`userProfiles` update)**: Existing `Staf Cabang` updates their own `roleFinal` to `"Manajemen"` or `statusAkun` to `"Aktif"`. → `PERMISSION_DENIED`.
3. **Unverified Admin Email Spoof**: Attacker sets `email: "lcfinanceparekediri@gmail.com"` with `email_verified: false`. → `PERMISSION_DENIED`.
4. **Cross-User PII Read (`userProfiles` get/list)**: Non-admin tries to read another user's `/userProfiles/{otherUid}`. → `PERMISSION_DENIED`.
5. **Shadow / Ghost Field (`rabProposals` create)**: Payload includes extra field `isApprovedBypass: true`. → `PERMISSION_DENIED`.
6. **ID Poisoning (`rabProposals` create)**: Document ID is 200 chars or contains spaces/slashes (`"bad/id here"`). → `PERMISSION_DENIED`.
7. **Cross-Branch Proposal Write (`rabProposals` create)**: Bogor `Staf Cabang` submits a proposal with `Cabang: "Surabaya"`. → `PERMISSION_DENIED`.
8. **LPJ Locked Row Mutation (`lpjSettlements` update)**: Branch staff modifies `harga` or `checkedKeuangan` on a document where `existing().checkedKeuangan == true`. → `PERMISSION_DENIED`.
9. **Sequential Signature Skipping (`docParafs` update)**: `Manajer BOT` tries to write `komersil` signature while `bot` is missing. → `PERMISSION_DENIED`.
10. **Wrong Category Approver (`docParafs` update)**: `GA-BOT` tries to sign `bot` slot on a `Marketing` document. → `PERMISSION_DENIED`.
11. **Value Poisoning (`rabProposals` update)**: Valid allowed key `deskripsi` set to a 10KB string or `qty` set to negative number `-5`. → `PERMISSION_DENIED`.
12. **Audit Log Tampering (`auditLogs` update/delete)**: Any user (even admin) tries to alter or delete an existing audit log entry. → `PERMISSION_DENIED`.
