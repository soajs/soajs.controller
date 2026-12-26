'use strict';

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

const { isSensitive } = require("./redactHeaders.js");

function decode(s) {
	try {
		return decodeURIComponent(s.replace(/\+/g, " "));
	} catch (e) {
		return s;
	}
}

/**
 * A URL (or a path with a query) for a log line: the value of each query parameter named as a
 * credential (access_token, key, and the names redactHeaders masks) is "***". The path, the other
 * parameters and their order stay as they are. A parameter whose value is itself a URL with a
 * query (the proxyRoute of /soajs/proxy) has that query masked the same way.
 *
 * @param {String} url
 * @returns {String}
 */
function redactURL(url) {
	if (typeof url !== "string") {
		return url;
	}
	let q = url.indexOf("?");
	if (q === -1) {
		return url;
	}
	let hash = url.indexOf("#", q);
	let query = hash === -1 ? url.slice(q + 1) : url.slice(q + 1, hash);
	let rest = hash === -1 ? "" : url.slice(hash);
	let parts = query.split("&").map((part) => {
		let eq = part.indexOf("=");
		if (eq === -1) {
			return part;
		}
		let name = part.slice(0, eq);
		if (isSensitive(decode(name))) {
			return name + "=***";
		}
		let value = decode(part.slice(eq + 1));
		if (value.indexOf("?") !== -1) {
			let masked = redactURL(value);
			if (masked !== value) {
				return name + "=" + encodeURIComponent(masked);
			}
		}
		return part;
	});
	return url.slice(0, q + 1) + parts.join("&") + rest;
}

module.exports = redactURL;
