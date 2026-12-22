# Policy Check Middleware

**File:** `mw/policyCheck/index.js`

**Order:** after the MT middleware, before idempotency, traffic and cache

For the APIs an environment marks, the gateway asks an external policy decision point before it
forwards the call. The question follows the
OpenID AuthZEN Authorization API 1.0 access
evaluation request, so a policy engine that speaks AuthZEN can answer allow or deny with no glue. A
check service can also answer "pending", when a person has to approve the call first.

Every other API is untouched. The hook is off unless the custom registry turns it on, and it is read
on each request, so a registry reload turns it on or off without a restart.

## Configuration

**Path:** `registry.custom.gateway.value.policyCheck`

```json
"policyCheck": {
  "enabled": true,
  "url": "https://checks.internal/access/v1/evaluation",
  "secretHeader": "x-check-secret",
  "timeoutMs": 800,
  "onError": "deny",
  "maxBodyBytes": 1048576,
  "subjects": ["agent"],
  "services": {
    "orders": {
      "onError": "allow",
      "subjects": ["agent", "user"],
      "apis": ["POST /orders", "DELETE /orders/:id"],
      "redact": {"POST /orders": ["body.card"]}
    }
  }
}
```

| Field | Default | Description |
|---|---|---|
| `enabled` | | `true` turns the check on |
| `url` | | Where the question is POSTed (for an AuthZEN engine, its `/access/v1/evaluation`) |
| `secretHeader` | `x-check-secret` | The header the shared secret is sent in |
| `timeoutMs` | `800` | A check that does not answer in time is an error |
| `onError` | `deny` | `deny` (503, code 185) or `allow` when the check fails; per service too |
| `maxBodyBytes` | `1048576` | The largest body a marked API accepts (413, code 186 above) |
| `subjects` | every subject | The subject types the check asks for: `agent`, `user`, `tenant`. See "Subjects" |
| `services.<name>` | | Marks the service. An entry with no `apis` marks every API, GET included |
| `services.<name>.apis` | | `"METHOD /route"` as declared. See "Matching" |
| `services.<name>.subjects` | the global `subjects` | Replaces the global `subjects` for the service; `[]` asks for every subject |
| `services.<name>.redact` | | Per `"METHOD /route"`, the fields sent as `"[redacted]"`: `body.card`, `query.token`, `body.items.*.secret` |

**Matching:** a call matches `"METHOD /route"` when the method is the same and the path has the
same segments: a `:param` segment matches any one segment, a static segment compares decoded and
case-insensitive, and empty segments (a trailing slash, repeated slashes) are ignored. A path variant
the service would still route to a marked API is checked too. An encoded slash (`%2F`) stays inside
its segment. The route, the params and the `redact` keys use that normalized form; the path as
received goes in `resource.properties.path` and `argsDigest`.

**Subjects:** when `subjects` is set, a call to a marked API by a subject type that is not listed
(see `subject.type` below) goes on as if the API were not marked: no question, the body is streamed,
and its call event has no `policy` marker. Missing or empty, the check asks for every subject. Unknown
types are ignored; a list with no known type counts as empty, and the gateway says so once at error.
An MCP tool offers `_approvalId` only to a caller the check asks for.

**Secret:** from `SOAJS_GATEWAY_POLICY_SECRET`, else the file named by
`SOAJS_GATEWAY_POLICY_SECRET_FILE` (read once), never from the registry. Without a secret the check
is off and the gateway says so once at error; it never asks without the secret.

## The question

`POST <url>`, `application/json`:

```json
{
  "subject":  {"type": "agent", "id": "<user id>",
               "properties": {"username": "…", "tenant": {"id": "…", "code": "ACME", "main": null}}},
  "action":   {"name": "DELETE /orders/:id", "properties": {"method": "DELETE"}},
  "resource": {"type": "api", "id": "orders/1/orders/:id",
               "properties": {"service": "orders", "version": "1", "path": "/orders/42",
                              "params": {"id": "42"}, "query": {}, "body": {"reason": "[redacted]"}}},
  "context":  {"requestId": "…", "env": "dev", "product": "…", "package": "…",
               "argsDigest": "sha256:…", "mcpTool": "orders_delete_order", "approvalId": null,
               "idempotencyKey": "3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b", "idempotencyTtlMs": 60000}
}
```

- `subject.type` is `agent` for a user whose token is restricted, `user` for another signed-in
  user, and `tenant` (with the tenant id) when there is no user.
- `resource.properties.body` is sent only when the body is JSON.
- `argsDigest` is the SHA-256, hex, of `METHOD "\n" path "\n" query "\n" body`: the path in the
  service, the query string sorted by name (the order of a repeated name kept), the body bytes
  received. It is computed before redaction. A check service can use it to tie an approval to one
  exact call.
- `requestId` is the id of the call event when call events are on.
- `mcpTool` is the tool name when the call is an MCP tool call, else `null`.
- `approvalId` is the `approval-id` header of a repeated call (printable, at most 256 characters),
  else `null`.
- `idempotencyKey` is the call's `Idempotency-Key` when the idempotency step, which runs after the
  check, handles the call: `gateway.idempotency` set, the service enabled, the API listed (or no
  `apis`), a method other than GET and a UUID v4 key. `idempotencyTtlMs` is then that service's
  `ttl` (60000 by default). Otherwise both are `null`. A repeated call is asked again, so the key
  tells the check it is the same call. An MCP tool call's `_idempotencyKey` is that header; a
  write without one gets a new key. The key is not part of `argsDigest`.

## The answers

| Answer | Gateway | Code |
|---|---|---|
| `{"decision": true}` | The call goes on | |
| `{"decision": false, "context": {"reason_user": "…"}}` | 403, `reason_user` as the message; `reason_admin` is logged at error | 184 |
| `{"decision": false, "context": {"pending": {"approvalId": "…", "retryAfter": 30}}}` | 428, `Retry-After`, the body carries `approvalId` and `retryAfter` | 183 |
| a timeout, a network error, a status other than 200, an answer that is none of these, a pending `approvalId` that is not 1 to 256 printable ASCII characters (0x21-0x7E) | 503 with `onError: deny`, else the call goes on | 185 |

Fields of the answer the gateway does not know are ignored. A pending `approvalId` follows the rule
of the `approval-id` header, since the client sends it back in that header; the gateway logs why it
refused one, never the value. The client repeats a waiting call with
the header `approval-id: <id>`. The gateway keeps no state: the check service makes an approval id
single use, expiring, and valid only for the call it was given for.

A 428 answer:

```json
{"result": false, "errors": {"codes": [183], "details": [{"code": 183, "message": "Waiting for approval."}]},
 "approvalId": "ap-1", "retryAfter": 30}
```

## The body

The body of a marked API is read before the check, up to `maxBodyBytes` (by `Content-Length`, and
while reading for a chunked body), and the service gets that buffer: a marked API does not stream
its request body. File upload APIs should not be marked.

## Call events

The call event of a checked call has `policy`: `allow`, `deny`, `pending` or `error`, and
`approvalId` when there is one.

## MCP

See [mcp.md](../mcp.md): the tools of marked APIs take an optional `_approvalId` argument, and a
waiting or refused call is a tool error.

## Error codes

| Code | Status | Message |
|---|---|---|
| 183 | 428 | Waiting for approval. |
| 184 | 403 | `reason_user`, else "Refused by the policy check." |
| 185 | 503 | The policy check is unavailable. |
| 186 | 413 | Request body too large for the policy check. |
