# Cipher Flow — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Multi-Tenant Isolation**: Every document in `workflows`, `credentials`, `executions`, `mcpEndpoints`, and `vectorDocuments` MUST carry an `ownerId` strictly equal to `request.auth.uid`, and can only be read, queried (`list`), modified, or deleted by its verified owner.
2. **PII Isolation**: User profile documents in `users/{userId}` contain `email` and MUST be readable and writable exclusively by `request.auth.uid == userId`. No blanket `isSignedIn()` read or list is permitted.
3. **Referential Integrity**: Documents in `executions` and `mcpEndpoints` cannot exist without a valid parent `workflowId` that exists in `/workflows/{workflowId}` and belongs to `request.auth.uid`.
4. **Immutable Provenance & Temporal Integrity**: `id`, `ownerId`, `workflowId`, `createdAt`, and `startedAt` are immutable after creation. Creation timestamps MUST equal `request.time`, and update timestamps MUST equal `request.time`.
5. **Terminal State Locking**: Once an `Execution` document reaches a terminal status (`success` or `error`), no subsequent updates are allowed.
6. **Zero-Trust Payload Bounds**: Every document ID matches `^[a-zA-Z0-9_\-]+$` (<= 128 chars), every string enforces explicit `.size()` bounds, every list enforces explicit `.size()` bounds and first-element type validation, and shadow/ghost fields are blocked via `hasOnly()`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Shadow Field Injection (Workflow Create)**: Valid workflow + `isAdmin: true`. Expect `PERMISSION_DENIED`.
2. **Cross-Tenant Read (Credential Get)**: User B attempts to `get` User A's `/credentials/{credId}`. Expect `PERMISSION_DENIED`.
3. **Identity Spoofing (Workflow Create)**: User A submits `ownerId: "user_b"`. Expect `PERMISSION_DENIED`.
4. **Owner Hijack (Workflow Update)**: User A attempts to change `ownerId` on an existing workflow. Expect `PERMISSION_DENIED`.
5. **Orphaned Execution (Execution Create)**: User A creates execution referencing non-existent or User B's `workflowId`. Expect `PERMISSION_DENIED`.
6. **Terminal State Tampering (Execution Update)**: User A attempts to mutate an execution whose `status` is already `'success'`. Expect `PERMISSION_DENIED`.
7. **Timestamp Forgery (Workflow Create)**: User A submits a backdated `createdAt` not equal to `request.time`. Expect `PERMISSION_DENIED`.
8. **ID Poisoning (Workflow Create)**: User A creates `/workflows/invalid$id!with..spaces` or >128 char ID. Expect `PERMISSION_DENIED`.
9. **Unverified Email Write (Credential Create)**: Authenticated user with `email_verified: false` writes to `/credentials/{id}`. Expect `PERMISSION_DENIED`.
10. **PII Blanket Leak (User Profile Get/List)**: User B attempts `get` or `list` on `/users/user_a`. Expect `PERMISSION_DENIED`.
11. **Array Type/Size Poisoning (Workflow Update)**: User A submits `tags: [12345]` or 11 tags (> 10 max). Expect `PERMISSION_DENIED`.
12. **Value Poisoning on Allowed Update Key (Credential Update)**: User A updates `name` to a 500-char string or boolean. Expect `PERMISSION_DENIED`.
