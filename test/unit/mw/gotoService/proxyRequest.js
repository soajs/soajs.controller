"use strict";

const helper = require("../../../helper.js");
const assert = require('assert');
const sinon = require('sinon');
const http = require('http');
const stream = require('stream');

describe("Unit test for: mw - gotoService proxyRequest", function () {
	let registryModule;
	let loadStub;
	let silent;
	let silentPort;
	let echo;
	let echoPort;
	let target;
	let loaded;
	let proxyRequest;
	let mw;

	before((done) => {
		registryModule = helper.requireModule('./modules/registry/index.js');
		mw = helper.requireModule('./mw/gotoService/proxyRequest.js');
		proxyRequest = mw({
			"core": {"error": {"getError": (code) => ({"code": code})}}
		});
		// a gateway of the requested environment that takes the request and never answers
		silent = http.createServer(() => {});
		// a gateway of the requested environment that answers with what it received
		echo = http.createServer((req, res) => {
			let chunks = [];
			req.on("data", (c) => chunks.push(c));
			req.on("end", () => {
				res.writeHead(200, {"Content-Type": "application/json"});
				res.end(JSON.stringify({"method": req.method, "url": req.url, "headers": req.headers, "body": Buffer.concat(chunks).toString()}));
			});
		});
		silent.listen(0, "127.0.0.1", () => {
			silentPort = silent.address().port;
			echo.listen(0, "127.0.0.1", () => {
				echoPort = echo.address().port;
				loadStub = sinon.stub(registryModule, 'loadByEnv').callsFake((input, cb) => {
					loaded.push(input.envCode);
					return cb(null, {"protocol": "http", "domain": "127.0.0.1", "port": target});
				});
				done();
			});
		});
	});

	after((done) => {
		loadStub.restore();
		silent.closeAllConnections();
		silent.close(() => echo.close(() => done()));
	});

	beforeEach(() => {
		loaded = [];
		target = echoPort;
	});

	/**
	 * A /soajs/proxy request: query as the url mw parsed it, headers. cb(answer) with either
	 * {"refused": {code}} or {"status", "body"} of what the environment's gateway received.
	 */
	let run = (query, headers, cb, timeout) => {
		let req = new stream.PassThrough();
		req.method = "GET";
		req.headers = Object.assign({"key": "local-key", "host": "gateway.local"}, headers || {});
		req.query = Object.assign({}, query);
		let res = new stream.PassThrough();
		let status = null;
		res.writeHead = (code) => {
			status = code;
		};
		let chunks = [];
		res.on("data", (c) => chunks.push(c));
		res.on("end", () => cb({"status": status, "body": JSON.parse(Buffer.concat(chunks).toString())}));
		req.soajs = {
			"tenant": {"code": "T"},
			"controller": {"serviceParams": {"parsedUrl": {"query": Object.assign({}, query)}}},
			"registry": {"services": {"controller": {"requestTimeout": timeout || 5}}},
			"log": {"error": () => {}, "debug": () => {}, "fatal": () => {}},
			"controllerResponse": (obj) => cb({"refused": obj})
		};
		proxyRequest(req, res, () => {});
		req.end();
	};

	it("the console's call: a path, extKey in the query, __env in a header, forwarded to the environment's gateway", function (done) {
		run({"proxyRoute": "/dashboard/environment/list", "extKey": "remote-key", "access_token": "tok", "limit": "5"}, {"__env": "stg"}, (answer) => {
			assert.ok(!answer.refused, JSON.stringify(answer.refused));
			assert.strictEqual(answer.status, 200);
			assert.deepStrictEqual(loaded, ["STG"]);
			let got = answer.body;
			assert.strictEqual(got.method, "GET");
			assert.strictEqual(got.url, "/dashboard/environment/list?access_token=tok&limit=5");
			assert.strictEqual(got.headers.key, "remote-key");
			assert.strictEqual(got.headers.soajs_roaming, "dev");
			assert.strictEqual(got.headers.__env, "stg");
			done();
		});
	});

	it("__env in the query; an encoded path is decoded", function (done) {
		run({"proxyRoute": encodeURIComponent("/urac/user?x=1").replace("%3F", "%253F"), "__env": "dev", "extKey": "remote-key"}, {}, (answer) => {
			assert.ok(!answer.refused, JSON.stringify(answer.refused));
			assert.deepStrictEqual(loaded, ["DEV"]);
			assert.ok(answer.body.url.startsWith("/urac/user"));
			done();
		});
	});

	it("tCode is not read: with no extKey the call is refused, 137, and no tenant is looked up", function (done) {
		run({"proxyRoute": "/urac/user", "tCode": "T", "__env": "dev"}, {}, (answer) => {
			assert.deepStrictEqual(answer.refused, {"code": 137});
			assert.deepStrictEqual(loaded, []);
			done();
		});
	});

	describe("refused before any registry is loaded: 139, or 137 without extKey", () => {
		let refused = (query, headers, code) => (done) => {
			run(query, headers, (answer) => {
				assert.deepStrictEqual(answer.refused, {"code": code});
				assert.deepStrictEqual(loaded, []);
				done();
			});
		};
		it("no __env", refused({"proxyRoute": "/urac/user", "extKey": "k"}, {}, 139));
		it("an empty __env", refused({"proxyRoute": "/urac/user", "extKey": "k", "__env": ""}, {}, 139));
		it("no proxyRoute", refused({"__env": "dev", "extKey": "k"}, {}, 139));
		it("a full URL, http", refused({"proxyRoute": "http://127.0.0.1:4002/x", "__env": "dev", "extKey": "k"}, {}, 139));
		it("a full URL, https", refused({"proxyRoute": "https://example.org/x", "__env": "dev", "extKey": "k"}, {}, 139));
		it("a scheme-relative //host", refused({"proxyRoute": "//example.org/x", "__env": "dev", "extKey": "k"}, {}, 139));
		it("a backslash", refused({"proxyRoute": "/\\example.org/x", "__env": "dev", "extKey": "k"}, {}, 139));
		it("an encoded full URL", refused({"proxyRoute": encodeURIComponent("http://127.0.0.1:4002/x"), "__env": "dev", "extKey": "k"}, {}, 139));
		it("an encoded scheme-relative route", refused({"proxyRoute": "%2F%2Fexample.org%2Fx", "__env": "dev", "extKey": "k"}, {}, 139));
		it("CRLF", refused({"proxyRoute": "/urac/user\r\nx-injected: 1", "__env": "dev", "extKey": "k"}, {}, 139));
		it("an encoded CRLF", refused({"proxyRoute": "/urac/user%0D%0Ax-injected: 1", "__env": "dev", "extKey": "k"}, {}, 139));
		it("a route that does not decode", refused({"proxyRoute": "/urac/%E0%A4%A", "__env": "dev", "extKey": "k"}, {}, 139));
		it("no extKey: 137", refused({"proxyRoute": "/urac/user", "__env": "dev"}, {}, 137));
		it("no extKey, a key header only: 137", refused({"proxyRoute": "/urac/user"}, {"__env": "dev"}, 137));
	});

	it("routeOf", () => {
		assert.strictEqual(mw.routeOf("/a/b"), "/a/b");
		assert.strictEqual(mw.routeOf("%2Fa%2Fb"), "/a/b");
		assert.strictEqual(mw.routeOf("a/b"), null);
		assert.strictEqual(mw.routeOf("//a"), null);
		assert.strictEqual(mw.routeOf("/a\tb"), null);
		assert.strictEqual(mw.routeOf(undefined), null);
		assert.strictEqual(mw.routeOf(["/a"]), null);
	});

	it("a remote gateway that does not answer within requestTimeout: 135", function (done) {
		this.timeout(5000);
		target = silentPort;
		run({"proxyRoute": "/svc/x", "__env": "remote", "extKey": "remote-key"}, {}, (answer) => {
			assert.deepStrictEqual(answer.refused, {"code": 135});
			done();
		}, 1);
	});
});
