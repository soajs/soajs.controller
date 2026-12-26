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

const redactHeaders = helper.requireModule('./lib/redactHeaders.js');

describe("Unit test for: lib - redactHeaders", () => {

	it("replaces each credential's value and keeps the rest", () => {
		let headers = {
			"authorization": "Bearer made-up-token",
			"cookie": "sid=made-up",
			"key": "made-up-ext-key",
			"soajsinjectobj": "{\"tenant\":{}}",
			"access_token": "made-up-access",
			"x-soajs-credential": "made-up-cred",
			"x-a-b-credential": "made-up-cred-2",
			"host": "gateway.local",
			"content-type": "application/json",
			"x-request-id": "rid-1",
			"x-credential": "not of the x-*-credential form"
		};
		let out = redactHeaders(headers);
		for (let n of ["authorization", "cookie", "key", "soajsinjectobj", "access_token", "x-soajs-credential", "x-a-b-credential"]) {
			assert.strictEqual(out[n], "***", n);
		}
		assert.strictEqual(out.host, "gateway.local");
		assert.strictEqual(out["content-type"], "application/json");
		assert.strictEqual(out["x-request-id"], "rid-1");
		assert.strictEqual(out["x-credential"], "not of the x-*-credential form");
		assert.strictEqual(headers.key, "made-up-ext-key", "the request's headers are not changed");
	});

	it("matches names in any case, and arrays of values", () => {
		let out = redactHeaders({"Authorization": ["a", "b"], "X-Soajs-Credential": "c", "Accept": ["x"]});
		assert.strictEqual(out.Authorization, "***");
		assert.strictEqual(out["X-Soajs-Credential"], "***");
		assert.deepStrictEqual(out.Accept, ["x"]);
	});

	it("answers an empty object for no headers", () => {
		assert.deepStrictEqual(redactHeaders(undefined), {});
		assert.deepStrictEqual(redactHeaders(null), {});
		assert.deepStrictEqual(redactHeaders("x"), {});
	});
});
