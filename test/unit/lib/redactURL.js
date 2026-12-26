"use strict";

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

const assert = require('assert');
const helper = require("../../helper.js");

const redactURL = helper.requireModule('./lib/redactURL.js');

describe("Unit test for: lib - redactURL", () => {

	it("masks credential parameters and keeps the path and the others, in order", () => {
		assert.strictEqual(redactURL("/urac/user?a=1&access_token=made-up&b=2&key=made-up-key"), "/urac/user?a=1&access_token=***&b=2&key=***");
		assert.strictEqual(redactURL("/p?soajsinjectobj=x&Authorization=y&cookie=z&x-soajs-credential=w&KEY=v"),
			"/p?soajsinjectobj=***&Authorization=***&cookie=***&x-soajs-credential=***&KEY=***");
		assert.strictEqual(redactURL("http://127.0.0.1:4001/user?access_token=t#part"), "http://127.0.0.1:4001/user?access_token=***#part");
	});

	it("leaves a URL without credentials as it is", () => {
		for (let u of ["/urac/user", "/urac/user?", "/urac/user?a=1&flag&b=%20x", "/a?keys=1&tokens=2&credential=3&sort_key=4&x-key-id=5"]) {
			assert.strictEqual(redactURL(u), u);
		}
	});

	it("masks the other credential names and names ending in -token, -secret, -key, -password, -credential or -signature", () => {
		assert.strictEqual(redactURL("/a?proxy-authorization=1&refresh_token=2&token=3&password=4&secret=5&soajsauth=6&x-api-key=7&x-network-secret=8&a=9"),
			"/a?proxy-authorization=***&refresh_token=***&token=***&password=***&secret=***&soajsauth=***&x-api-key=***&x-network-secret=***&a=9");
		assert.strictEqual(redactURL("/a?client-secret=1&X-Hub-Signature=2&upload-token=3&db-password=4&x-credential=5&idempotency-key=6&b=7"),
			"/a?client-secret=***&X-Hub-Signature=***&upload-token=***&db-password=***&x-credential=***&idempotency-key=***&b=7");
	});

	it("masks names ending in _token, _secret, _password, _credential or _signature, and api_key and apikey", () => {
		assert.strictEqual(redactURL("/a?client_secret=1&id_token=2&x_api_secret=3&db_password=4&x_key=5&sort_key=6"),
			"/a?client_secret=***&id_token=***&x_api_secret=***&db_password=***&x_key=5&sort_key=6");
		assert.strictEqual(redactURL("/a?api_key=1&apikey=2&API_KEY=3&keys=4&x-key-id=5"),
			"/a?api_key=***&apikey=***&API_KEY=***&keys=4&x-key-id=5");
	});

	it("masks the query of a doubly-encoded URL inside a parameter", () => {
		let inner = "/urac/user?access_token=made-up&secret=made-up-2&z=2";
		let u = "/soajs/proxy?proxyRoute=" + encodeURIComponent(encodeURIComponent(inner)) + "&__env=dev";
		let out = redactURL(u);
		assert.strictEqual(out.indexOf("made-up"), -1, out);
		let value = out.split("proxyRoute=")[1].split("&")[0];
		let decoded = decodeURIComponent(value);
		while (decoded.indexOf("?") === -1 && decodeURIComponent(decoded) !== decoded) {
			decoded = decodeURIComponent(decoded);
		}
		assert.strictEqual(decoded, "/urac/user?access_token=***&secret=***&z=2");
		assert.ok(out.endsWith("&__env=dev"));
		// a value without a URL in it, at any depth, is kept as it is
		let plain = "/soajs/proxy?proxyRoute=" + encodeURIComponent(encodeURIComponent("/urac/user")) + "&__env=dev";
		assert.strictEqual(redactURL(plain), plain);
	});

	it("matches an encoded name, and masks a valueless one only by its value", () => {
		assert.strictEqual(redactURL("/a?access%5Ftoken=t"), "/a?access%5Ftoken=***");
		assert.strictEqual(redactURL("/a?key"), "/a?key");
	});

	it("masks the query of a URL inside a parameter, as /soajs/proxy's proxyRoute", () => {
		let u = "/soajs/proxy?proxyRoute=" + encodeURIComponent("/urac/user?access_token=made-up&z=2") + "&__env=dev";
		let out = redactURL(u);
		assert.strictEqual(out.indexOf("made-up"), -1, out);
		assert.strictEqual(decodeURIComponent(out.split("proxyRoute=")[1].split("&")[0]), "/urac/user?access_token=***&z=2");
		assert.ok(out.endsWith("&__env=dev"));
	});

	it("answers anything that is not a string as it is", () => {
		assert.strictEqual(redactURL(undefined), undefined);
		assert.strictEqual(redactURL(null), null);
	});
});
