# Built-in Gateway Routes

The SOAJS Controller provides special built-in routes that are handled directly by the gateway rather than being proxied to backend services.

## Route Overview

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                          BUILT-IN GATEWAY ROUTES                                │
└─────────────────────────────────────────────────────────────────────────────────┘

    ┌─────────────────────────────────────────────────────────────────────────────┐
    │                                                                             │
    │   /soajs/acl                                                                │
    │   ├── Method: GET                                                           │
    │   ├── Purpose: Retrieve ACL/permissions for authenticated user              │
    │   ├── Requires: External key (header), OAuth token (query)                  │
    │   └── Returns: ACL, packages, user info, tenant info                        │
    │                                                                             │
    │   /soajs/mcp                                                                │
    │   ├── Method: POST                                                          │
    │   ├── Purpose: MCP endpoint, the caller's APIs as tools for AI agents       │
    │   ├── Requires: External key, OAuth token, mcp.enabled in custom registry   │
    │   └── Returns: JSON-RPC answers (initialize, tools/list, tools/call)        │
    │                                                                             │
    │   /soajs/proxy                                                              │
    │   ├── Method: Any                                                           │
    │   ├── Purpose: Call a route of another environment's gateway                │
    │   └── Requires: proxyRoute (a path), __env and extKey                       │
    │                                                                             │
    │   /proxy/redirect  (DEPRECATED → use /soajs/proxy)                          │
    │                                                                             │
    └─────────────────────────────────────────────────────────────────────────────┘
```

---

## 1. ACL Route (`/soajs/acl`)

**Endpoint:** `GET /soajs/acl`

**Purpose:** Returns the Access Control List (ACL) and permissions for the currently authenticated user. This route is useful for frontend applications to determine what services and APIs the user has access to.

### Required Headers

| Header | Description |
|--------|-------------|
| `key` | External tenant key (required) |

### Query Parameters

| Parameter | Description |
|-----------|-------------|
| `access_token` | OAuth2 access token for user-specific ACL |

### Response Structure

```javascript
{
  "acl": {                          // Raw ACL from tenant application or package
    "serviceName": {
      "version": {
        "access": true,
        "apisPermission": "restricted",
        "get": { "apis": { "/api/path": {} } }
      }
    }
  },
  "finalACL": {                     // Computed ACL with latest versions
    "serviceName": {
      "version": "1",
      "get": ["/api/path"]          // Allowed APIs per method (if restricted)
    }
  },
  "packages": ["PACKAGE_CODE"],     // Allowed product packages
  "urac": {                         // User info (if authenticated)
    "_id": "user_id"
  },
  "tenant": {                       // Tenant info
    "id": "tenant_id",
    "name": "Tenant Name",
    "code": "TCODE",
    "type": "product"
  }
}
```

### Example

```bash
# Get ACL for authenticated user
curl -X GET "http://api.example.com/soajs/acl?access_token=YOUR_TOKEN" \
  -H "key: YOUR_EXTERNAL_KEY"
```

### Error Codes

| Code | Description |
|------|-------------|
| 132 | Missing or invalid external key |
| 400 | OAuth token required but not provided |

---

## 2. Proxy Route (`/soajs/proxy`)

**Endpoint:** `ANY /soajs/proxy` (and the deprecated `/proxy/redirect`)

**Purpose:** Calls a route of the gateway of another SOAJS environment, with that environment's
external key. The console uses it to reach the environments it manages.

### Required Headers

| Header | Description |
|--------|-------------|
| `key` | External key of the calling tenant in this environment |
| `__env` | Target environment code, unless given in the query |

### Query Parameters

| Parameter | Required | Description |
|-----------|----------|-------------|
| `proxyRoute` | Yes | URL-encoded path on the target environment's gateway, e.g. `%2Furac%2Fuser` |
| `__env` | Yes, here or as a header | Target environment code (e.g. `STG`, `PROD`) |
| `extKey` | Yes | External key of the tenant in the target environment |
| `access_token` | No | OAuth token, forwarded with the other query parameters |

`proxyRoute`, once decoded, is a path: it starts with a single `/`, and contains no backslash and no
control character.

### What is sent

1. The target environment's registry is loaded.
2. The request goes to `protocol://[apiPrefix.]domain:port` of that registry, followed by the path.
3. It keeps its method, body and headers (except `host`), with `key` set to `extKey` and
   `soajs_roaming` set to the calling environment. The query parameters are forwarded, except
   `proxyRoute`, `__env` and `extKey`.
4. The answer is streamed back. A target that does not answer within the controller's
   `requestTimeout` gives 135.

### Example

```bash
curl -X GET "http://api.example.com/soajs/proxy?proxyRoute=%2Furac%2Fuser&extKey=REMOTE_KEY&access_token=TOKEN" \
  -H "key: YOUR_EXTERNAL_KEY" \
  -H "__env: STG"
```

### Error Codes

| Code | Description |
|------|-------------|
| 135 | The target environment's gateway could not be reached, or did not answer in time |
| 137 | No `extKey` |
| 139 | No `__env`, no `proxyRoute`, or a `proxyRoute` that is not a path |
| 207 | Failed to load target environment registry |
| 208 | Target environment registry missing protocol/domain/port |

---

## 3. MCP Route (`/soajs/mcp`)

**Endpoint:** `POST /soajs/mcp`

**Purpose:** AI agents connect with the Model Context Protocol and see the APIs their caller may
use as tools; a tool call is processed as the API call it stands for. Same key, OAuth and user
checks as `/soajs/acl`; off unless `mcp.enabled` is set in the gateway custom registry.

See [MCP Endpoint](mcp.md).

---

## 4. Deprecated: `/proxy/redirect`

**Status:** DEPRECATED

**Replacement:** Use `/soajs/proxy` instead

This route has identical functionality to `/soajs/proxy` but is deprecated. The gateway will log a warning when this route is used:

```
Route: [/proxy/redirect] is deprecated. You should use [/soajs/proxy].
```
