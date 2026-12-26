'use strict';

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

// Headers whose value is a credential, by lower-case name; and any x-<something>-credential.
const SENSITIVE = new Set(["authorization", "cookie", "key", "soajsinjectobj", "access_token"]);
const CREDENTIAL = /^x-.+-credential$/;

/**
 * A copy of request headers for a log line, each credential's value replaced by "***".
 * The request's own headers are not changed.
 *
 * @param {Object} headers  req.headers (lower-case names)
 * @returns {Object}
 */
function isSensitive(name) {
	let n = String(name).toLowerCase();
	return SENSITIVE.has(n) || CREDENTIAL.test(n);
}

function redactHeaders(headers) {
	let out = {};
	if (!headers || typeof headers !== "object") {
		return out;
	}
	for (let name in headers) {
		if (Object.hasOwnProperty.call(headers, name)) {
			out[name] = isSensitive(name) ? "***" : headers[name];
		}
	}
	return out;
}

module.exports = redactHeaders;
module.exports.isSensitive = isSensitive;
