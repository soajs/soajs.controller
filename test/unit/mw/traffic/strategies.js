"use strict";

const helper = require("../../../helper.js");
const mw = helper.requireModule('./mw/traffic/index');
const mongoModel = helper.requireModule('./mw/traffic/model/mongo');
const logOnceLib = helper.requireModule('./lib/logOnce.js');
const assert = require('assert');

describe("Unit test for: mw - traffic, several strategies per service", () => {

	let errors = [];
	let log = {
		"error": (m) => errors.push(m),
		"debug": () => {},
		"info": () => {}
	};
	// made again before each test: the models are shared, another test may have set them up without a log
	let functionMw = null;
	let tenantN = 0;

	// the environment's strategies; retries 0 so a refusal is immediate
	let strategies = () => ({
		"publicAPIStrategy": "default",
		"privateAPIStrategy": "heavy",
		"default": {"status": 1, "type": 1, "window": 60000, "limit": 1, "retries": 0, "delay": 10},
		"heavy": {"status": 1, "type": 1, "window": 60000, "limit": 1, "retries": 0, "delay": 10},
		"loginNjoin": {"status": 1, "type": 1, "window": 60000, "limit": 3, "retries": 0, "delay": 10},
		"registerCap": {"status": 1, "type": 0, "window": 60000, "limit": 2, "retries": 0, "delay": 10}
	});

	/**
	 * One call: resolves with "next" or the refusal status.
	 */
	let call = (throttling, opts) => new Promise((resolve) => {
		let req = {
			"getClientIP": () => opts.ip || "10.0.0.1",
			"soajs": {
				"log": log,
				"registry": {
					"serviceConfig": {"throttling": strategies()},
					"custom": {"gateway": {"value": {"traffic": {"throttling": throttling}}}}
				},
				"controller": {"serviceParams": {"name": opts.service || "authenticator", "path": opts.api, "isAPIPublic": opts.private !== true}},
				"tenant": {"id": opts.tenant},
				"controllerResponse": (r) => resolve(r.status)
			}
		};
		functionMw(req, {}, () => resolve("next"));
	});

	let calls = async (throttling, opts, n) => {
		let out = [];
		for (let i = 0; i < n; i++) {
			out.push(await call(throttling, opts));
		}
		return out;
	};

	let newTenant = () => "tenant-" + (++tenantN) + "-" + Date.now();

	beforeEach(() => {
		errors = [];
		logOnceLib.resetLogOnce();
		functionMw = mw({"log": log, "gatewayDB": {}});
	});

	const ONE = {"authenticator": [{"publicAPIStrategy": "loginNjoin", "apis": ["/login", "/login/register"]}]};
	const TWO = {"authenticator": [
		{"publicAPIStrategy": "registerCap", "apis": ["/login/register"]},
		{"publicAPIStrategy": "loginNjoin", "apis": ["/login"]}
	]};

	it("one entry for both apis: they share loginNjoin, per ip", async () => {
		let tenant = newTenant();
		assert.deepStrictEqual(await calls(ONE, {"tenant": tenant, "api": "/login/register"}, 2), ["next", "next"]);
		assert.deepStrictEqual(await calls(ONE, {"tenant": tenant, "api": "/login"}, 2), ["next", 429]);
		// another ip has its own count
		assert.deepStrictEqual(await calls(ONE, {"tenant": tenant, "api": "/login/register", "ip": "10.0.0.2"}, 1), ["next"]);
	});

	it("two entries: registerCap per tenant for /login/register, loginNjoin per ip for /login, counted separately", async () => {
		let tenant = newTenant();
		// registerCap: 2 for the tenant, whatever the ip
		assert.deepStrictEqual(await calls(TWO, {"tenant": tenant, "api": "/login/register", "ip": "10.0.0.1"}, 1), ["next"]);
		assert.deepStrictEqual(await calls(TWO, {"tenant": tenant, "api": "/login/register", "ip": "10.0.0.2"}, 1), ["next"]);
		assert.deepStrictEqual(await calls(TWO, {"tenant": tenant, "api": "/login/register", "ip": "10.0.0.3"}, 1), [429]);
		// loginNjoin from the same ip still has its 3: the registerCap calls did not count on it
		assert.deepStrictEqual(await calls(TWO, {"tenant": tenant, "api": "/login", "ip": "10.0.0.1"}, 4), ["next", "next", "next", 429]);
		// another tenant has its own registerCap
		assert.deepStrictEqual(await calls(TWO, {"tenant": newTenant(), "api": "/login/register"}, 1), ["next"]);
	});

	it("two strategies of the same type on one service do not share a count", async () => {
		let tenant = newTenant();
		let both = {"authenticator": [
			{"publicAPIStrategy": "loginNjoin", "apis": ["/login"]},
			{"publicAPIStrategy": "default", "apis": ["/logout"]}
		]};
		assert.deepStrictEqual(await calls(both, {"tenant": tenant, "api": "/login"}, 3), ["next", "next", "next"]);
		assert.deepStrictEqual(await calls(both, {"tenant": tenant, "api": "/logout"}, 2), ["next", 429]);
	});

	it("the first entry that matches wins, in order", async () => {
		let tenant = newTenant();
		let ordered = {"authenticator": [
			{"publicAPIStrategy": "loginNjoin", "apis": ["/login"]},
			{"publicAPIStrategy": "registerCap", "apis": ["/login"]}
		]};
		assert.deepStrictEqual(await calls(ordered, {"tenant": tenant, "api": "/login"}, 4), ["next", "next", "next", 429]);
	});

	it("an entry with no apis matches every api; entries before it are tried first", async () => {
		let tenant = newTenant();
		let catchAll = {"authenticator": [
			{"publicAPIStrategy": "registerCap", "apis": ["/login/register"]},
			{"publicAPIStrategy": "loginNjoin"}
		]};
		assert.deepStrictEqual(await calls(catchAll, {"tenant": tenant, "api": "/anything"}, 4), ["next", "next", "next", 429]);
		assert.deepStrictEqual(await calls(catchAll, {"tenant": tenant, "api": "/login/register"}, 3), ["next", "next", 429]);
	});

	it("no entry matches: the environment default", async () => {
		let tenant = newTenant();
		// default has a limit of 1
		assert.deepStrictEqual(await calls(TWO, {"tenant": tenant, "api": "/other"}, 2), ["next", 429]);
		// a service with an empty list
		assert.deepStrictEqual(await calls({"authenticator": []}, {"tenant": newTenant(), "api": "/login"}, 2), ["next", 429]);
	});

	it("public and private: an entry counts only for the key of the call", async () => {
		let tenant = newTenant();
		let split = {"authenticator": [
			{"privateAPIStrategy": "registerCap", "apis": ["/login"]},
			{"publicAPIStrategy": "loginNjoin", "apis": ["/login"]}
		]};
		// public: the private entry is skipped
		assert.deepStrictEqual(await calls(split, {"tenant": tenant, "api": "/login"}, 4), ["next", "next", "next", 429]);
		// private: the first entry
		assert.deepStrictEqual(await calls(split, {"tenant": tenant, "api": "/login", "private": true}, 3), ["next", "next", 429]);
		// private with no private entry for the api: heavy, the environment's private default (limit 1)
		assert.deepStrictEqual(await calls(split, {"tenant": newTenant(), "api": "/other", "private": true}, 2), ["next", 429]);
	});

	it("a null strategy in an entry turns throttling off for its apis", async () => {
		let off = {"authenticator": [{"publicAPIStrategy": null, "apis": ["/login"]}]};
		assert.deepStrictEqual(await calls(off, {"tenant": newTenant(), "api": "/login"}, 3), ["next", "next", "next"]);
		assert.deepStrictEqual(errors, []);
	});

	it("an unknown strategy: no throttling for the call, said once at error", async () => {
		let unknown = {"authenticator": [{"publicAPIStrategy": "nope", "apis": ["/login"]}]};
		assert.deepStrictEqual(await calls(unknown, {"tenant": newTenant(), "api": "/login"}, 3), ["next", "next", "next"]);
		assert.strictEqual(errors.length, 1);
		assert.ok(errors[0].indexOf("[nope]") !== -1);
	});

	it("the object form is unchanged: its apis, else the default", async () => {
		let tenant = newTenant();
		let object = {"authenticator": {"publicAPIStrategy": "loginNjoin", "apis": ["/login"]}};
		assert.deepStrictEqual(await calls(object, {"tenant": tenant, "api": "/login"}, 4), ["next", "next", "next", 429]);
		assert.deepStrictEqual(await calls(object, {"tenant": tenant, "api": "/other"}, 2), ["next", 429]);
		let noApis = {"authenticator": {"publicAPIStrategy": "loginNjoin"}};
		assert.deepStrictEqual(await calls(noApis, {"tenant": newTenant(), "api": "/x"}, 4), ["next", "next", "next", 429]);
	});

	it("matchEntry", () => {
		let entries = [null, "x", {"privateAPIStrategy": "a"}, {"publicAPIStrategy": "b", "apis": ["/b"]}, {"publicAPIStrategy": "c"}];
		assert.strictEqual(mw.matchEntry(entries, "publicAPIStrategy", "/b"), entries[3]);
		assert.strictEqual(mw.matchEntry(entries, "publicAPIStrategy", "/z"), entries[4]);
		assert.strictEqual(mw.matchEntry(entries, "privateAPIStrategy", "/z"), entries[2]);
		assert.strictEqual(mw.matchEntry([], "publicAPIStrategy", "/z"), null);
	});

	describe("the mongo model counts per strategy, the strategy in l1", () => {
		let saved = null;
		let seen = [];

		before(() => {
			saved = mongoModel.mongo;
			mongoModel.log = log;
			mongoModel.mongo = {
				"findOne": (col, condition) => {
					seen.push({"op": "findOne", col, condition});
					return Promise.resolve(null);
				},
				"updateOne": (col, condition, s, options) => {
					seen.push({"op": "updateOne", col, condition, s, options});
					return Promise.resolve();
				}
			};
		});
		after(() => {
			mongoModel.mongo = saved;
		});

		it("l1 is the strategy and the tenant in every read, reset and increment; no other field", async () => {
			seen = [];
			let key = {"l1": "t1", "l2": "10.0.0.1", "s": "registerCap"};
			await mongoModel.getThrottling({"type": 0}, key);
			await mongoModel.incrementThrottling({"type": 0}, key);
			await mongoModel.getThrottling({"type": 1}, key);
			assert.deepStrictEqual(seen.map((x) => x.condition), [
				{"l1": "registerCap\u0000t1", "l2": "_ALL_"},
				{"l1": "registerCap\u0000t1", "l2": "_ALL_"},
				{"l1": "registerCap\u0000t1", "l2": "_ALL_"},
				{"l1": "registerCap\u0000t1", "l2": "10.0.0.1"},
				{"l1": "registerCap\u0000t1", "l2": "10.0.0.1"}
			]);
			assert.deepStrictEqual(seen[1].options, {"upsert": true});
			assert.deepStrictEqual(key, {"l1": "t1", "l2": "10.0.0.1", "s": "registerCap"});
		});

		it("a key without s keeps the condition as before", async () => {
			seen = [];
			await mongoModel.getThrottling({"type": 1}, {"l1": "t1", "l2": "ip"});
			assert.deepStrictEqual(seen[0].condition, {"l1": "t1", "l2": "ip"});
		});
	});

	describe("the mongo model on a real mongo, with the unique {l1, l2} index of older versions", function () {
		this.timeout(15000);
		const port = parseInt(process.env.SOAJS_TEST_MONGO_PORT || "27017", 10);
		let saved = null;
		let client = null;
		let db = null;

		let native = null;

		before(function () {
			saved = mongoModel.mongo;
			//NOTE: the model's calls (findOne, updateOne, insertOne) on a real collection, through the
			//		native client: the queries meet the unique index as they would in a deployment
			const {MongoClient} = require('mongodb');
			native = new MongoClient("mongodb://127.0.0.1:" + port, {"serverSelectionTimeoutMS": 3000});
			return native.connect().then(() => true, () => false).then((connected) => {
				if (!connected) {
					// no mongo here: skipped, as the other mongo tests need one
					this.skip();
				}
				db = native.db("test_throttling_strategies");
				client = {
					"findOne": (col, condition) => db.collection(col).findOne(condition),
					"updateOne": (col, condition, update, options) => db.collection(col).updateOne(condition, update, options),
					"insertOne": (col, doc, options, cb) => db.collection(col).insertOne(doc, options).then((r) => cb(null, r), (e) => cb(e))
				};
				return db.dropDatabase();
			}).then(() => db.collection("throttling_monitor").createIndex({"l1": 1, "l2": 1}, {"unique": true}));
		});
		after(() => {
			mongoModel.mongo = saved;
			if (db) {
				return db.dropDatabase().then(() => native.close());
			}
			return native ? native.close() : null;
		});
		beforeEach(() => {
			mongoModel.log = log;
			mongoModel.mongo = client;
			errors = [];
		});

		let count = (l1, l2) => db.collection("throttling_monitor").findOne({"l1": l1, "l2": l2}).then((doc) => doc ? doc.count : null);

		it("an old document without a strategy: the new key gets its own count and increments", async () => {
			await db.collection("throttling_monitor").insertOne({"l1": "t1", "l2": "10.0.0.1", "firstReqTime": new Date(), "count": 7});
			let key = {"l1": "t1", "l2": "10.0.0.1", "s": "loginNjoin"};
			let obj = await mongoModel.getThrottling({"type": 1}, key);
			assert.strictEqual(obj.count, 0);
			await mongoModel.incrementThrottling({"type": 1}, key);
			await mongoModel.incrementThrottling({"type": 1}, key);
			assert.strictEqual(await count("loginNjoin\u0000t1", "10.0.0.1"), 2);
			assert.strictEqual(await count("t1", "10.0.0.1"), 7);
			assert.deepStrictEqual(errors, []);
		});

		it("two per-ip strategies for the same tenant and ip count separately", async () => {
			let a = {"l1": "t2", "l2": "10.0.0.9", "s": "loginNjoin"};
			let b = {"l1": "t2", "l2": "10.0.0.9", "s": "integrationIngest"};
			await mongoModel.getThrottling({"type": 1}, a);
			await mongoModel.getThrottling({"type": 1}, b);
			await mongoModel.incrementThrottling({"type": 1}, a);
			await mongoModel.incrementThrottling({"type": 1}, b);
			await mongoModel.incrementThrottling({"type": 1}, b);
			assert.strictEqual(await count("loginNjoin\u0000t2", "10.0.0.9"), 1);
			assert.strictEqual(await count("integrationIngest\u0000t2", "10.0.0.9"), 2);
			// a per-tenant strategy of the same tenant
			let c = {"l1": "t2", "l2": "10.0.0.9", "s": "registerCap"};
			await mongoModel.getThrottling({"type": 0}, c);
			await mongoModel.incrementThrottling({"type": 0}, c);
			assert.strictEqual(await count("registerCap\u0000t2", "_ALL_"), 1);
			assert.deepStrictEqual(errors, []);
		});

		it("throttling_error keeps the tenant id in l1 and the strategy in its own field", async () => {
			mongoModel.logTooManyRequests({"l1": "t3", "l2": "10.0.0.1", "s": "loginNjoin"}, "loginNjoin");
			let doc = null;
			for (let i = 0; i < 20 && !doc; i++) {
				await new Promise((r) => setTimeout(r, 50));
				doc = await db.collection("throttling_error").findOne({"l1": "t3"});
			}
			assert.ok(doc);
			assert.strictEqual(doc.staregy, "loginNjoin");
			assert.strictEqual(doc.l2, "10.0.0.1");
		});
	});
});
