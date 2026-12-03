"use strict";

const helper = require("../../../../helper.js");
const model = helper.requireModule('./mw/traffic/model/mongo');
const core = require('soajs.core.modules');
const sinon = require('sinon');
const assert = require('assert');

describe("Unit test for: mw - traffic/model/mongo initThrottling", () => {

	let logged = null;
	let log = null;
	let stub = null;

	function serverError(code, codeName) {
		let err = new Error("An existing index has the same name as the requested index");
		if (code !== undefined) {
			err.code = code;
		}
		err.codeName = codeName;
		return err;
	}

	// initThrottling with createIndex answering err, the logs are written to logged
	function init(err, done) {
		stub = sinon.stub(core.mongo.prototype, 'createIndex').callsFake((col, keys, options, cb) => {
			assert.strictEqual(col, 'throttling_monitor');
			assert.deepStrictEqual(keys, { 'l1': 1, 'l2': 1 });
			assert.deepStrictEqual(options, {});
			cb(err, err ? null : 'l1_1_l2_1');
			done();
		});
		model.initThrottling(log, {});
	}

	beforeEach(() => {
		model.mongo = null;
		logged = { error: [], debug: [] };
		log = {
			error: (m) => logged.error.push(m),
			debug: (m) => logged.debug.push(m)
		};
	});
	afterEach(() => {
		stub.restore();
		model.mongo = null;
	});

	it("an index on {l1, l2} with other options (86) is no error", (done) => {
		init(serverError(86, 'IndexKeySpecsConflict'), () => {
			assert.deepStrictEqual(logged.error, []);
			assert.strictEqual(logged.debug.length, 1);
			done();
		});
	});

	it("an index on {l1, l2} with other options (85) is no error", (done) => {
		init(serverError(85, 'IndexOptionsConflict'), () => {
			assert.deepStrictEqual(logged.error, []);
			done();
		});
	});

	it("an error with only the code name of a conflict is no error", (done) => {
		init(serverError(undefined, 'IndexKeySpecsConflict'), () => {
			assert.deepStrictEqual(logged.error, []);
			done();
		});
	});

	it("any other error is logged at error", (done) => {
		init(serverError(13, 'Unauthorized'), () => {
			assert.deepStrictEqual(logged.error, ["Throttling index creation failed: An existing index has the same name as the requested index"]);
			done();
		});
	});

	it("an error without a code is logged at error", (done) => {
		init(new Error("connection refused"), () => {
			assert.deepStrictEqual(logged.error, ["Throttling index creation failed: connection refused"]);
			done();
		});
	});

	it("a created index is logged at debug", (done) => {
		init(null, () => {
			assert.deepStrictEqual(logged.error, []);
			assert.deepStrictEqual(logged.debug, ["Throttling index created: l1_1_l2_1"]);
			done();
		});
	});
});
