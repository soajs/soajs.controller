'use strict';
/* global fetch, AbortSignal */

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

/**
 * Policy check.
 *
 * For the APIs the custom registry gateway.policyCheck marks, the gateway asks an external policy
 * decision point before forwarding the call. The question is an OpenID AuthZEN Authorization API 1.0
 * access evaluation request (subject, action, resource, context), POSTed as JSON; the answer is
 * {"decision": true|false, "context": {...}}:
 *  - decision true: the call goes on (idempotency, traffic, cache, the service);
 *  - decision false with context.pending {approvalId, retryAfter}: 428, code 183, Retry-After. The
 *    client repeats the call with the header approval-id, sent to the check as context.approvalId.
 *    An approvalId that is not 1 to 256 printable ASCII characters is an error of the check;
 *  - decision false otherwise: 403, code 184, with context.reason_user as the message;
 *  - a timeout, a network error, a status other than 200 or an answer that is not one of these: per
 *    onError, deny (503, code 185, the default) or allow.
 * Fields of the answer the gateway does not know are ignored.
 *
 * gateway.policyCheck:
 * {
 *   "enabled": true,
 *   "url": "https://checks.internal/access/v1/evaluation",
 *   "secretHeader": "x-check-secret",
 *   "timeoutMs": 800,
 *   "onError": "deny",
 *   "maxBodyBytes": 1048576,
 *   "subjects": ["agent"],
 *   "services": {
 *     "<service>": {
 *       "onError": "allow",
 *       "subjects": ["agent", "user"],
 *       "apis": ["POST /orders", "DELETE /orders/:id"],
 *       "redact": {"POST /orders": ["body.card"]}
 *     }
 *   }
 * }
 * A service entry marks its apis ("METHOD /route" as declared), or every api of the service, GET
 * included, when it has no apis. The match is looser than idempotency's, so that a path variant the
 * service would still route (case, a trailing slash, repeated slashes) is checked too.
 *
 * subjects, globally or in a service entry (which then replaces the global one), limits the check to
 * calls by those subject types (agent, user, tenant, as subject.type). A call by another type goes on
 * without a question and without a policy mark. Missing or empty: every subject. Unknown types are
 * ignored; a list with no known type counts as empty and is reported once at error.
 *
 * The secret comes from the environment, SOAJS_GATEWAY_POLICY_SECRET, else the file named by
 * SOAJS_GATEWAY_POLICY_SECRET_FILE, never from the registry. Without one the hook is off and says
 * so at error, it never asks without the secret.
 *
 * The body of a marked call is read before the check, up to maxBodyBytes (413, code 186 above), and
 * the service gets that buffer. argsDigest is the SHA-256, hex, of
 *   METHOD "\n" path "\n" query "\n" body
 * path the api path in the service (/orders/42), query the query string sorted by name (the order
 * of repeated names kept, application/x-www-form-urlencoded), body the bytes received. It is
 * computed before redaction; the arguments sent (params, query, a JSON body) are redacted.
 *
 * context.idempotencyKey is the call's Idempotency-Key when the idempotency step, after the check,
 * handles the call (see idempotency appliesTo), with context.idempotencyTtlMs its ttl; else both
 * null. A repeated call is asked again; the key tells the check it is the same call. It is not part
 * of argsDigest.
 *
 * The gateway keeps no state: the check service makes an approval id single use, expiring, and
 * valid only for the call it was given for.
 */

const crypto = require('crypto');
const fs = require('fs');

const events = require('../events/index.js');
const loopback = require('./loopback.js');
const { logOnce } = require('../../lib/logOnce.js');
const idempotency = require('../idempotency/index.js');
const { knownSubjects } = require('../../lib/subjects.js');

const get = (p, o) => p.reduce((xs, x) => (xs && xs[x]) ? xs[x] : null, o);

const DEFAULTS = {
	"timeoutMs": 800,
	"maxBodyBytes": 1048576,
	"onError": "deny"
};
const MAX_APPROVAL_ID = 256;
const REDACTED = "[redacted]";

let secretFiles = {};

/**
 * The configuration when the hook is on, else null.
 */
function getConfig(req) {
	let config = get(["soajs", "registry", "custom", "gateway", "value", "policyCheck"], req);
	if (!config || typeof config !== "object" || config.enabled !== true) {
		return null;
	}
	if (typeof config.url !== "string" || config.url === "") {
		return null;
	}
	return config;
}

/**
 * The entry of a service, when the configuration marks the service.
 */
function serviceEntry(config, serviceName) {
	let services = config.services;
	if (!services || typeof services !== "object" || !Object.hasOwnProperty.call(services, serviceName)) {
		return null;
	}
	let entry = services[serviceName];
	return (entry && typeof entry === "object") ? entry : null;
}

/**
 * The subject types the check is limited to, or null for every subject: the service entry's subjects
 * when it has the key, else the global one. Unknown types are left out; a list with none known is
 * reported once at error and counts as every subject.
 */
function subjectsOf(config, entry, serviceName, log) {
	let fromEntry = !!(entry && Object.hasOwnProperty.call(entry, "subjects"));
	let list = fromEntry ? entry.subjects : config.subjects;
	let known = knownSubjects(list);
	if (known.noneKnown) {
		let where = fromEntry ? "services." + serviceName + ".subjects" : "subjects";
		logOnce(log, "error", "policy_check_subjects_" + (fromEntry ? "service_" + serviceName : "global"),
			"Policy check: " + where + " has no known subject type (agent, user, tenant). The check applies to every subject.");
		return null;
	}
	return known.types;
}

/**
 * Whether the check applies to the caller's subject type, see subjectsOf.
 */
function checksSubject(config, entry, serviceName, req, log) {
	let subjects = subjectsOf(config, entry, serviceName, log);
	return !subjects || subjects.indexOf(subjectOf(req).type) !== -1;
}

/**
 * The segments of a path: empty segments (a trailing slash, repeated slashes) are left out. A
 * segment is not decoded here, so an encoded slash (%2F) stays inside its segment.
 */
function segments(path) {
	return (typeof path === "string" ? path : "").split("/").filter((segment) => segment !== "");
}

function decoded(segment) {
	try {
		return decodeURIComponent(segment);
	} catch (e) {
		return segment;
	}
}

/**
 * The path with empty segments left out, its case and encoding kept: "/orders//42/" is "/orders/42".
 */
function normalizePath(path) {
	return "/" + segments(path).join("/");
}

/**
 * Whether the segments of a route match those of a path, the same count: a ":param" segment matches
 * any one segment, a static one compares decoded and case-insensitive.
 */
function segmentsMatch(routeParts, pathParts) {
	for (let n = 0; n < routeParts.length; n++) {
		let part = routeParts[n];
		if (part.startsWith(":") && part.length > 1) {
			continue;
		}
		if (decoded(part).toLowerCase() !== decoded(pathParts[n]).toLowerCase()) {
			return false;
		}
	}
	return true;
}

/**
 * The entry of apis ("METHOD /route") that matches a call, null when none does.
 *
 * Looser than the idempotency matcher on purpose: a call that the service would route to a marked
 * api must not escape the check. Static segments compare decoded and case-insensitive, a trailing
 * slash and repeated slashes are ignored, a ":param" segment matches any one segment.
 */
function matchApi(method, path, apis) {
	if (!Array.isArray(apis) || typeof method !== "string") {
		return null;
	}
	let pathParts = segments(path);
	for (let i = 0; i < apis.length; i++) {
		let api = apis[i];
		if (typeof api !== "string") {
			continue;
		}
		let at = api.indexOf(" ");
		if (at === -1) {
			continue;
		}
		if (api.substring(0, at).trim().toUpperCase() !== method.toUpperCase()) {
			continue;
		}
		let routeParts = segments(api.substring(at + 1).trim());
		if (routeParts.length !== pathParts.length) {
			continue;
		}
		if (segmentsMatch(routeParts, pathParts)) {
			return api;
		}
	}
	return null;
}

/**
 * The route of an entry of apis, normalized: "DELETE /orders/:id/" is "/orders/:id".
 */
function routeOfEntry(api) {
	return normalizePath(api.substring(api.indexOf(" ") + 1).trim());
}

/**
 * Whether an api is marked: by its route as declared, the way the gateway's tools describe it.
 */
function marks(entry, method, route) {
	if (!entry) {
		return false;
	}
	if (!Array.isArray(entry.apis)) {
		return true;
	}
	return matchApi(method, route, entry.apis) !== null;
}

/**
 * The shared secret, from the environment or a mounted file. A file is read once.
 */
function getSecret() {
	let value = process.env.SOAJS_GATEWAY_POLICY_SECRET;
	if (typeof value === "string" && value !== "") {
		return value;
	}
	let file = process.env.SOAJS_GATEWAY_POLICY_SECRET_FILE;
	if (typeof file !== "string" || file === "") {
		return null;
	}
	if (!Object.hasOwnProperty.call(secretFiles, file)) {
		let read = null;
		try {
			read = fs.readFileSync(file, "utf8").trim();
		} catch (e) {
			read = null;
		}
		secretFiles[file] = read || null;
	}
	return secretFiles[file];
}

/**
 * The query string sorted by name, the order of repeated names kept.
 */
function sortedQuery(search) {
	let params = new URLSearchParams(search || "");
	params.sort();
	return params.toString();
}

function argsDigest(method, path, query, body) {
	let hash = crypto.createHash("sha256");
	hash.update(method + "\n" + path + "\n" + query + "\n");
	if (body && body.length > 0) {
		hash.update(body);
	}
	return "sha256:" + hash.digest("hex");
}

/**
 * The path parameters of a call, by the route as declared, decoded. Segments as matchApi counts them.
 */
function paramsOf(route, path) {
	let params = {};
	if (typeof route !== "string") {
		return params;
	}
	let routeParts = segments(route);
	let pathParts = segments(path);
	if (routeParts.length !== pathParts.length) {
		return params;
	}
	routeParts.forEach((part, i) => {
		if (part.startsWith(":") && part.length > 1) {
			params[part.substring(1)] = decoded(pathParts[i]);
		}
	});
	return params;
}

/**
 * Replaces the value at a dotted path ("body.card", "body.items.*.card") with "[redacted]".
 */
function redactPath(obj, parts) {
	if (!obj || typeof obj !== "object" || parts.length === 0) {
		return;
	}
	let head = parts[0];
	let rest = parts.slice(1);
	let keys = (head === "*") ? Object.keys(obj) : [head];
	keys.forEach((key) => {
		if (!Object.hasOwnProperty.call(obj, key)) {
			return;
		}
		if (rest.length === 0) {
			obj[key] = REDACTED;
		} else {
			redactPath(obj[key], rest);
		}
	});
}

/**
 * The fields to redact for a call: the redact keys ("METHOD /route") are normalized as the apis are.
 */
function redactFields(redactConfig, method, route) {
	let fields = [];
	Object.keys(redactConfig).forEach((key) => {
		let at = key.indexOf(" ");
		if (at === -1 || key.substring(0, at).trim().toUpperCase() !== method) {
			return;
		}
		if (normalizePath(key.substring(at + 1).trim()).toLowerCase() === route.toLowerCase() && Array.isArray(redactConfig[key])) {
			fields = fields.concat(redactConfig[key]);
		}
	});
	return fields;
}

function redact(args, fields) {
	if (!Array.isArray(fields)) {
		return args;
	}
	fields.forEach((field) => {
		if (typeof field === "string" && field !== "") {
			redactPath(args, field.split("."));
		}
	});
	return args;
}

/**
 * Reads the body of a call, up to max bytes.
 *
 * @returns Promise<Buffer|null> null when the body is larger than max
 */
function readBody(req, max) {
	return new Promise((resolve, reject) => {
		let declared = parseInt(req.headers["content-length"], 10);
		if (!isNaN(declared) && declared > max) {
			return resolve(null);
		}
		if (req.readableEnded) {
			return resolve(Buffer.alloc(0));
		}
		let chunks = [];
		let size = 0;
		let done = false;
		let finish;
		let onData = (chunk) => {
			size += chunk.length;
			if (size > max) {
				req.pause();
				return finish(null, null);
			}
			chunks.push(chunk);
		};
		let onEnd = () => finish(null, Buffer.concat(chunks));
		let onError = (err) => finish(err);
		finish = (err, value) => {
			if (done) {
				return;
			}
			done = true;
			req.removeListener("data", onData);
			req.removeListener("end", onEnd);
			req.removeListener("error", onError);
			if (err) {
				return reject(err);
			}
			return resolve(value);
		};
		req.on("data", onData);
		req.on("end", onEnd);
		req.on("error", onError);
	});
}

function str(value) {
	return (typeof value === "string" && value !== "") ? value : null;
}

/**
 * The AuthZEN subject: the signed-in user, an agent when its token is restricted, else the tenant.
 */
function subjectOf(req) {
	let tenant = req.soajs.tenant || {};
	let tenantObj = {"id": tenant.id || null, "code": tenant.code || null, "main": null};
	if (tenant.main && str(tenant.main.id)) {
		tenantObj.main = {"id": tenant.main.id, "code": tenant.main.code || null};
	}
	let user = events.userOf(req);
	if (user && (user.id || user.username)) {
		return {
			"type": events.subjectTypeOf(req),
			"id": user.id || user.username,
			"properties": {"username": user.username || null, "tenant": tenantObj}
		};
	}
	return {
		"type": "tenant",
		"id": tenantObj.id,
		"properties": {"code": tenantObj.code, "main": tenantObj.main}
	};
}

/**
 * An approval id: a string of 1 to MAX_APPROVAL_ID characters, all printable ASCII (0x21-0x7E).
 */
function validApprovalId(value) {
	return typeof value === "string" && value !== "" && value.length <= MAX_APPROVAL_ID && /^[\x21-\x7e]+$/.test(value);
}

/**
 * The approval id a client repeats a call with, see validApprovalId.
 */
function approvalIdOf(req) {
	let value = req.headers["approval-id"];
	return validApprovalId(value) ? value : null;
}

/**
 * Asks the check. Resolves with {decision, ...} or {error}.
 */
function ask(config, secret, question) {
	let timeoutMs = (typeof config.timeoutMs === "number" && config.timeoutMs > 0) ? config.timeoutMs : DEFAULTS.timeoutMs;
	let headers = {"content-type": "application/json", "accept": "application/json"};
	headers[(str(config.secretHeader) || "x-check-secret").toLowerCase()] = secret;
	let init = {
		"method": "POST",
		"headers": headers,
		"body": JSON.stringify(question),
		"redirect": "error",
		"signal": AbortSignal.timeout(timeoutMs)
	};
	return fetch(config.url, init)
		.then((res) => res.text().then((text) => {
			if (res.status !== 200) {
				return {"error": "status " + res.status};
			}
			let answer = null;
			try {
				answer = JSON.parse(text);
			} catch (e) {
				return {"error": "the answer is not JSON"};
			}
			if (!answer || typeof answer !== "object" || typeof answer.decision !== "boolean") {
				return {"error": "the answer has no boolean decision"};
			}
			let context = (answer.context && typeof answer.context === "object") ? answer.context : {};
			if (answer.decision) {
				return {"decision": "allow"};
			}
			let pending = context.pending;
			if (pending && typeof pending === "object") {
				if (!str(pending.approvalId)) {
					return {"error": "a pending answer without approvalId"};
				}
				//NOTE: the id goes back to the client in a header and the body; never logged
				if (!validApprovalId(pending.approvalId)) {
					return {"error": "a pending answer whose approvalId is not 1 to " + MAX_APPROVAL_ID + " printable characters"};
				}
				let retryAfter = (typeof pending.retryAfter === "number" && pending.retryAfter >= 0) ? Math.ceil(pending.retryAfter) : null;
				return {"decision": "pending", "approvalId": pending.approvalId, "retryAfter": retryAfter};
			}
			return {
				"decision": "deny",
				"reasonUser": str(context.reason_user),
				"reasonAdmin": str(context.reason_admin)
			};
		}))
		.catch((err) => {
			if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
				return {"error": "timed out after " + timeoutMs + " ms"};
			}
			let cause = (err && err.cause && err.cause.code) ? err.cause.code : (err && err.message);
			return {"error": "request failed: " + cause};
		});
}

module.exports = (configuration) => {
	let log = configuration.log;
	let regEnvironment = (configuration.regEnvironment || process.env.SOAJS_ENV || "dev").toLowerCase();

	return (req, res, next) => {
		// the tool name of an MCP tool call, only from the gateway's own loopback call; both headers
		// are removed whatever the configuration, the service never gets them
		let mcpTool = loopback.take(req);

		let config = getConfig(req);
		if (!config) {
			return next();
		}
		let sp = get(["soajs", "controller", "serviceParams"], req);
		if (!sp || !req.soajs.tenant || sp.gatewayApi || sp.proxy || !Array.isArray(sp.serviceInfo)) {
			return next();
		}
		let serviceName = sp.name;
		let entry = serviceEntry(config, serviceName);
		if (!entry) {
			return next();
		}
		let method = req.method.toUpperCase();
		let path = "/" + sp.serviceInfo.slice(2).join("/");
		let matched = null;
		if (Array.isArray(entry.apis)) {
			matched = matchApi(method, path, entry.apis);
			if (!matched) {
				return next();
			}
		}
		if (!checksSubject(config, entry, serviceName, req, log)) {
			return next();
		}
		let secret = getSecret();
		if (!secret) {
			logOnce(log, "error", "policy_check_secret",
				"Policy check: no secret in SOAJS_GATEWAY_POLICY_SECRET or SOAJS_GATEWAY_POLICY_SECRET_FILE. The policy check is off.");
			return next();
		}

		// the route as declared: the matched entry, else the route of the ACL in effect, else the path
		//NOTE: matched, named and redacted on the normalized path; the path as received goes in
		//		resource.properties.path and argsDigest
		let normalized = normalizePath(path);
		let route = null;
		if (matched) {
			route = routeOfEntry(matched);
		} else {
			route = events.routeOf(sp.uracAclApplied ? sp.uracFinalAcl : sp.finalAcl, normalized) || normalized;
		}
		let action = method + " " + route;
		let marksEvent = req.soajs.callEvent || {};
		let approvalId = approvalIdOf(req);
		if (approvalId) {
			marksEvent.approvalId = approvalId;
		}
		let maxBodyBytes = (typeof config.maxBodyBytes === "number" && config.maxBodyBytes > 0) ? config.maxBodyBytes : DEFAULTS.maxBodyBytes;
		let onError = entry.onError || config.onError || DEFAULTS.onError;
		if (onError !== "allow") {
			onError = "deny";
		}

		readBody(req, maxBodyBytes).then((body) => {
			if (body === null) {
				marksEvent.policy = "error";
				return req.soajs.controllerResponse({
					"status": 413,
					"code": 186,
					"msg": "Request body too large for the policy check.",
					"headObj": {"Connection": "close"}
				});
			}
			//NOTE: the service gets the body read here, see lib/request.js
			req.soajs.policyBody = body;

			let at = req.url.indexOf("?");
			let search = (at === -1) ? "" : req.url.substring(at + 1);
			let digest = argsDigest(method, path, sortedQuery(search), body);

			let args = {
				"params": paramsOf(route, normalized),
				"query": Object.fromEntries(new URLSearchParams(search || "")),
				"body": undefined
			};
			if (body.length > 0) {
				try {
					args.body = JSON.parse(body.toString("utf8"));
				} catch (e) {
					args.body = undefined;
				}
			}
			if (entry.redact && typeof entry.redact === "object") {
				redact(args, redactFields(entry.redact, method, route));
			}

			let application = get(["keyObj", "application"], sp) || {};
			let version = (sp.version !== null && sp.version !== undefined) ? String(sp.version) : null;
			let resourceProps = {
				"service": serviceName,
				"version": version,
				"path": path,
				"params": args.params,
				"query": args.query
			};
			if (args.body !== undefined) {
				resourceProps.body = args.body;
			}
			// the call's Idempotency-Key when the idempotency step, after the check, handles it: a
			// repeated call is asked again, the check can tell it is the same call
			let idem = idempotency.appliesTo(req);
			let question = {
				"subject": subjectOf(req),
				"action": {"name": action, "properties": {"method": method}},
				"resource": {
					"type": "api",
					"id": serviceName + "/" + (version || "") + route,
					"properties": resourceProps
				},
				"context": {
					"requestId": req.soajs.requestId || crypto.randomUUID(),
					"env": regEnvironment,
					"product": application.product || null,
					"package": application.package || null,
					"argsDigest": digest,
					"mcpTool": mcpTool,
					"approvalId": approvalId,
					"idempotencyKey": idem ? idem.key : null,
					"idempotencyTtlMs": idem ? idem.ttl : null
				}
			};
			return ask(config, secret, question).then((answer) => {
				if (answer.error) {
					log.error("Policy check of [" + serviceName + " " + action + "]: " + answer.error + ", onError " + onError + ".");
					marksEvent.policy = "error";
					if (onError === "allow") {
						return next();
					}
					return req.soajs.controllerResponse({
						"status": 503,
						"code": 185,
						"msg": "The policy check is unavailable."
					});
				}
				marksEvent.policy = answer.decision;
				if (answer.decision === "allow") {
					return next();
				}
				if (answer.decision === "pending") {
					marksEvent.approvalId = answer.approvalId;
					let headObj = {};
					if (answer.retryAfter !== null) {
						headObj["Retry-After"] = String(answer.retryAfter);
					}
					return req.soajs.controllerResponse({
						"status": 428,
						"code": 183,
						"msg": "Waiting for approval.",
						"headObj": headObj,
						"extra": {"approvalId": answer.approvalId, "retryAfter": answer.retryAfter}
					});
				}
				if (answer.reasonAdmin) {
					log.error("Policy check of [" + serviceName + " " + action + "] refused: " + answer.reasonAdmin);
				}
				return req.soajs.controllerResponse({
					"status": 403,
					"code": 184,
					"msg": answer.reasonUser || "Refused by the policy check."
				});
			});
		}).catch((err) => {
			log.error("Policy check of [" + serviceName + " " + action + "]: " + (err && err.message));
			marksEvent.policy = "error";
			if (!res.headersSent) {
				return req.soajs.controllerResponse({
					"status": 400,
					"code": 186,
					"msg": "The request body could not be read."
				});
			}
		});
	};
};

module.exports.getConfig = getConfig;
module.exports.serviceEntry = serviceEntry;
module.exports.matchApi = matchApi;
module.exports.marks = marks;
module.exports.subjectOf = subjectOf;
module.exports.subjectsOf = subjectsOf;
module.exports.checksSubject = checksSubject;
module.exports.argsDigest = argsDigest;
module.exports.sortedQuery = sortedQuery;
module.exports.paramsOf = paramsOf;
module.exports.normalizePath = normalizePath;
module.exports.redactFields = redactFields;
module.exports.redact = redact;
module.exports.loopback = loopback;
module.exports.clearSecretCache = () => {
	secretFiles = {};
};
