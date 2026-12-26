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
			"x-request-id": "rid-1"
		};
		let out = redactHeaders(headers);
		for (let n of ["authorization", "cookie", "key", "soajsinjectobj", "access_token", "x-soajs-credential", "x-a-b-credential"]) {
			assert.strictEqual(out[n], "***", n);
		}
		assert.strictEqual(out.host, "gateway.local");
		assert.strictEqual(out["content-type"], "application/json");
		assert.strictEqual(out["x-request-id"], "rid-1");
		assert.strictEqual(headers.key, "made-up-ext-key", "the request's headers are not changed");
	});

	it("replaces the values of the other credential names", () => {
		let names = ["proxy-authorization", "refresh_token", "token", "password", "secret", "soajsauth", "x-api-key", "x-network-secret"];
		let headers = {};
		names.forEach((n) => {
			headers[n] = "made-up-" + n;
		});
		let out = redactHeaders(headers);
		names.forEach((n) => {
			assert.strictEqual(out[n], "***", n);
		});
	});

	it("replaces the values of names ending in -token, -secret, -key, -password, -credential or -signature", () => {
		let masked = ["x-custom-token", "X-App-Secret", "idempotency-key", "x-db-password", "x-credential", "x-a-b-credential", "X-Hub-Signature"];
		let kept = ["host", "x-request-id", "x-tokens", "x-token-type", "keys", "credential", "x-signature-version", "sort_key", "x-key-id"];
		let headers = {};
		masked.concat(kept).forEach((n) => {
			headers[n] = "made-up-" + n;
		});
		let out = redactHeaders(headers);
		masked.forEach((n) => {
			assert.strictEqual(out[n], "***", n);
		});
		kept.forEach((n) => {
			assert.strictEqual(out[n], "made-up-" + n, n);
		});
	});

	it("replaces the values of names ending in _token, _secret, _password, _credential or _signature", () => {
		let masked = ["client_secret", "id_token", "x_api_secret", "db_password", "X_Service_Credential", "hub_signature"];
		let kept = ["sort_key", "x_key", "keys", "x-key-id", "_token", "token_type"];
		let headers = {};
		masked.concat(kept).forEach((n) => {
			headers[n] = "made-up-" + n;
		});
		let out = redactHeaders(headers);
		masked.forEach((n) => {
			assert.strictEqual(out[n], "***", n);
		});
		kept.forEach((n) => {
			assert.strictEqual(out[n], "made-up-" + n, n);
		});
	});

	it("replaces the values of api_key and apikey, in any case", () => {
		let out = redactHeaders({"api_key": "a", "apikey": "b", "API_KEY": "c", "ApiKey": "d", "sort_key": "e", "keys": "f", "x-key-id": "g"});
		assert.deepStrictEqual(out, {"api_key": "***", "apikey": "***", "API_KEY": "***", "ApiKey": "***", "sort_key": "e", "keys": "f", "x-key-id": "g"});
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
