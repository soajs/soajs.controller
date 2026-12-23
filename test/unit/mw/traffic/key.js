"use strict";

const helper = require("../../../helper.js");
const mw = helper.requireModule('./mw/traffic/index');
const {clientKey} = helper.requireModule('./mw/traffic/key');
const logOnceLib = helper.requireModule('./lib/logOnce.js');
const assert = require('assert');

// the same vectors are in soajs.controller.go internal/middleware/testdata/throttle_key_vectors.json
const vectors = require("./key_vectors.json");

describe("Unit test for: mw - traffic, client key", () => {

	it("the key of each vector, as the Go gateway writes it", () => {
		assert.ok(vectors.length > 0);
		for (let v of vectors) {
			assert.strictEqual(clientKey(v.in), v.key, v.in);
		}
	});

	it("a value that is not a string is the key as it is", () => {
		assert.strictEqual(clientKey(null), null);
		assert.strictEqual(clientKey(undefined), undefined);
	});

	describe("throttling by ip", () => {
		let errors = [];
		let log = {
			"error": (m) => errors.push(m),
			"debug": () => {},
			"info": () => {}
		};
		let functionMw = null;

		// public strategy by ip, 2 calls a minute
		let call = (tenant, ip) => new Promise((resolve) => {
			let req = {
				"getClientIP": () => ip,
				"soajs": {
					"log": log,
					"registry": {
						"serviceConfig": {
							"throttling": {
								"publicAPIStrategy": "byIP",
								"byIP": {"status": 1, "type": 1, "window": 60000, "limit": 2, "retries": 0, "delay": 10}
							}
						}
					},
					"controller": {"serviceParams": {"name": "svc", "path": "/a", "isAPIPublic": true}},
					"tenant": {"id": tenant},
					"controllerResponse": (r) => resolve(r.status)
				}
			};
			functionMw(req, {}, () => resolve("next"));
		});

		beforeEach(() => {
			errors = [];
			logOnceLib.resetLogOnce();
			functionMw = mw({"log": log, "gatewayDB": {}});
		});

		it("two addresses of one /64 share a counter, another /64 has its own", async () => {
			let tenant = "tenant-key-64-" + Date.now();
			assert.strictEqual(await call(tenant, "2a02:1:2:3::1"), "next");
			assert.strictEqual(await call(tenant, "2A02:0001:0002:0003:ffff:0:0:2"), "next");
			assert.strictEqual(await call(tenant, "2a02:1:2:3:4:5:6:7"), 429);
			assert.strictEqual(await call(tenant, "2a02:1:2:4::1"), "next");
		});

		it("IPv4 addresses still count one by one", async () => {
			let tenant = "tenant-key-v4-" + Date.now();
			assert.strictEqual(await call(tenant, "10.0.0.1"), "next");
			assert.strictEqual(await call(tenant, "10.0.0.1"), "next");
			assert.strictEqual(await call(tenant, "10.0.0.2"), "next");
			assert.strictEqual(await call(tenant, "10.0.0.1"), 429);
		});

		it("a value that is not an IP address counts as it is", async () => {
			let tenant = "tenant-key-bad-" + Date.now();
			assert.strictEqual(await call(tenant, "garbage"), "next");
			assert.strictEqual(await call(tenant, "garbage"), "next");
			assert.strictEqual(await call(tenant, "garbage"), 429);
			assert.strictEqual(await call(tenant, "garbage2"), "next");
		});
	});
});
