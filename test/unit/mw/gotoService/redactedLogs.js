"use strict";

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

const helper = require("../../../helper.js");
const assert = require('assert');

// The request headers and URLs that preRedirect (info), gotoService (fatal, warn, debug) and url
// (fatal, warn) log carry no credential: each one's value is "***".
const credentials = {
	"authorization": "Bearer made-up-token-1",
	"cookie": "sid=made-up-cookie-2",
	"key": "made-up-ext-key-3",
	"soajsinjectobj": "{\"made-up-inject\":4}",
	"access_token": "made-up-access-5",
	"x-soajs-credential": "made-up-cred-6"
};
const values = Object.keys(credentials).map((n) => credentials[n]);
// a URL with credentials in its query: the values above, as parameters
const query = "?x=8&access_token=" + credentials.access_token + "&key=" + credentials.key +
	"&soajsinjectobj=" + encodeURIComponent(credentials.soajsinjectobj);

function headers() {
	return Object.assign({"host": "gateway.local", "x-request-id": "rid-7"}, credentials);
}

// logger captures every line at every level; level() with no argument says the level is on
function logger() {
	let lines = [];
	let log = {};
	for (let level of ["fatal", "error", "warn", "info", "debug", "trace"]) {
		log[level] = function () {
			if (arguments.length === 0) {
				return true;
			}
			let parts = [];
			for (let a of arguments) {
				parts.push(typeof a === "string" ? a : JSON.stringify(a));
			}
			lines.push({"level": level, "line": parts.join(" ")});
		};
	}
	return {log, lines};
}

function assertRedacted(lines, level) {
	let at = lines.filter((l) => l.level === level);
	assert.ok(at.length > 0, "no " + level + " line");
	let withHeaders = at.filter((l) => l.line.indexOf("gateway.local") !== -1);
	assert.ok(withHeaders.length > 0, "no " + level + " line with the headers: " + JSON.stringify(at));
	for (let l of lines) {
		for (let v of values) {
			assert.strictEqual(l.line.indexOf(v), -1, "a credential reached the log: " + l.line);
		}
	}
	for (let l of lines) {
		assert.strictEqual(l.line.indexOf(encodeURIComponent(credentials.soajsinjectobj)), -1, "a credential reached the log: " + l.line);
		if (l.line.indexOf("?x=8") !== -1) {
			assert.ok(l.line.indexOf("access_token=***") !== -1 && l.line.indexOf("key=***") !== -1, "the URL is masked: " + l.line);
		}
	}
	for (let l of withHeaders) {
		assert.ok(l.line.indexOf("***") !== -1, l.line);
		assert.ok(l.line.indexOf("rid-7") !== -1, "the other headers are kept: " + l.line);
	}
}

describe("Unit test for: logged request headers are redacted", () => {
	const core = {"error": {"getError": (code) => ({"code": code})}};

	it("preRedirect, at info", (done) => {
		let preRedirect = helper.requireModule('./mw/gotoService/lib/preRedirect.js');
		let {log, lines} = logger();
		let req = {
			"headers": headers(),
			"soajs": {
				"log": log,
				"controller": {
					"serviceParams": {
						"name": "urac", "version": "1", "url": "/user" + query,
						"registry": {"port": 4001}
					}
				},
				"registry": {
					"services": {"controller": {"requestTimeout": 30, "requestTimeoutRenewal": 5}},
					"serviceConfig": {"ports": {"maintenanceInc": 1000}}
				},
				"awareness": {"getHost": (name, version, cb) => cb("127.0.0.1")},
				"controllerResponse": () => done(new Error("refused"))
			}
		};
		preRedirect(req, {"setTimeout": () => {}}, core, (info) => {
			assert.strictEqual(info.host, "127.0.0.1");
			assertRedacted(lines, "info");
			assert.strictEqual(req.headers.key, credentials.key, "the request's headers are not changed");
			done();
		});
	});

	describe("gotoService", () => {
		let extract;
		let cached;
		let original;

		before(() => {
			// gotoService requires extractBuildParameters when it is built: swap the cached module
			let fn = helper.requireModule('./mw/gotoService/lib/extractBuildParameters.js');
			cached = Object.keys(require.cache).map((k) => require.cache[k]).find((m) => m.exports === fn);
			original = cached.exports;
			cached.exports = function () {
				return extract.apply(null, arguments);
			};
		});

		after(() => {
			cached.exports = original;
		});

		function run(cb) {
			let {log, lines} = logger();
			let mw = helper.requireModule('./mw/gotoService/index.js')({"core": core, "provision": {}});
			let req = {
				"url": "/urac/user" + query,
				"headers": headers(),
				"soajs": {
					"log": log,
					"controller": {
						"serviceParams": {
							"serviceInfo": ["", "urac", "user"], "parsedUrl": {"path": "/urac/user", "query": {}},
							"service_n": "urac", "service_nv": "urac", "service_v": null
						}
					},
					"registry": {"services": {}},
					"controllerResponse": (obj) => cb(obj, lines)
				}
			};
			mw(req, {}, () => cb(null, lines));
		}

		it("a request with no service, at warn", (done) => {
			extract = (req, s, snv, v, proxy, url, c, callback) => callback(null, null);
			run((answer, lines) => {
				assert.strictEqual(answer.code, 130);
				assertRedacted(lines, "warn");
				done();
			});
		});

		it("an error building the parameters, at debug", (done) => {
			extract = (req, s, snv, v, proxy, url, c, callback) => callback(new Error("made up"));
			run((answer, lines) => {
				assert.strictEqual(answer.code, 130);
				assertRedacted(lines, "debug");
				done();
			});
		});
	});

	it("url, a service not in the registry, at warn", (done) => {
		let mw = helper.requireModule('./mw/url/index')({"core": core});
		let {log, lines} = logger();
		let req = {
			"url": "/nosuch/user" + query,
			"headers": headers(),
			"soajs": {
				"controller": {},
				"registry": {"services": {"urac": {"port": 4001}}},
				"log": log,
				"controllerResponse": (obj) => {
					assert.strictEqual(obj.code, 130);
					assertRedacted(lines, "warn");
					done();
				}
			}
		};
		mw(req, {}, () => done(new Error("the request went on")));
	});
});
