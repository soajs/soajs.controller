'use strict';

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

/**
 * Subject type lists, as gateway.policyCheck.subjects and gateway.events.subjects take them: the
 * types agent, user and tenant (the policy check's subject.type).
 */

const SUBJECT_TYPES = ["agent", "user", "tenant"];

/**
 * The known types of a list, without repeats.
 *
 * @returns {{types: Array|null, noneKnown: boolean}} types null for every subject: no list, an
 *          empty one, or one with no known type (noneKnown true, for the caller to report)
 */
function knownSubjects(list) {
	if (!Array.isArray(list) || list.length === 0) {
		return {"types": null, "noneKnown": false};
	}
	let known = list.filter((t, i) => SUBJECT_TYPES.indexOf(t) !== -1 && list.indexOf(t) === i);
	if (known.length === 0) {
		return {"types": null, "noneKnown": true};
	}
	return {"types": known, "noneKnown": false};
}

module.exports = {SUBJECT_TYPES, knownSubjects};
