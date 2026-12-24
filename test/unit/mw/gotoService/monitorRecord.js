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
	let redirect;
	let preRedirectPath;
	let redirectPath;
	let savedPreRedirect;

	before(() => {
		requestLib = require(base + "lib/request.js");
		// the records sent to soamonitor
		lightStub = sinon.stub(requestLib, "httpRequestLight").callsFake((options) => {
			sent.push(options);
			return Promise.resolve({"result": true});
		});
		// the service answers with a JSON body, or the call fails
		proxyStub = sinon.stub(requestLib, "proxyRequestMonitor").callsFake((req, res, requestOptions, extraOptions) => {
			if (proxyOutcome === "error") {
				return Promise.reject(new Error("made-up failure"));
			}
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
		proxyOutcome = "ok";
	});

	function request(monitor) {
		return {
			"method": "GET",
			"headers": {},
			"query": {},
			"on": () => {},
			"soajs": {
				"registry": {"custom": {"gateway": {"value": {"gotoService": {"monitor": monitor}}}}, "services": {}},
				"controller": {"serviceParams": {"name": "made", "version": "1", "parsedUrl": {"pathname": "/item"}, "registry": {"port": 4999}, "url": "/item"}},
				"awareness": {"getHost": (name, version, cb) => cb("127.0.0.1")},
				"log": {"error": () => {}, "debug": () => {}},
				"controllerResponse": () => {}
			}
		};
	}

	// run sends a request through the middleware and gives the records sent once it settles
	function run(monitor, cb) {
		redirect(request(monitor), {});
		setTimeout(() => cb(sent.map((o) => o.data)), 20);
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
			done();
		});
	});
});
