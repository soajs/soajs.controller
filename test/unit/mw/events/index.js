"use strict";

const helper = require("../../../helper.js");
const assert = require('assert');
const EventEmitter = require('events');

const mw = helper.requireModule('./mw/events/index');
const ipLib = helper.requireModule('./mw/events/ip');
const logOnceLib = helper.requireModule('./lib/logOnce');
const apiPathParam2apiRegExp = helper.requireModule('./lib/apiPathParam2apiRegExp');

const SECRET_KEY = "5bbf311a30f4acaec52b7472be854cc9secret";

describe("Unit test for: mw - events, the call event", () => {
	let got;
	let registry;
	let logged;

	let run = (prepare, answer, done) => {
		let req = {
			"method": "GET",
			"headers": {"key": SECRET_KEY, "authorization": "Bearer tok456"},
			"query": {"secret": "qvalue", "access_token": "tok123"},
			"getClientIP": () => "10.1.2.3",
			"soajs": {
				"registry": registry,
				"controller": {"serviceParams": {"service_n": "orders", "service_v": "1"}},
				"controllerResponse": function () {}
			}
		};
		let res = new EventEmitter();
		res.statusCode = 200;
		let functionMw = mw({
			"log": {"error": (m) => logged.push(m), "info": () => {}, "debug": () => {}},
			"registry": () => registry,
			"regEnvironment": "DEV",
			"serviceName": "controller",
			"serviceVersion": "1"
		});
		mw.emitter.setTestSink({
			"write": (batch, cb) => {
				got = got.concat(batch);
				return cb();
			}
		});
		functionMw(req, res, () => {
			if (prepare) {
				prepare(req);
			}
			answer(req, res);
			res.emit('finish');
			mw.emitter.flush(() => done(req));
		});
	};

	let config = (extra) => {
		registry = {"custom": {"gateway": {"value": {"events": Object.assign({"enabled": true, "sink": "log"}, extra || {})}}}};
	};

	beforeEach(() => {
		got = [];
		logged = [];
		logOnceLib.resetLogOnce();
		config();
	});

	it("off: nothing is wrapped and no event is written", (done) => {
		registry = {"custom": {"gateway": {"value": {"events": {"enabled": false, "sink": "log"}}}}};
		let original = null;
		let req = {"soajs": {"registry": registry, "controllerResponse": function () {}}};
		original = req.soajs.controllerResponse;
		let functionMw = mw({"log": {"error": () => {}}, "registry": () => registry});
		functionMw(req, new EventEmitter(), () => {
			assert.strictEqual(req.soajs.controllerResponse, original);
			assert.strictEqual(req.soajs.callEvent, undefined);
			done();
		});
	});

	it("the fields; the route, not the path; no key, token, query value or body", (done) => {
		let acl = apiPathParam2apiRegExp({"access": true, "apis": {"/orders/:id": {"access": true}}});
		run((req) => {
			let sp = req.soajs.controller.serviceParams;
			sp.name = "orders";
			sp.version = "1";
			sp.path = "/orders/7";
			sp.finalAcl = acl;
			sp.keyObj = {
				"tenant": {"id": "tenant-123", "code": "MYTEN", "main": {"id": "main-1", "code": "MAIN"}, "key": {"iKey": "ikey", "eKey": SECRET_KEY}},
				"application": {"product": "PROD", "package": "P_PKG", "appId": "app1"}
			};
			req.oauth = {"bearerToken": {"user": {"id": "u1", "username": "agent1", "restrictedTo": {"tenant": "tenant-123", "key": SECRET_KEY}}}};
			req.soajs.callEvent.cache = "HIT";
		}, (req, res) => {
			res.statusCode = 200;
		}, () => {
			assert.strictEqual(got.length, 1);
			let ev = got[0];
			assert.ok(ev.ts instanceof Date);
			assert.ok(Number.isInteger(ev.durationMs) && ev.durationMs >= 0);
			assert.ok(ev.requestId);
			assert.deepStrictEqual(Object.assign({}, ev, {"ts": null, "durationMs": null, "requestId": null}), {
				"ts": null, "durationMs": null, "requestId": null,
				"env": "dev",
				"tenant": {"id": "tenant-123", "code": "MYTEN", "main": {"id": "main-1", "code": "MAIN"}},
				"product": "PROD", "package": "P_PKG", "appId": "app1",
				"user": {"id": "u1", "username": "agent1", "agent": true},
				"service": "orders", "version": "1", "method": "GET", "api": "/orders/:id",
				"status": 200, "cache": "HIT", "ip": "10.1.2.3"
			});
			let text = JSON.stringify(ev);
			[SECRET_KEY, "tok123", "tok456", "qvalue", "Bearer", "ikey"].forEach((secret) => {
				assert.strictEqual(text.indexOf(secret), -1, "the event carries " + secret);
			});
			done();
		});
	});

	it("a refusal: its status and SOAJS code; no route matched, no api", (done) => {
		run((req) => {
			req.soajs.controller.serviceParams.path = "/elsewhere";
			req.soajs.controller.serviceParams.finalAcl = apiPathParam2apiRegExp({"apis": {"/orders/:id": {}}});
		}, (req, res) => {
			res.statusCode = 401;
			req.soajs.controllerResponse({"code": 154, "msg": "x", "status": 401});
		}, () => {
			assert.strictEqual(got.length, 1);
			assert.strictEqual(got[0].status, 401);
			assert.strictEqual(got[0].code, 154);
			assert.strictEqual(got[0].api, undefined);
			assert.strictEqual(got[0].tenant, undefined);
			assert.strictEqual(got[0].user, undefined);
			done();
		});
	});

	it("the user's ACL in effect gives the route; one without the service gives none", (done) => {
		run((req) => {
			let sp = req.soajs.controller.serviceParams;
			sp.path = "/orders/7";
			sp.finalAcl = apiPathParam2apiRegExp({"apis": {"/orders/:id": {}}});
			sp.uracAclApplied = true;
			sp.uracFinalAcl = null;
		}, () => {}, () => {
			assert.strictEqual(got[0].api, undefined);
			done();
		});
	});

	it("the gateway's routes: /soajs/mcp with its tool, /soajs/proxy", (done) => {
		run((req) => {
			let sp = req.soajs.controller.serviceParams;
			sp.gatewayApi = true;
			sp.name = "controller";
			sp.version = "1";
			sp.path = "/soajs/mcp";
			req.soajs.callEvent.mcpTool = "orders_getOrder";
		}, () => {}, () => {
			assert.strictEqual(got[0].service, "controller");
			assert.strictEqual(got[0].api, "/soajs/mcp");
			assert.strictEqual(got[0].mcpTool, "orders_getOrder");
			got = [];
			run((req) => {
				let sp = req.soajs.controller.serviceParams;
				sp.proxy = true;
				sp.name = "x";
			}, () => {}, () => {
				assert.strictEqual(got[0].service, "controller");
				assert.strictEqual(got[0].version, "1");
				assert.strictEqual(got[0].api, "/soajs/proxy");
				done();
			});
		});
	});

	it("the policy check: its decision and approval id; the request id is shared", (done) => {
		let requestId = null;
		run((req) => {
			let sp = req.soajs.controller.serviceParams;
			sp.name = "orders";
			requestId = req.soajs.requestId;
			req.soajs.callEvent.policy = "pending";
			req.soajs.callEvent.approvalId = "ap-1";
		}, (req, res) => {
			res.statusCode = 428;
		}, () => {
			assert.ok(requestId);
			assert.strictEqual(got[0].requestId, requestId);
			assert.strictEqual(got[0].policy, "pending");
			assert.strictEqual(got[0].approvalId, "ap-1");
			got = [];
			run(null, () => {}, () => {
				assert.ok(!Object.hasOwnProperty.call(got[0], "policy"));
				assert.ok(!Object.hasOwnProperty.call(got[0], "approvalId"));
				done();
			});
		});
	});

	it("with services, only those enabled emit", (done) => {
		config({"services": {"orders": {"enabled": true}, "other": {"enabled": false}}});
		run(null, () => {}, () => {
			assert.strictEqual(got.length, 1);
			got = [];
			run((req) => {
				req.soajs.controller.serviceParams.service_n = "other";
			}, () => {}, () => {
				assert.strictEqual(got.length, 0);
				done();
			});
		});
	});

	describe("ip", () => {
		let ipOf = (mode, clientIP, cb) => {
			config(mode === undefined ? {} : {"ip": mode});
			run((req) => {
				req.getClientIP = () => clientIP;
			}, () => {}, () => cb(got[got.length - 1]));
		};

		it("full, the default: the address as received", (done) => {
			ipOf(undefined, "203.0.113.77", (event) => {
				assert.strictEqual(event.ip, "203.0.113.77");
				ipOf("full", "2001:db8:1:2::5", (event2) => {
					assert.strictEqual(event2.ip, "2001:db8:1:2::5");
					done();
				});
			});
		});

		it("truncate: IPv4 /24, IPv6 /48 compressed, IPv4-mapped as IPv4, not an IP left out", (done) => {
			ipOf("truncate", "203.0.113.77", (event) => {
				assert.strictEqual(event.ip, "203.0.113.0");
				ipOf("truncate", "2001:db8:1:2::5", (event2) => {
					assert.strictEqual(event2.ip, "2001:db8:1::");
					ipOf("truncate", "::ffff:198.51.100.9", (event3) => {
						assert.strictEqual(event3.ip, "198.51.100.0");
						ipOf("truncate", "not-an-ip", (event4) => {
							assert.ok(!Object.hasOwnProperty.call(event4, "ip"));
							done();
						});
					});
				});
			});
		});

		it("none: no ip; an unknown value: full, said once at error", (done) => {
			ipOf("none", "203.0.113.77", (event) => {
				assert.ok(!Object.hasOwnProperty.call(event, "ip"));
				ipOf("hash", "203.0.113.77", (event2) => {
					assert.strictEqual(event2.ip, "203.0.113.77");
					ipOf("hash", "203.0.113.77", () => {
						assert.strictEqual(logged.filter((m) => m.indexOf("configuration error: unknown call events ip [hash]; it can only be [full || truncate || none]. Using full.") !== -1).length, 1);
						done();
					});
				});
			});
		});

		it("truncate: the forms of IPv6", () => {
			let cases = {
				"2001:DB8:1:2:3:4:5:6": "2001:db8:1::",
				"2001:0db8:0001::": "2001:db8:1::",
				"2001::1": "2001::",
				"::": "::",
				"::1": "::",
				"fe80::1%eth0": "fe80::",
				"0:0:1::": "0:0:1::",
				"::ffff:7f00:1": "127.0.0.0",
				"64:ff9b::192.0.2.33": "64:ff9b::",
				"1.2.3": null,
				"2001:db8::1::2": null,
				"": null
			};
			Object.keys(cases).forEach((ip) => {
				assert.strictEqual(ipLib.truncate(ip), cases[ip], ip);
			});
			assert.strictEqual(ipLib.truncate(5), null);
		});
	});

	describe("subjects", () => {
		let agent = {"id": "a1", "username": "agent1", "restrictedTo": {"key": "k"}};
		let user = {"id": "u1", "username": "bob"};
		// the subject types of the calls, in order: an agent, a user, a tenant (no user)
		let three = (cb) => {
			let as = (u) => (req) => {
				if (u) {
					req.oauth = {"bearerToken": {"user": u}};
				}
			};
			run(as(agent), () => {}, () => run(as(user), () => {}, () => run(as(null), () => {}, () => cb(got.map((e) => e.user ? (e.user.agent ? "agent" : "user") : "tenant")))));
		};
		let none = "configuration error: call events subjects has no known subject type (agent, user, tenant); recording no events.";
		let unknown = (x) => "configuration error: unknown call events subject [" + x + "]; it can only be [agent || user || tenant]. Ignored.";

		it("missing, null or empty: every subject", (done) => {
			config({"subjects": null});
			three((types) => {
				assert.deepStrictEqual(types, ["agent", "user", "tenant"]);
				got = [];
				config({"subjects": []});
				three((types2) => {
					assert.deepStrictEqual(types2, ["agent", "user", "tenant"]);
					assert.deepStrictEqual(logged, []);
					done();
				});
			});
		});

		it("agent only: a user and a tenant write no event; with services, both must match", (done) => {
			config({"subjects": ["agent"]});
			three((types) => {
				assert.deepStrictEqual(types, ["agent"]);
				got = [];
				config({"subjects": ["agent", "tenant"], "services": {"orders": {"enabled": false}}});
				three((types2) => {
					assert.deepStrictEqual(types2, []);
					got = [];
					config({"subjects": ["user", "tenant"], "services": {"orders": {"enabled": true}}});
					three((types3) => {
						assert.deepStrictEqual(types3, ["user", "tenant"]);
						done();
					});
				});
			});
		});

		it("an unknown value is ignored and said once; no known type, or not a list: no events, said once", (done) => {
			config({"subjects": ["agent", "agnet"]});
			three((types) => {
				assert.deepStrictEqual(types, ["agent"]);
				assert.deepStrictEqual(logged, [unknown("agnet")]);
				got = [];
				logged = [];
				config({"subjects": ["agents", 5]});
				three((types2) => {
					assert.deepStrictEqual(types2, []);
					assert.deepStrictEqual(logged, [unknown("agents"), unknown("5"), none]);
					logOnceLib.resetLogOnce();
					logged = [];
					config({"subjects": "agent"});
					three((types3) => {
						assert.deepStrictEqual(types3, []);
						assert.deepStrictEqual(logged, [none]);
						config({"subjects": {"agent": true}});
						three((types4) => {
							assert.deepStrictEqual(types4, []);
							assert.deepStrictEqual(logged, [none]);
							done();
						});
					});
				});
			});
		});

		it("subjectTypeOf: the policy check's subject.type", () => {
			let req = (u) => ({"soajs": {}, "oauth": u ? {"bearerToken": {"user": u}} : undefined});
			assert.strictEqual(mw.subjectTypeOf(req(agent)), "agent");
			assert.strictEqual(mw.subjectTypeOf(req(user)), "user");
			assert.strictEqual(mw.subjectTypeOf(req(null)), "tenant");
			// a restricted token without id or username is no user
			assert.strictEqual(mw.subjectTypeOf(req({"restrictedTo": {"key": "k"}})), "tenant");
		});
	});

	it("routeOf: the exact route, else the last expression that matches", (done) => {
		let acl = apiPathParam2apiRegExp({"apis": {"/a/b": {}, "/a/:x": {}, "/:y/:z": {}}});
		assert.strictEqual(mw.routeOf(acl, "/a/b"), "/a/b");
		// the expressions are listed later routes first: the last match is the one mt's apiCheck takes
		assert.strictEqual(mw.routeOf(acl, "/a/c"), "/a/:x");
		assert.strictEqual(mw.routeOf(acl, "/q"), null);
		assert.strictEqual(mw.routeOf(null, "/a"), null);
		done();
	});
});
