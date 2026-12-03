'use strict';

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

/**
 * The tool name of an MCP tool call, from the gateway's own loopback call only.
 *
 * mw/soajsRoutes/mcp/tools.js callTool sends the api call of a tool to the gateway's own port, with
 * the tool name in TOOL_HEADER and a token made when the process starts in TOKEN_HEADER. The gateway
 * takes the tool name only when the token is its own: a client cannot set it, and an address check
 * would also trust a sidecar or an ingress on the same host. The token is never logged.
 */

const crypto = require('crypto');

const TOOL_HEADER = "x-soajs-mcp-tool";
const TOKEN_HEADER = "x-soajs-mcp-call";

const token = crypto.randomBytes(32).toString("hex");

/**
 * The headers callTool adds to the loopback call of a tool.
 */
function headers(toolName) {
	let out = {};
	out[TOOL_HEADER] = toolName;
	out[TOKEN_HEADER] = token;
	return out;
}

/**
 * Removes both headers from the request and returns the tool name when the token is ours, else null.
 */
function take(req) {
	let name = req.headers[TOOL_HEADER];
	let given = req.headers[TOKEN_HEADER];
	delete req.headers[TOOL_HEADER];
	delete req.headers[TOKEN_HEADER];
	if (typeof name !== "string" || name === "" || typeof given !== "string") {
		return null;
	}
	let a = Buffer.from(given);
	let b = Buffer.from(token);
	if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
		return null;
	}
	return name;
}

module.exports = {headers, take, TOOL_HEADER, TOKEN_HEADER};
