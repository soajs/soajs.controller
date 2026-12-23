'use strict';

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

/**
 * The ip of a call event, by gateway.events.ip:
 *  - "full" (the default, and for a value that is not known): the address as the gateway got it;
 *  - "truncate": an IPv4 address keeps its first 24 bits (203.0.113.77 -> 203.0.113.0), an IPv6
 *    address its first 48 bits, in the canonical compressed form of RFC 5952
 *    (2001:db8:1:2::5 -> 2001:db8:1::); an IPv4-mapped IPv6 address (::ffff:a.b.c.d) is truncated
 *    as IPv4 and written as IPv4. A value that is not an IP address is left out;
 *  - "none": no ip.
 */

const net = require('net');

const MODES = ["full", "truncate", "none"];

/**
 * The 8 groups of an IPv6 address, or null. A zone (%eth0) is left out.
 */
function groupsOf(ip) {
	let at = ip.indexOf("%");
	if (at !== -1) {
		ip = ip.substring(0, at);
	}
	if (!net.isIPv6(ip)) {
		return null;
	}
	let tail = [];
	let lastColon = ip.lastIndexOf(":");
	let last = ip.substring(lastColon + 1);
	if (net.isIPv4(last)) {
		let o = last.split(".").map(Number);
		tail = [o[0] * 256 + o[1], o[2] * 256 + o[3]];
		ip = ip.substring(0, lastColon + 1) + "0:0";
	}
	let halves = ip.split("::");
	let parse = (s) => (s === "" ? [] : s.split(":").map((h) => parseInt(h, 16)));
	let groups = null;
	if (halves.length === 2) {
		let head = parse(halves[0]);
		let rest = parse(halves[1]);
		let fill = 8 - head.length - rest.length;
		groups = head.concat(new Array(fill).fill(0), rest);
	} else {
		groups = parse(ip);
	}
	if (tail.length) {
		groups.splice(6, 2, tail[0], tail[1]);
	}
	return groups.length === 8 ? groups : null;
}

/**
 * RFC 5952: lower case, no leading zeros, the longest run of two or more zero groups (the first
 * one on a tie) as "::".
 */
function formatIPv6(groups) {
	let best = -1;
	let bestLen = 1;
	for (let i = 0; i < 8;) {
		if (groups[i] !== 0) {
			i++;
			continue;
		}
		let j = i;
		while (j < 8 && groups[j] === 0) {
			j++;
		}
		if (j - i > bestLen) {
			best = i;
			bestLen = j - i;
		}
		i = j;
	}
	let hex = groups.map((g) => g.toString(16));
	if (best === -1) {
		return hex.join(":");
	}
	return hex.slice(0, best).join(":") + "::" + hex.slice(best + bestLen).join(":");
}

function truncate4(ip) {
	let o = ip.split(".");
	return o[0] + "." + o[1] + "." + o[2] + ".0";
}

/**
 * The address truncated, or null when it is not an IP address.
 */
function truncate(ip) {
	if (typeof ip !== "string" || ip === "") {
		return null;
	}
	if (net.isIPv4(ip)) {
		return truncate4(ip);
	}
	let groups = groupsOf(ip);
	if (!groups) {
		return null;
	}
	if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
		return truncate4([Math.floor(groups[6] / 256), groups[6] % 256, Math.floor(groups[7] / 256), groups[7] % 256].join("."));
	}
	return formatIPv6([groups[0], groups[1], groups[2], 0, 0, 0, 0, 0]);
}

/**
 * The mode of the configuration, and whether the value set is known.
 */
function modeOf(config) {
	let value = config ? config.ip : undefined;
	if (value === undefined || value === null) {
		return {"mode": "full", "known": true};
	}
	if (MODES.indexOf(value) === -1) {
		return {"mode": "full", "known": false};
	}
	return {"mode": value, "known": true};
}

/**
 * The ip of the event in a mode, or null for none.
 */
function eventIP(ip, mode) {
	if (mode === "none") {
		return null;
	}
	if (mode === "truncate") {
		return truncate(ip);
	}
	return (typeof ip === "string" && ip !== "") ? ip : null;
}

module.exports = {truncate, modeOf, eventIP, formatIPv6, groupsOf};
