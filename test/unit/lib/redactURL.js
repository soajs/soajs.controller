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
		for (let u of ["/urac/user", "/urac/user?", "/urac/user?a=1&flag&b=%20x", "/a?keys=1&token=2&x-credential=3"]) {
			assert.strictEqual(redactURL(u), u);
		}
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
