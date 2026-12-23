# Traffic Middleware

**File:** `mw/traffic/index.js`

**Order:** 16

The Traffic middleware implements rate limiting (throttling) with configurable strategies and storage backends.

## Purpose

- Enforces rate limiting per tenant/IP
- Supports configurable throttling strategies
- Provides memory and MongoDB storage backends
- Returns rate limit headers in responses

## Flow

```
  Incoming Request
       │
       ▼
  ┌─────────────────────────┐
  │  Check Prerequisites    │ registry, tenant, controller exist?
  └────────┬────────────────┘
           │
           ├─── Missing ──▶ next()
           │
           ▼
  ┌─────────────────────────┐
  │  Determine Strategy     │ publicAPIStrategy or privateAPIStrategy
  └────────┬────────────────┘
           │
           ├─── No strategy ──▶ next()
           │
           ▼
  ┌─────────────────────────┐
  │  Get Throttling Config  │ Priority:
  │                         │ 1. servicesConfig.gateway.throttling
  │                         │ 2. custom.gateway.value.traffic.throttling
  │                         │ 3. serviceConfig.throttling
  └────────┬────────────────┘
           │
           ▼
  ┌─────────────────────────┐
  │  Check Throttling       │ Get/increment counter
  │  Counter                │ Compare to limit
  └────────┬────────────────┘
           │
           ├─── Under limit ──▶ next()
           │
           ├─── Over limit, retries left ──▶ Delay and retry
           │
           └─── Over limit, no retries ──▶ 429 Too Many Requests
```

## Configuration

### Strategy Definition

Located in `registry.serviceConfig.throttling`:

```javascript
{
  "throttling": {
    "publicAPIStrategy": "default",      // For unauthenticated requests
    "privateAPIStrategy": "heavy",       // For authenticated requests
    "default": {
      "status": 1,                       // 0=Off, 1=On
      "type": 1,                         // 0=tenant, 1=tenant+IP
      "window": 60000,                   // Time window in ms
      "limit": 50,                       // Max requests per window
      "retries": 2,                      // Retries when over limit
      "delay": 1000                      // Delay between retries (ms)
    },
    "heavy": {
      "status": 1,
      "type": 1,
      "window": 60000,
      "limit": 500,
      "retries": 2,
      "delay": 1000
    },
    "strict": {
      "status": 1,
      "type": 1,
      "window": 60000,
      "limit": 10,
      "retries": 0,
      "delay": 0
    }
  }
}
```

### Service-Specific Override

Via custom registry or tenant config:

```javascript
{
  "throttling": {
    "oauth": {
      "publicAPIStrategy": "strict",
      "apis": ["/token"]                 // Only these APIs
    },
    "payment": {
      "publicAPIStrategy": "strict",
      "privateAPIStrategy": "heavy",
      "apis": ["/charge", "/refund"]
    }
  }
}
```

### Several Strategies per Service

A service's value can also be a list of entries, each shaped like the object above. For a call, the
first entry that has the strategy key of the call (`publicAPIStrategy` or `privateAPIStrategy`) and
no `apis`, or `apis` that include the API, gives the strategy. When no entry matches, the
environment's strategy applies, as for an API the object form does not list.

```javascript
{
  "throttling": {
    "authenticator": [
      { "publicAPIStrategy": "registerCap", "apis": ["/login/register"] },  // per tenant (type 0)
      { "publicAPIStrategy": "loginNjoin", "apis": ["/login"] }             // per tenant and IP
    ]
  }
}
```

Each strategy counts on its own, so a per-tenant cap on one API and a per-IP limit on another never
share a count. A strategy name that the environment does not define is reported once at error, and
the call is not throttled.

## Strategy Selection

| Request Type | Strategy Used |
|--------------|---------------|
| Public API (no auth) | `publicAPIStrategy` |
| Private API (authenticated) | `privateAPIStrategy` |

Determined by: `req.soajs.controller.serviceParams.isAPIPublic`

## Storage Backends

### Memory (Default)

- Fast, in-process storage
- Lost on restart
- Good for single-instance deployments

### MongoDB

- Persistent storage
- Shared across instances
- Required for multi-instance deployments

Configure via `registry.custom.gateway.value.traffic.model`:

```javascript
{
  "traffic": {
    "model": "mongo"                     // or "memory"
  }
}
```

## Rate Limit Response

When rate limit exceeded:

```
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Retry-After: 45
X-RateLimit-Limit: 50
X-RateLimit-Remaining: 0

{
  "result": false,
  "errors": { ... }
}
```

## Response Headers

| Header | Description |
|--------|-------------|
| `X-RateLimit-Limit` | Maximum requests allowed |
| `X-RateLimit-Remaining` | Requests remaining in window |
| `Retry-After` | Seconds until window resets |

## Throttle Key Structure

```javascript
{
  "l1": "strategy_name\u0000tenant_id",  // the strategy, a NUL character, the tenant id
  "l2": "client_ip"                      // "_ALL_" in mongo for a per-tenant strategy (type 0)
}
```

`l2` is the client IP for an IPv4 client. An IPv6 client counts by its /64, written in the canonical
form of RFC 5952 with the prefix length (`2a02:1:2:3:4:5:6:7` → `2a02:1:2:3::/64`), so the
addresses of one network share a counter whatever their case or compression. An IPv4-mapped IPv6
address counts as its IPv4 address, and a value that is not an IP address is used as it is
(`mw/traffic/key.js`). The Go gateway writes the same keys, so both can share the counters in mongo.
Only the throttle key changes: ip2ban, geo, the mt whitelist and call events still see the address.

Creates unique tracking per strategy, per tenant, and per IP for a type 1 strategy. The `{l1, l2}`
index, unique where an older version created it, stays valid. Documents written before the strategy
was part of `l1` are no longer matched: the counts start again once after the upgrade.
`throttling_error` keeps the tenant id in `l1` and the strategy in its own field.

## Usage Notes

- Throttling disabled if no strategy configured
- Service-specific config overrides global config
- APIs array allows targeting specific endpoints
- Retries add delay before rejection
- MongoDB model required for horizontal scaling
