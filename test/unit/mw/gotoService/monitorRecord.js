"use strict";

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

const assert = require('assert');
const sinon = require('sinon');

const path = require('path');

// the repository root, or its instrumented copy (APP_DIR_FOR_CODE_COVERAGE is relative to test/)
const base = path.resolve(__dirname, "../../..", process.env.APP_DIR_FOR_CODE_COVERAGE || "../") + "/";

describe("Unit test for: mw - gotoService monitor record", function () {
	let requestLib;
	let lightStub;
	let proxyStub;
	let sent;
	let proxyOutcome;
	let postOutcome;
	let monitorHost;
	let errors;
	let redirect;
	let preRedirectPath;
	let redirectPath;
	let savedPreRedirect;

	before(() => {
		requestLib = require(base + "lib/request.js");
		// the records sent to soamonitor
		lightStub = sinon.stub(requestLib, "httpRequestLight").callsFake((options) => {
			sent.push(options);
			if (postOutcome === "error") {
				return Promise.reject(new Error("made-up post failure"));
			}
			return Promise.resolve({"result": true});
		});
		// the service answers with a JSON body, or the call fails
		proxyStub = sinon.stub(requestLib, "proxyRequestMonitor").callsFake((req, res, requestOptions, extraOptions) => {
			if (proxyOutcome === "error") {
				return Promise.reject(new Error("made-up failure"));
			}
			// as res.writeHead does with the service's status
			res.statusCode = 201;
			if (extraOptions.events) {
				extraOptions.events.response("application/json");
				extraOptions.events.statusCode(200, {});
				extraOptions.events.data(Buffer.from('{"result":true}'));
			}
			return Promise.resolve();
		});
		preRedirectPath = require.resolve(base + "mw/gotoService/lib/preRedirect.js");
		redirectPath = require.resolve(base + "mw/gotoService/redirectToService.js");
		savedPreRedirect = require.cache[preRedirectPath];
		require.cache[preRedirectPath] = {
			"id": preRedirectPath, "filename": preRedirectPath, "loaded": true,
			"exports": (req, res, core, cb) => cb({"host": "127.0.0.1", "uri": "http://127.0.0.1:4999/item", "config": {}})
		};
		delete require.cache[redirectPath];
		redirect = require(redirectPath)({"core": {"error": {"getError": (code) => ({"code": code})}}});
	});

	after(() => {
		lightStub.restore();
		proxyStub.restore();
		delete require.cache[redirectPath];
		if (savedPreRedirect) {
			require.cache[preRedirectPath] = savedPreRedirect;
		} else {
			delete require.cache[preRedirectPath];
		}
	});

	beforeEach(() => {
		sent = [];
		errors = [];
		proxyOutcome = "ok";
		postOutcome = "ok";
		monitorHost = "127.0.0.1";
	});

	// made-up values
	const inject = JSON.stringify({"tenant": {"id": "a00000000000000000000001", "code": "TONE"}, "urac": {"username": "userone"}});

	function request(monitor, res) {
		return {
			"method": "GET",
			"headers": {"soajsinjectobj": inject, "accept": "text/plain"},
			"query": {},
			"on": () => {},
			"getClientIP": () => "192.0.2.10",
			"soajs": {
				"registry": {"custom": {"gateway": {"value": {"gotoService": {"monitor": monitor}}}}, "services": {}},
				"controller": {"serviceParams": {"name": "made", "version": "1", "parsedUrl": {"pathname": "/item"}, "registry": {"port": 4999}, "url": "/item"}},
				"awareness": {"getHost": (name, version, cb) => cb(monitorHost)},
				"log": {"error": (m) => errors.push(m), "debug": () => {}},
				// as the response middleware does: 135 is answered with 503 (soajs.core errors)
				"controllerResponse": () => {
					res.statusCode = 503;
				}
			}
		};
	}

	// serve sends a request through the middleware
	function serve(monitor) {
		let res = {"statusCode": 200};
		redirect(request(monitor, res), res);
	}

	// run serves a request and gives the records sent once it settles
	function run(monitor, cb) {
		serve(monitor);
		setTimeout(() => cb(sent.map((o) => o.data)), 20);
	}

	// later calls cb once the requests settled
	function later(ms, cb) {
		setTimeout(cb, ms);
	}

	it("sends a record without the response when req_response is off", (done) => {
		run({"req_response": false}, (records) => {
			assert.strictEqual(records.length, 1);
			let r = records[0];
			assert.strictEqual(r.name, "made");
			assert.strictEqual(r.api, "/item");
			assert.strictEqual(r.method, "GET");
			assert.ok(r.time.req_start > 0);
			assert.ok(r.time.res_end >= r.time.req_start);
			assert.strictEqual(r.response, undefined);
			assert.strictEqual(r.time.res_start, undefined);
			assert.strictEqual(r.status, 201);
			assert.strictEqual(r.ip, "192.0.2.10");
			// without req_header only soajsinjectobj, for the tenant and the user
			assert.deepStrictEqual(r.headers, {"soajsinjectobj": inject});
			done();
		});
	});

	it("sends a record without the response when req_response is not set", (done) => {
		run({}, (records) => {
			assert.strictEqual(records.length, 1);
			assert.strictEqual(records[0].response, undefined);
			done();
		});
	});

	it("sends every header with req_header", (done) => {
		run({"req_header": true}, (records) => {
			assert.strictEqual(records.length, 1);
			assert.deepStrictEqual(records[0].headers, {"soajsinjectobj": inject, "accept": "text/plain"});
			assert.strictEqual(records[0].status, 201);
			assert.strictEqual(records[0].ip, "192.0.2.10");
			done();
		});
	});

	it("sends a record with the response when req_response is on", (done) => {
		run({"req_response": true}, (records) => {
			assert.strictEqual(records.length, 1);
			assert.strictEqual(records[0].response, '{"result":true}');
			assert.ok(records[0].time.res_start > 0);
			assert.ok(records[0].time.res_end >= records[0].time.res_start);
			done();
		});
	});

	it("sends nothing for a blacklisted service", (done) => {
		run({"blacklist": ["made"], "req_response": true}, (records) => {
			assert.strictEqual(records.length, 0);
			done();
		});
	});

	it("sends nothing for a service outside the whitelist", (done) => {
		run({"whitelist": ["other"]}, (records) => {
			assert.strictEqual(records.length, 0);
			done();
		});
	});

	it("sends nothing when monitoring is not configured", (done) => {
		run(null, (records) => {
			assert.strictEqual(records.length, 0);
			done();
		});
	});

	it("sends a record when the call to the service fails", (done) => {
		proxyOutcome = "error";
		run({"req_response": false}, (records) => {
			assert.strictEqual(records.length, 1);
			assert.ok(records[0].time.res_end >= records[0].time.req_start);
			assert.strictEqual(records[0].status, 503);
			assert.strictEqual(records[0].ip, "192.0.2.10");
			assert.deepStrictEqual(records[0].headers, {"soajsinjectobj": inject});
			done();
		});
	});

	describe("buffer", () => {

		it("sends a batch at the limit, the items with status, ip and soajsinjectobj", (done) => {
			let monitor = {"buffer": {"limit": 2}};
			serve(monitor);
			later(20, () => {
				assert.strictEqual(sent.length, 0);
				serve(monitor);
				later(20, () => {
					assert.strictEqual(sent.length, 1);
					assert.ok(sent[0].uri.endsWith("/monitor/items"), sent[0].uri);
					assert.strictEqual(sent[0].headers, undefined);
					let items = sent[0].data.items;
					assert.strictEqual(items.length, 2);
					items.forEach((r) => {
						assert.strictEqual(r.status, 201);
						assert.strictEqual(r.ip, "192.0.2.10");
						assert.deepStrictEqual(r.headers, {"soajsinjectobj": inject});
					});
					done();
				});
			});
		});

		it("sends a batch after the time", (done) => {
			serve({"buffer": {"time": 40}});
			later(20, () => {
				assert.strictEqual(sent.length, 0);
				later(60, () => {
					assert.strictEqual(sent.length, 1);
					assert.strictEqual(sent[0].data.items.length, 1);
					done();
				});
			});
		});

		it("keeps the batch, in order, while soamonitor has no host", (done) => {
			let monitor = {"buffer": {"limit": 1}};
			monitorHost = null;
			serve(monitor);
			later(20, () => {
				assert.strictEqual(sent.length, 0);
				monitorHost = "127.0.0.1";
				serve(monitor);
				later(20, () => {
					assert.strictEqual(sent.length, 1);
					let items = sent[0].data.items;
					assert.strictEqual(items.length, 2);
					assert.ok(items[0].time.req_start <= items[1].time.req_start);
					done();
				});
			});
		});

		it("logs at error the items lost when a batch fails", (done) => {
			postOutcome = "error";
			serve({"buffer": {"limit": 1}});
			later(20, () => {
				assert.strictEqual(sent.length, 1);
				assert.deepStrictEqual(errors, ["Monitor buffer flush failed, 1 items lost: made-up post failure"]);
				done();
			});
		});
	});
});
