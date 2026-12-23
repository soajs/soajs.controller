'use strict';

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

/**
 * The client part (l2) of a throttling key. An IPv6 client is counted by its /64, written in the
 * canonical form of RFC 5952 with the prefix length (2a02:1:2:3:4:5:6:7 -> 2a02:1:2:3::/64), so
 * the addresses of one network share a counter. An IPv4-mapped IPv6 address (::ffff:a.b.c.d) is
 * counted as its IPv4 address. An IPv4 address, and a value that is not an IP address, is the key
 * as it is. The Go gateway writes the same keys (internal/middleware throttleClientKey).
 */

const {groupsOf, formatIPv6} = require("./../events/ip.js");

function clientKey(ip) {
	//NOTE: a zone needs a name (fe80::1%eth0), as Go parses addresses
	if (typeof ip !== "string" || ip.indexOf(":") === -1 || ip.endsWith("%")) {
		return ip;
	}
	let groups = groupsOf(ip);
	if (!groups) {
		return ip;
	}
	if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
		return [Math.floor(groups[6] / 256), groups[6] % 256, Math.floor(groups[7] / 256), groups[7] % 256].join(".");
	}
	return formatIPv6([groups[0], groups[1], groups[2], groups[3], 0, 0, 0, 0]) + "/64";
}

module.exports = {clientKey};
