"use strict";

const helper = require("../../../helper.js");
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const connect = require('connect');

const mw = helper.requireModule('./mw/policyCheck/index');
const loopback = helper.requireModule('./mw/policyCheck/loopback');
const responseMw = helper.requireModule('./mw/response/index');
const idempotencyMw = helper.requireModule('./mw/idempotency/index');
const libParseURL = helper.requireModule('./lib/parseURL');
const lib = helper.requireModule('./lib/request.js');
const logOnceLib = helper.requireModule('./lib/logOnce.js');

const SECRET = "test-policy-secret";

let listen = (handler, cb) => {
	let server = http.createServer(handler);
	server.listen(0, "127.0.0.1", () => cb(server, server.address().port));
};

let readAll = (req, cb) => {
	let chunks = [];
	req.on("data", (c) => chunks.push(c));
	req.on("end", () => cb(Buffer.concat(chunks)));
};

let sha = (method, p, query, body) => {
	let hash = crypto.createHash("sha256");
	hash.update(method + "\n" + p + "\n" + query + "\n");
	if (body) {
		hash.update(body);
	}
	return "sha256:" + hash.digest("hex");
};

describe("Unit test for: mw - policyCheck", () => {
	let check = null;
	let checkPort = null;
	let upstream = null;
	let upstreamPort = null;
	let gateway = null;
	let gatewayPort = null;

	// what the check got, and how it answers
	let asked = [];
	let answer = null;
	// what the service got
	let served = [];
	// per test: the registry custom gateway value, the user, the call event marks
	let state = null;
	let errors = [];
	let log = {
		"error": (msg) => errors.push(msg),
		"info": () => {},
		"debug": () => {},
		"warn": () => {}
	};

	before((done) => {
		listen((req, res) => {
			readAll(req, (body) => {
				asked.push({"headers": req.headers, "url": req.url, "question": JSON.parse(body.toString())});
				answer(req, res);
			});
		}, (server, port) => {
			check = server;
			checkPort = port;
			listen((req, res) => {
				readAll(req, (body) => {
					served.push({"headers": req.headers, "url": req.url, "body": body.toString()});
					res.writeHead(200, {"Content-Type": "application/json"});
					res.end(JSON.stringify({"result": true, "data": {}}));
				});
			}, (server2, port2) => {
				upstream = server2;
				upstreamPort = port2;

				let app = connect();
				app.use(responseMw({"controllerResponse": true}));
				// what the gateway knows after mt
				app.use((req, res, next) => {
					let parsed = new URL(req.url, "http://localhost");
					let sp = libParseURL(req.url, {"pathname": parsed.pathname, "path": parsed.pathname + parsed.search});
					sp.version = "1";
					sp.keyObj = {"application": {"product": "PROD", "package": "PROD_PCK"}};
					req.soajs.registry = {"custom": {"gateway": {"value": state.gateway}}};
					req.soajs.tenant = {"id": "t1", "code": "TNT", "main": state.main || null};
					req.soajs.controller = {"serviceParams": sp};
					req.soajs.callEvent = state.marks;
					req.soajs.requestId = "req-1";
					req.soajs.log = log;
					if (state.user) {
						req.soajs.uracDriver = {
							"id": state.user.id,
							"bearerTokenUser": state.user.token || null,
							"getProfile": () => ({"username": state.user.username})
						};
					}
					next();
				});
				app.use(mw({"log": log, "regEnvironment": "DEV"}));
				app.use(idempotencyMw({"log": log, "gatewayDB": {}}));
				// the service, through the gateway's proxy
				app.use((req, res) => {
					state.reached++;
					let headers = Object.assign({}, req.headers);
					lib.proxyRequest(req, res, {
						"hostname": "127.0.0.1",
						"port": upstreamPort,
						"path": req.url,
						"method": req.method,
						"headers": headers
					}).catch(() => {});
				});
				listen(app, (server3, port3) => {
					gateway = server3;
					gatewayPort = port3;
					done();
				});
			});
		});
	});

	after((done) => {
		check.close(() => upstream.close(() => gateway.close(done)));
	});

	let base = (extra) => Object.assign({
		"enabled": true,
		"url": "http://127.0.0.1:" + checkPort + "/access/v1/evaluation",
		"secretHeader": "x-check-secret",
		"timeoutMs": 300,
		"services": {"orders": {"apis": ["POST /orders", "DELETE /orders/:id", "GET /orders/:id/label"]}}
	}, extra || {});

	beforeEach(() => {
		process.env.SOAJS_GATEWAY_POLICY_SECRET = SECRET;
		delete process.env.SOAJS_GATEWAY_POLICY_SECRET_FILE;
		mw.clearSecretCache();
		logOnceLib.resetLogOnce();
		asked = [];
		served = [];
		errors = [];
		answer = (req, res) => {
			res.writeHead(200, {"Content-Type": "application/json"});
			res.end(JSON.stringify({"decision": true}));
		};
		state = {"gateway": {"policyCheck": base()}, "marks": {}, "reached": 0, "user": null};
	});

	after(() => {
		delete process.env.SOAJS_GATEWAY_POLICY_SECRET;
	});

	let answerWith = (status, body, delay) => {
		answer = (req, res) => {
			let send = () => {
				res.writeHead(status, {"Content-Type": "application/json"});
				res.end(typeof body === "string" ? body : JSON.stringify(body));
			};
			if (delay) {
				return setTimeout(send, delay);
			}
			send();
		};
	};

	/**
	 * A call to the gateway: {method, path, headers, body, chunks}; cb(status, headers, json)
	 */
	let call = (opts, cb) => {
		let headers = Object.assign({}, opts.headers || {});
		let body = (opts.body === undefined) ? null : (typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body));
		if (body !== null) {
			headers["content-type"] = headers["content-type"] || "application/json";
			headers["content-length"] = Buffer.byteLength(body);
		}
		let r = http.request({
			"hostname": "127.0.0.1",
			"port": gatewayPort,
			"path": opts.path,
			"method": opts.method || "POST",
			"headers": headers
		}, (res) => {
			readAll(res, (text) => {
				let json = null;
				try {
					json = JSON.parse(text.toString());
				} catch (e) {
					json = null;
				}
				cb(res.statusCode, res.headers, json);
			});
		});
		r.on("error", (err) => cb(0, {}, {"error": err.code}));
		if (opts.chunks) {
			opts.chunks.forEach((c) => r.write(c));
		} else if (body !== null) {
			r.write(body);
		}
		r.end();
	};

	describe("off, or not marked: the check is not asked and the body is streamed", () => {
		it("no configuration, enabled not true, no url", (done) => {
			state.gateway = {};
			call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status) => {
				assert.strictEqual(status, 200);
				state.gateway = {"policyCheck": base({"enabled": "true"})};
				call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status2) => {
					assert.strictEqual(status2, 200);
					state.gateway = {"policyCheck": base({"url": ""})};
					call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status3) => {
						assert.strictEqual(status3, 200);
						assert.strictEqual(asked.length, 0);
						assert.strictEqual(served.length, 3);
						assert.strictEqual(served[2].body, '{"a":1}');
						assert.deepStrictEqual(state.marks, {});
						done();
					});
				});
			});
		});

		it("an api that is not listed and a service that is not marked", (done) => {
			call({"path": "/orders/v1/orders/42", "method": "PUT", "body": {"a": 1}}, (status) => {
				assert.strictEqual(status, 200);
				call({"path": "/billing/v1/orders", "body": {"a": 1}}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.strictEqual(asked.length, 0);
					assert.strictEqual(served[0].body, '{"a":1}');
					done();
				});
			});
		});

		it("no secret: off, and said once at error", (done) => {
			delete process.env.SOAJS_GATEWAY_POLICY_SECRET;
			call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status) => {
				assert.strictEqual(status, 200);
				call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.strictEqual(asked.length, 0);
					let said = errors.filter((e) => e.indexOf("no secret") !== -1);
					assert.ok(said.length <= 1);
					assert.ok(errors.every((e) => e.indexOf(SECRET) === -1));
					done();
				});
			});
		});
	});

	describe("subjects", () => {
		let agent = {"id": "u1", "username": "agent1", "token": {"id": "u1", "restrictedTo": {"key": "k"}}};
		let user = {"id": "u2", "username": "bob"};

		it("agent only: a user and a tenant go on with no question and no mark, an agent is asked", (done) => {
			state.gateway = {"policyCheck": base({"subjects": ["agent"]})};
			state.user = user;
			call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status) => {
				assert.strictEqual(status, 200);
				state.user = null;
				call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.strictEqual(asked.length, 0);
					assert.strictEqual(served.length, 2);
					assert.strictEqual(served[0].body, '{"a":1}');
					assert.deepStrictEqual(state.marks, {});
					state.user = agent;
					call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status3) => {
						assert.strictEqual(status3, 200);
						assert.strictEqual(asked.length, 1);
						assert.strictEqual(asked[0].question.subject.type, "agent");
						assert.strictEqual(state.marks.policy, "allow");
						done();
					});
				});
			});
		});

		it("a service entry's subjects replace the global ones, an empty one means every subject", (done) => {
			let config = base({"subjects": ["agent"]});
			config.services.orders.subjects = ["user"];
			state.gateway = {"policyCheck": config};
			state.user = agent;
			call({"path": "/orders/v1/orders", "body": {}}, (status) => {
				assert.strictEqual(status, 200);
				assert.strictEqual(asked.length, 0);
				state.user = user;
				call({"path": "/orders/v1/orders", "body": {}}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.strictEqual(asked.length, 1);
					config.services.orders.subjects = [];
					state.user = null;
					call({"path": "/orders/v1/orders", "body": {}}, (status3) => {
						assert.strictEqual(status3, 200);
						assert.strictEqual(asked.length, 2);
						assert.strictEqual(asked[1].question.subject.type, "tenant");
						done();
					});
				});
			});
		});

		it("unknown types are ignored; none known: every subject, said once at error", (done) => {
			state.gateway = {"policyCheck": base({"subjects": ["robot", "agent"]})};
			state.user = user;
			call({"path": "/orders/v1/orders", "body": {}}, (status) => {
				assert.strictEqual(status, 200);
				assert.strictEqual(asked.length, 0);
				state.gateway = {"policyCheck": base({"subjects": ["robot", 5]})};
				call({"path": "/orders/v1/orders", "body": {}}, (status2) => {
					assert.strictEqual(status2, 200);
					call({"path": "/orders/v1/orders", "body": {}}, (status3) => {
						assert.strictEqual(status3, 200);
						assert.strictEqual(asked.length, 2);
						let said = errors.filter((e) => e.indexOf("no known subject type") !== -1);
						assert.strictEqual(said.length, 1);
						done();
					});
				});
			});
		});

		it("subjectsOf: missing, not an array, duplicates", () => {
			assert.strictEqual(mw.subjectsOf({}, {}, "s", log), null);
			assert.strictEqual(mw.subjectsOf({"subjects": "agent"}, {}, "s", log), null);
			assert.deepStrictEqual(mw.subjectsOf({"subjects": ["user", "user", "tenant"]}, null, "s", log), ["user", "tenant"]);
			assert.strictEqual(mw.subjectsOf({"subjects": ["user"]}, {"subjects": []}, "s", log), null);
		});
	});

	describe("idempotency key", () => {
		const KEY = "3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b";
		it("sent with its ttl when the idempotency step handles the call, else null; not in argsDigest", (done) => {
			state.gateway = {"policyCheck": base(), "idempotency": {"services": {"orders": {"enabled": true, "ttl": 5000, "apis": ["POST /orders"]}}}};
			call({"path": "/orders/v1/orders", "body": {}, "headers": {"idempotency-key": KEY}}, (status) => {
				assert.strictEqual(status, 200);
				assert.strictEqual(asked[0].question.context.idempotencyKey, KEY);
				assert.strictEqual(asked[0].question.context.idempotencyTtlMs, 5000);
				call({"path": "/orders/v1/orders", "body": {}}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.strictEqual(asked[1].question.context.idempotencyKey, null);
					assert.strictEqual(asked[1].question.context.idempotencyTtlMs, null);
					assert.strictEqual(asked[1].question.context.argsDigest, asked[0].question.context.argsDigest);
					// DELETE /orders/:id is checked, not an idempotency api
					call({"method": "DELETE", "path": "/orders/v1/orders/9", "headers": {"idempotency-key": KEY}}, (status3) => {
						assert.strictEqual(status3, 200);
						assert.strictEqual(asked[2].question.context.idempotencyKey, null);
						assert.strictEqual(asked[2].question.context.idempotencyTtlMs, null);
						done();
					});
				});
			});
		});
	});

	describe("allow", () => {
		it("the AuthZEN question, the secret header, and the body the service gets", (done) => {
			state.user = {"id": "u1", "username": "agent1", "token": {"id": "u1", "restrictedTo": {"key": "k"}}};
			let body = '{"amount": 1200, "to": "x"}';
			call({"path": "/orders/v1/orders?z=2&a=1&a=0", "body": body}, (status, headers, json) => {
				assert.strictEqual(status, 200);
				assert.deepStrictEqual(json, {"result": true, "data": {}});
				assert.strictEqual(asked.length, 1);
				assert.strictEqual(asked[0].url, "/access/v1/evaluation");
				assert.strictEqual(asked[0].headers["x-check-secret"], SECRET);
				assert.strictEqual(asked[0].headers["content-type"], "application/json");
				assert.deepStrictEqual(asked[0].question, {
					"subject": {"type": "agent", "id": "u1",
						"properties": {"username": "agent1", "tenant": {"id": "t1", "code": "TNT", "main": null}}},
					"action": {"name": "POST /orders", "properties": {"method": "POST"}},
					"resource": {"type": "api", "id": "orders/1/orders",
						"properties": {"service": "orders", "version": "1", "path": "/orders",
							"params": {}, "query": {"z": "2", "a": "0"}, "body": {"amount": 1200, "to": "x"}}},
					"context": {"requestId": "req-1", "env": "dev", "product": "PROD", "package": "PROD_PCK",
						"argsDigest": sha("POST", "/orders", "a=1&a=0&z=2", body), "mcpTool": null, "approvalId": null,
						"idempotencyKey": null, "idempotencyTtlMs": null}
				});
				assert.strictEqual(served.length, 1);
				assert.strictEqual(served[0].body, body);
				assert.strictEqual(state.marks.policy, "allow");
				done();
			});
		});

		it("a user, a tenant with no user, a sub tenant; path params; unknown answer fields ignored", (done) => {
			answerWith(200, {"decision": true, "context": {"reason_admin": "fine", "x": 1}, "extra": [1]});
			state.user = {"id": "u2", "username": "bob"};
			state.main = {"id": "t0", "code": "MAIN"};
			call({"path": "/orders/v1/orders/a%20b", "method": "DELETE"}, (status) => {
				assert.strictEqual(status, 200);
				let q = asked[0].question;
				assert.deepStrictEqual(q.subject, {"type": "user", "id": "u2",
					"properties": {"username": "bob", "tenant": {"id": "t1", "code": "TNT", "main": {"id": "t0", "code": "MAIN"}}}});
				assert.strictEqual(q.action.name, "DELETE /orders/:id");
				assert.strictEqual(q.resource.id, "orders/1/orders/:id");
				assert.deepStrictEqual(q.resource.properties.params, {"id": "a b"});
				assert.ok(!Object.hasOwnProperty.call(q.resource.properties, "body"));
				assert.strictEqual(q.context.argsDigest, sha("DELETE", "/orders/a%20b", "", null));
				state.user = null;
				state.main = null;
				call({"path": "/orders/v1/orders/1/label", "method": "GET"}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.deepStrictEqual(asked[1].question.subject, {"type": "tenant", "id": "t1", "properties": {"code": "TNT", "main": null}});
					done();
				});
			});
		});

		it("a service with no apis: every api, GET included", (done) => {
			state.gateway.policyCheck.services = {"orders": {}};
			call({"path": "/orders/v1/anything/here", "method": "GET"}, (status) => {
				assert.strictEqual(status, 200);
				assert.strictEqual(asked.length, 1);
				assert.strictEqual(asked[0].question.action.name, "GET /anything/here");
				done();
			});
		});

		it("a body that is not JSON is not sent, the digest covers it", (done) => {
			call({"path": "/orders/v1/orders", "body": "a=1&b=2", "headers": {"content-type": "application/x-www-form-urlencoded"}}, (status) => {
				assert.strictEqual(status, 200);
				assert.ok(!Object.hasOwnProperty.call(asked[0].question.resource.properties, "body"));
				assert.strictEqual(asked[0].question.context.argsDigest, sha("POST", "/orders", "", "a=1&b=2"));
				assert.strictEqual(served[0].body, "a=1&b=2");
				done();
			});
		});
	});

	describe("redaction", () => {
		it("the fields named are replaced before sending, the digest is on the original", (done) => {
			state.gateway.policyCheck.services.orders.redact = {
				"POST /orders": ["body.card", "body.items.*.secret", "query.token", "body.missing.field"]
			};
			let body = JSON.stringify({"card": "4111", "items": [{"secret": "s1", "n": 1}, {"n": 2}], "amount": 5});
			call({"path": "/orders/v1/orders?token=abc&x=1", "body": body}, (status) => {
				assert.strictEqual(status, 200);
				let props = asked[0].question.resource.properties;
				assert.deepStrictEqual(props.body, {"card": "[redacted]", "items": [{"secret": "[redacted]", "n": 1}, {"n": 2}], "amount": 5});
				assert.deepStrictEqual(props.query, {"token": "[redacted]", "x": "1"});
				assert.strictEqual(asked[0].question.context.argsDigest, sha("POST", "/orders", "token=abc&x=1", body));
				assert.strictEqual(served[0].body, body);
				done();
			});
		});
	});

	describe("deny", () => {
		it("403, 184, reason_user to the caller, reason_admin to the log; the service is not called", (done) => {
			answerWith(200, {"decision": false, "context": {"reason_user": "Over your limit.", "reason_admin": "rule 7"}});
			call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status, headers, json) => {
				assert.strictEqual(status, 403);
				assert.deepStrictEqual(json, {"result": false, "errors": {"codes": [184], "details": [{"code": 184, "message": "Over your limit."}]}});
				assert.strictEqual(state.reached, 0);
				assert.strictEqual(served.length, 0);
				assert.strictEqual(state.marks.policy, "deny");
				assert.ok(errors.some((e) => e.indexOf("rule 7") !== -1));
				answerWith(200, {"decision": false});
				call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status2, headers2, json2) => {
					assert.strictEqual(status2, 403);
					assert.strictEqual(json2.errors.details[0].message, "Refused by the policy check.");
					done();
				});
			});
		});
	});

	describe("pending", () => {
		it("428, 183, Retry-After and the approval id; the retry carries it to the check", (done) => {
			answerWith(200, {"decision": false, "context": {"pending": {"approvalId": "ap-1", "retryAfter": 30}}});
			call({"path": "/orders/v1/orders/42", "method": "DELETE"}, (status, headers, json) => {
				assert.strictEqual(status, 428);
				assert.strictEqual(headers["retry-after"], "30");
				assert.deepStrictEqual(json, {
					"result": false,
					"errors": {"codes": [183], "details": [{"code": 183, "message": "Waiting for approval."}]},
					"approvalId": "ap-1",
					"retryAfter": 30
				});
				assert.strictEqual(state.marks.policy, "pending");
				assert.strictEqual(state.marks.approvalId, "ap-1");
				assert.strictEqual(served.length, 0);
				answerWith(200, {"decision": true});
				state.marks = {};
				call({"path": "/orders/v1/orders/42", "method": "DELETE", "headers": {"approval-id": "ap-1"}}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.strictEqual(asked[1].question.context.approvalId, "ap-1");
					assert.strictEqual(asked[1].question.context.argsDigest, asked[0].question.context.argsDigest);
					assert.strictEqual(state.marks.policy, "allow");
					assert.strictEqual(state.marks.approvalId, "ap-1");
					assert.strictEqual(served.length, 1);
					done();
				});
			});
		});

		it("no retryAfter: no header; an approval id header that is not printable or too long is not sent", (done) => {
			answerWith(200, {"decision": false, "context": {"pending": {"approvalId": "ap-2"}}});
			call({"path": "/orders/v1/orders", "body": {}, "headers": {"approval-id": "x".repeat(300)}}, (status, headers, json) => {
				assert.strictEqual(status, 428);
				assert.ok(!headers["retry-after"]);
				assert.strictEqual(json.retryAfter, null);
				assert.strictEqual(asked[0].question.context.approvalId, null);
				done();
			});
		});
	});

	describe("errors, by onError", () => {
		let expectError = (prepare, done) => {
			prepare();
			call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status, headers, json) => {
				assert.strictEqual(status, 503);
				assert.deepStrictEqual(json.errors.codes, [185]);
				assert.strictEqual(state.marks.policy, "error");
				assert.strictEqual(served.length, 0);
				done();
			});
		};

		it("a check that does not answer in timeoutMs", (done) => {
			let start = Date.now();
			expectError(() => answerWith(200, {"decision": true}, 1000), () => {
				assert.ok(Date.now() - start < 900);
				assert.ok(errors.some((e) => e.indexOf("timed out") !== -1));
				done();
			});
		});
		it("a status other than 200", (done) => {
			expectError(() => answerWith(500, {"decision": true}), done);
		});
		it("an answer that is not JSON", (done) => {
			expectError(() => answerWith(200, "<html>"), done);
		});
		it("an answer with no boolean decision", (done) => {
			expectError(() => answerWith(200, {"decision": "true"}), done);
		});
		it("pending with no approval id", (done) => {
			expectError(() => answerWith(200, {"decision": false, "context": {"pending": {"retryAfter": 3}}}), done);
		});
		it("pending with an approval id of 257 characters, or with a space: an error, the id never logged", (done) => {
			let long = "a".repeat(257);
			expectError(() => answerWith(200, {"decision": false, "context": {"pending": {"approvalId": long}}}), () => {
				assert.ok(errors.some((e) => e.indexOf("not 1 to 256 printable characters") !== -1));
				assert.ok(errors.every((e) => e.indexOf(long) === -1));
				assert.ok(!state.marks.approvalId);
				errors = [];
				state.marks = {};
				expectError(() => answerWith(200, {"decision": false, "context": {"pending": {"approvalId": "ap 1"}}}), () => {
					assert.ok(errors.every((e) => e.indexOf("ap 1") === -1));
					// 256 printable characters is an id
					state.marks = {};
					answerWith(200, {"decision": false, "context": {"pending": {"approvalId": "b".repeat(256)}}});
					call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status, headers, json) => {
						assert.strictEqual(status, 428);
						assert.strictEqual(json.approvalId, "b".repeat(256));
						done();
					});
				});
			});
		});
		it("a check that refuses the connection", (done) => {
			expectError(() => {
				state.gateway.policyCheck.url = "http://127.0.0.1:1/check";
			}, done);
		});
		it("the secret is never logged", (done) => {
			expectError(() => answerWith(500, {}), () => {
				assert.ok(errors.length > 0);
				assert.ok(errors.every((e) => e.indexOf(SECRET) === -1));
				done();
			});
		});

		it("onError allow, per service or global: the call goes on", (done) => {
			answerWith(200, {"decision": true}, 1000);
			state.gateway.policyCheck.services.orders.onError = "allow";
			call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status) => {
				assert.strictEqual(status, 200);
				assert.strictEqual(state.marks.policy, "error");
				assert.strictEqual(served[0].body, '{"a":1}');
				state.gateway.policyCheck.services.orders.onError = undefined;
				state.gateway.policyCheck.onError = "allow";
				state.gateway.policyCheck.url = "http://127.0.0.1:1/check";
				call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status2) => {
					assert.strictEqual(status2, 200);
					// a service deny overrides a global allow
					state.gateway.policyCheck.services.orders.onError = "deny";
					call({"path": "/orders/v1/orders", "body": {"a": 1}}, (status3) => {
						assert.strictEqual(status3, 503);
						done();
					});
				});
			});
		});
	});

	describe("the body limit", () => {
		it("a Content-Length over maxBodyBytes: 413, 186, the check is not asked", (done) => {
			state.gateway.policyCheck.maxBodyBytes = 10;
			call({"path": "/orders/v1/orders", "body": '{"a":"0123456789"}'}, (status, headers, json) => {
				assert.strictEqual(status, 413);
				assert.deepStrictEqual(json.errors.codes, [186]);
				assert.strictEqual(asked.length, 0);
				assert.strictEqual(served.length, 0);
				done();
			});
		});

		it("a chunked body over maxBodyBytes: 413; under it: checked and sent whole", (done) => {
			state.gateway.policyCheck.maxBodyBytes = 10;
			call({"path": "/orders/v1/orders", "headers": {"content-type": "application/json"}, "chunks": ['{"a":', '"0123', '456789"}']}, (status, headers, json) => {
				assert.strictEqual(status, 413);
				assert.deepStrictEqual(json.errors.codes, [186]);
				assert.strictEqual(asked.length, 0);
				state.gateway.policyCheck.maxBodyBytes = 1024;
				call({"path": "/orders/v1/orders", "headers": {"content-type": "application/json"}, "chunks": ['{"a":', '"01"}']}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.deepStrictEqual(asked[0].question.resource.properties.body, {"a": "01"});
					assert.strictEqual(served[0].body, '{"a":"01"}');
					done();
				});
			});
		});
	});

	describe("the tool name of an MCP call", () => {
		it("taken from the gateway's own call only; both headers are removed", (done) => {
			let own = loopback.headers("orders_create");
			call({"path": "/orders/v1/orders", "body": {}, "headers": own}, (status) => {
				assert.strictEqual(status, 200);
				assert.strictEqual(asked[0].question.context.mcpTool, "orders_create");
				assert.ok(!served[0].headers["x-soajs-mcp-tool"]);
				assert.ok(!served[0].headers["x-soajs-mcp-call"]);
				let forged = {"x-soajs-mcp-tool": "orders_create", "x-soajs-mcp-call": "0".repeat(64)};
				call({"path": "/orders/v1/orders", "body": {}, "headers": forged}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.strictEqual(asked[1].question.context.mcpTool, null);
					assert.ok(!served[1].headers["x-soajs-mcp-tool"]);
					assert.ok(!served[1].headers["x-soajs-mcp-call"]);
					call({"path": "/orders/v1/orders", "body": {}, "headers": {"x-soajs-mcp-tool": "orders_create"}}, (status3) => {
						assert.strictEqual(status3, 200);
						assert.strictEqual(asked[2].question.context.mcpTool, null);
						assert.ok(!served[2].headers["x-soajs-mcp-tool"]);
						done();
					});
				});
			});
		});

		it("removed when the check is off as well", (done) => {
			state.gateway = {};
			call({"path": "/orders/v1/orders", "body": {}, "headers": loopback.headers("orders_create")}, (status) => {
				assert.strictEqual(status, 200);
				assert.ok(!served[0].headers["x-soajs-mcp-tool"]);
				assert.ok(!served[0].headers["x-soajs-mcp-call"]);
				done();
			});
		});
	});

	describe("path variants of a marked api are checked", () => {
		let deny = () => answerWith(200, {"decision": false, "context": {"reason_user": "no"}});
		let expectChecked = (opts, cb) => {
			deny();
			call(opts, (status) => {
				assert.strictEqual(status, 403, opts.path);
				assert.strictEqual(served.length, 0, opts.path);
				cb(asked[asked.length - 1].question);
			});
		};

		it("a trailing slash: matched, named and parametered as the route; the path and digest as received", (done) => {
			expectChecked({"path": "/orders/v1/orders/42/", "method": "DELETE"}, (q) => {
				assert.strictEqual(q.action.name, "DELETE /orders/:id");
				assert.strictEqual(q.resource.id, "orders/1/orders/:id");
				assert.deepStrictEqual(q.resource.properties.params, {"id": "42"});
				assert.strictEqual(q.resource.properties.path, "/orders/42/");
				assert.strictEqual(q.context.argsDigest, sha("DELETE", "/orders/42/", "", null));
				done();
			});
		});

		it("upper case static segments", (done) => {
			expectChecked({"path": "/orders/v1/ORDERS/42", "method": "DELETE"}, (q) => {
				assert.strictEqual(q.action.name, "DELETE /orders/:id");
				assert.deepStrictEqual(q.resource.properties.params, {"id": "42"});
				assert.strictEqual(q.resource.properties.path, "/ORDERS/42");
				expectChecked({"path": "/orders/v1/Orders", "body": {}}, (q2) => {
					assert.strictEqual(q2.action.name, "POST /orders");
					done();
				});
			});
		});

		it("repeated slashes", (done) => {
			expectChecked({"path": "/orders/v1//orders//42", "method": "DELETE"}, (q) => {
				assert.strictEqual(q.action.name, "DELETE /orders/:id");
				assert.deepStrictEqual(q.resource.properties.params, {"id": "42"});
				assert.strictEqual(q.resource.properties.path, "//orders//42");
				done();
			});
		});

		it("an encoded static segment, and an encoded slash that stays inside its param", (done) => {
			expectChecked({"path": "/orders/v1/%6Frders/a%2Fb", "method": "DELETE"}, (q) => {
				assert.strictEqual(q.action.name, "DELETE /orders/:id");
				assert.deepStrictEqual(q.resource.properties.params, {"id": "a/b"});
				// three segments with an encoded slash in the middle one: GET /orders/:id/label
				expectChecked({"path": "/orders/v1/orders/x%2Fy/label", "method": "GET"}, (q2) => {
					assert.strictEqual(q2.action.name, "GET /orders/:id/label");
					assert.deepStrictEqual(q2.resource.properties.params, {"id": "x/y"});
					done();
				});
			});
		});

		it("redact keys are normalized as the apis are", (done) => {
			state.gateway.policyCheck.services.orders.redact = {"post /Orders/": ["body.card"]};
			expectChecked({"path": "/orders/v1/orders/", "body": {"card": "4111"}}, (q) => {
				assert.deepStrictEqual(q.resource.properties.body, {"card": "[redacted]"});
				done();
			});
		});

		it("a different api is still not marked", (done) => {
			call({"path": "/orders/v1/orders/42/extra", "method": "DELETE"}, (status) => {
				assert.strictEqual(status, 200);
				assert.strictEqual(asked.length, 0);
				done();
			});
		});
	});

	describe("the order: before idempotency", () => {
		it("a refused or waiting call takes no idempotency lock", (done) => {
			state.gateway.idempotency = {"services": {"orders": {"enabled": true, "apis": ["POST /orders"]}}};
			let key = crypto.randomUUID();
			answerWith(200, {"decision": false, "context": {"pending": {"approvalId": "ap-3", "retryAfter": 1}}});
			call({"path": "/orders/v1/orders", "body": {"a": 1}, "headers": {"idempotency-key": key}}, (status) => {
				assert.strictEqual(status, 428);
				Promise.resolve(idempotencyMw.model.memory.get({"l1": "t1", "l2": key})).then((locked) => {
					assert.ok(!locked);
					answerWith(200, {"decision": true});
					call({"path": "/orders/v1/orders", "body": {"a": 1}, "headers": {"idempotency-key": key, "approval-id": "ap-3"}}, (status2) => {
						assert.strictEqual(status2, 200);
						assert.strictEqual(served.length, 1);
						done();
					});
				}).catch(done);
			});
		});

		it("server/controller.js: after mt, before idempotency, traffic and cache", () => {
			let source = fs.readFileSync(path.join(__dirname, "../../../../server/controller.js"), "utf8");
			let at = (s) => {
				let i = source.indexOf(s);
				assert.ok(i !== -1, s);
				return i;
			};
			let policy = at("app.use(policyCheck_mw(");
			assert.ok(at("app.use(mt_mw(") < policy);
			assert.ok(policy < at("app.use(idempotency_mw("));
			assert.ok(policy < at("app.use(traffic_mw("));
			assert.ok(policy < at("app.use(cache_mw("));
		});
	});

	describe("the secret from a file", () => {
		it("SOAJS_GATEWAY_POLICY_SECRET_FILE, read once", (done) => {
			delete process.env.SOAJS_GATEWAY_POLICY_SECRET;
			let file = path.join(os.tmpdir(), "policy-secret-" + process.pid);
			fs.writeFileSync(file, "from-file\n");
			process.env.SOAJS_GATEWAY_POLICY_SECRET_FILE = file;
			call({"path": "/orders/v1/orders", "body": {}}, (status) => {
				assert.strictEqual(status, 200);
				assert.strictEqual(asked[0].headers["x-check-secret"], "from-file");
				fs.unlinkSync(file);
				call({"path": "/orders/v1/orders", "body": {}}, (status2) => {
					assert.strictEqual(status2, 200);
					assert.strictEqual(asked[1].headers["x-check-secret"], "from-file");
					delete process.env.SOAJS_GATEWAY_POLICY_SECRET_FILE;
					done();
				});
			});
		});
	});

	describe("helpers", () => {
		it("matchApi returns the entry, marks a tool's route", () => {
			assert.strictEqual(mw.matchApi("DELETE", "/orders/9", ["POST /orders", "DELETE /orders/:id"]), "DELETE /orders/:id");
			assert.strictEqual(mw.matchApi("PUT", "/orders/9", ["DELETE /orders/:id"]), null);
			assert.strictEqual(mw.matchApi("PUT", "/orders/9", null), null);
			assert.strictEqual(mw.matchApi("delete", "/Orders//9/", ["DELETE /orders/:id/"]), "DELETE /orders/:id/");
			assert.strictEqual(mw.matchApi("DELETE", "/orders", ["DELETE /orders/:id"]), null);
			assert.strictEqual(mw.matchApi("DELETE", "/orders/9", ["DELETE"]), null);
			assert.strictEqual(mw.normalizePath("//a//b/"), "/a/b");
			assert.strictEqual(mw.normalizePath("/"), "/");
			assert.deepStrictEqual(mw.paramsOf("/a/:x/:y", "/a//1%2F2/3/"), {"x": "1/2", "y": "3"});
			assert.strictEqual(mw.marks({}, "GET", "/x"), true);
			assert.strictEqual(mw.marks({"apis": ["GET /x"]}, "GET", "/x"), true);
			assert.strictEqual(mw.marks({"apis": ["GET /x"]}, "GET", "/y"), false);
			assert.strictEqual(mw.marks(null, "GET", "/x"), false);
		});

		it("sortedQuery keeps the order of a repeated name", () => {
			assert.strictEqual(mw.sortedQuery("b=2&a=x%20y&b=1"), "a=x+y&b=2&b=1");
			assert.strictEqual(mw.sortedQuery(""), "");
		});

		it("lib/request sendBody: the buffer read by the check, else the stream", (done) => {
			let ended = null;
			let piped = false;
			lib.sendBody({"soajs": {"policyBody": Buffer.from("abc")}}, {"end": (b) => {
				ended = b.toString();
			}});
			assert.strictEqual(ended, "abc");
			lib.sendBody({"soajs": {}, "pipe": () => {
				piped = true;
			}}, {});
			assert.ok(piped);
			done();
		});
	});
});
