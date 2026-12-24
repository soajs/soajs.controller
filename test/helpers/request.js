"use strict";

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

/**
 * A test client on Node's http module with the call shape of the "request" package as the tests use
 * it: request(options, cb), request.get/post/put/patch/del/head/options(options, cb), cb(error,
 * response, body), response.body set.
 *
 * Options: uri (or url), method, headers, qs (flat, added to the uri's query), json, body, form,
 * timeout (ms). As "request" does:
 * - json true: accept application/json, a body is sent JSON-stringified (a string body too) with
 *   content-type application/json, the answer is JSON-parsed when it parses;
 * - json an object: that object is the JSON body;
 * - form: the body is form-urlencoded;
 * - an empty answer is undefined with json, else "".
 * Redirects are not followed and other options (jar, ...) are ignored: the tests do not use them.
 */

const http = require("http");
const querystring = require("querystring");

// rfc3986 escapes what encodeURIComponent leaves, as "request" does for form bodies
function rfc3986(str) {
	return str.replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

function withQuery(uri, qs) {
	if (!qs || typeof qs !== "object") {
		return uri;
	}
	let parts = Object.keys(qs).filter((k) => qs[k] !== undefined).map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(qs[k]));
	if (parts.length === 0) {
		return uri;
	}
	let hash = "";
	let i = uri.indexOf("#");
	if (i >= 0) {
		hash = uri.substring(i);
		uri = uri.substring(0, i);
	}
	return uri + (uri.includes("?") ? "&" : "?") + parts.join("&") + hash;
}

function hasHeader(headers, name) {
	return Object.keys(headers).some((k) => k.toLowerCase() === name);
}

function getHeader(headers, name) {
	let key = Object.keys(headers).find((k) => k.toLowerCase() === name);
	return key ? headers[key] : undefined;
}

function request(options, cb) {
	if (typeof options === "string") {
		options = {"uri": options};
	}
	let done = false;
	let finish = (error, response, body) => {
		if (done) {
			return;
		}
		done = true;
		if (typeof cb === "function") {
			cb(error, response, body);
		}
	};

	let headers = Object.assign({}, options.headers || {});
	let body = options.body;
	let json = options.json;

	if (options.form !== undefined) {
		body = typeof options.form === "string" ? options.form : rfc3986(querystring.stringify(options.form));
		if (!hasHeader(headers, "content-type")) {
			headers["content-type"] = "application/x-www-form-urlencoded";
		}
	}
	if (json) {
		if (!hasHeader(headers, "accept")) {
			headers.accept = "application/json";
		}
		if (typeof json === "boolean") {
			if (body !== undefined) {
				if (/^application\/x-www-form-urlencoded\b/.test(getHeader(headers, "content-type") || "")) {
					body = rfc3986(String(body));
				} else {
					body = JSON.stringify(body);
				}
				if (!hasHeader(headers, "content-type")) {
					headers["content-type"] = "application/json";
				}
			}
		} else {
			body = JSON.stringify(json);
			if (!hasHeader(headers, "content-type")) {
				headers["content-type"] = "application/json";
			}
		}
	}
	if (body !== undefined && !Buffer.isBuffer(body) && typeof body !== "string") {
		body = String(body);
	}
	let method = (options.method || "GET").toUpperCase();
	if (!hasHeader(headers, "content-length")) {
		if (body !== undefined) {
			headers["content-length"] = Buffer.byteLength(body);
		} else if (method !== "GET") {
			// as "request" does for a method other than GET without a body
			headers["content-length"] = 0;
		}
	}

	let url;
	try {
		url = new URL(withQuery(options.uri || options.url, options.qs));
	} catch (e) {
		return finish(e);
	}
	let req = http.request({
		"method": method,
		"hostname": url.hostname,
		"port": url.port,
		"path": url.pathname + url.search,
		"headers": headers
	}, (response) => {
		let chunks = [];
		response.on("data", (chunk) => chunks.push(chunk));
		response.on("error", (error) => finish(error));
		response.on("end", () => {
			let raw = Buffer.concat(chunks);
			let result;
			if (raw.length > 0) {
				result = raw.toString("utf8");
			}
			if (json) {
				try {
					result = JSON.parse(result);
				} catch (e) {
					// left as text, as "request" does
				}
			} else if (result === undefined) {
				result = "";
			}
			response.body = result;
			finish(null, response, result);
		});
	});
	req.on("error", (error) => finish(error));
	if (options.timeout) {
		req.setTimeout(options.timeout, () => {
			let error = new Error("ETIMEDOUT");
			error.code = "ETIMEDOUT";
			req.destroy(error);
		});
	}
	if (body !== undefined) {
		req.write(body);
	}
	req.end();
	return req;
}

["get", "post", "put", "patch", "head", "options", "delete"].forEach((method) => {
	request[method] = (options, cb) => request(Object.assign({}, typeof options === "string" ? {"uri": options} : options, {"method": method}), cb);
});
request.del = request.delete;

module.exports = request;
