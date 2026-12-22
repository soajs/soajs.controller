"use strict";

const helper = require("../../../helper.js");
const mw = helper.requireModule('./mw/idempotency/index');
const assert = require('assert');

describe("Unit test for: mw - idempotency", () => {

	let mockLog = {
		debug: () => {},
		info: () => {},
		warn: () => {},
		error: () => {}
	};

	let mockConfig = {
		log: mockLog,
		gatewayDB: {}
	};

	describe("middleware initialization", () => {
		it("should return a function", (done) => {
			let functionMw = mw(mockConfig);
			assert.strictEqual(typeof functionMw, 'function');
			done();
		});
	});

	describe("no idempotency key header", () => {
		it("should call next() when no Idempotency-Key header", (done) => {
			let req = {
				headers: {},
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: { custom: {} }
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});
	});

	describe("invalid idempotency key format", () => {
		it("should return 400 for invalid UUID format", (done) => {
			let responseData = null;
			let req = {
				headers: { 'idempotency-key': 'not-a-valid-uuid' },
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: { custom: {} },
					controllerResponse: (data) => {
						responseData = data;
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, () => {
				assert.fail('Should not call next');
			});
			setTimeout(() => {
				assert.notStrictEqual(responseData, null);
				assert.strictEqual(responseData.status, 400);
				assert.strictEqual(responseData.code, 180);
				done();
			}, 10);
		});

		it("should return 400 for UUID v1 format", (done) => {
			let responseData = null;
			let req = {
				headers: { 'idempotency-key': 'a1b2c3d4-e5f6-1789-abcd-ef0123456789' }, // v1 UUID
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: { custom: {} },
					controllerResponse: (data) => {
						responseData = data;
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, () => {
				assert.fail('Should not call next');
			});
			setTimeout(() => {
				assert.notStrictEqual(responseData, null);
				assert.strictEqual(responseData.status, 400);
				assert.strictEqual(responseData.code, 180);
				done();
			}, 10);
		});
	});

	describe("valid idempotency key", () => {
		it("should call next() when no configuration exists", (done) => {
			let req = {
				headers: { 'idempotency-key': '550e8400-e29b-41d4-a716-446655440000' },
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: { custom: {} }
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should call next() for GET requests", (done) => {
			let req = {
				headers: { 'idempotency-key': '550e8400-e29b-41d4-a716-446655440000' },
				method: 'GET',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										services: {
											test: { enabled: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should call next() when service not configured", (done) => {
			let req = {
				headers: { 'idempotency-key': '550e8400-e29b-41d4-a716-446655440000' },
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'unconfigured', serviceInfo: ['', 'unconfigured', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										services: {
											other: { enabled: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should call next() when service not enabled", (done) => {
			let req = {
				headers: { 'idempotency-key': '550e8400-e29b-41d4-a716-446655440000' },
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										services: {
											test: { enabled: false, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should call next() when API not in configured list", (done) => {
			let req = {
				headers: { 'idempotency-key': '550e8400-e29b-41d4-a716-446655440000' },
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'other'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										services: {
											test: { enabled: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});
	});

	describe("idempotency processing", () => {
		it("should process new request and call next()", (done) => {
			let req = {
				headers: { 'idempotency-key': '550e8400-e29b-41d4-a716-446655440001' },
				method: 'POST',
				soajs: {
					tenant: { id: 'tenant-new' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										model: 'memory',
										services: {
											test: { enabled: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {
				writeHead: function() { return this; },
				write: function() { return true; },
				end: function() {},
				on: function() {}
			};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should match API with path parameters", (done) => {
			let req = {
				headers: { 'idempotency-key': '550e8400-e29b-41d4-a716-446655440002' },
				method: 'PUT',
				soajs: {
					tenant: { id: 'tenant-param' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'users', '123', 'update'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										model: 'memory',
										services: {
											test: { enabled: true, ttl: 60000, apis: ['PUT /users/:id/update'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {
				writeHead: function() { return this; },
				write: function() { return true; },
				end: function() {},
				on: function() {}
			};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});
	});

	describe("enforcement", () => {
		it("should return 428 when enforced and no key on matched API", (done) => {
			let responseData = null;
			let req = {
				headers: {},
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										services: {
											test: { enabled: true, enforce: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					},
					controllerResponse: (data) => {
						responseData = data;
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, () => {
				assert.fail('Should not call next');
			});
			setTimeout(() => {
				assert.notStrictEqual(responseData, null);
				assert.strictEqual(responseData.status, 428);
				assert.strictEqual(responseData.code, 182);
				done();
			}, 10);
		});

		it("should call next() when enforced and key is present", (done) => {
			let req = {
				headers: { 'idempotency-key': '550e8400-e29b-41d4-a716-446655440010' },
				method: 'POST',
				soajs: {
					tenant: { id: 'tenant-enforce' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										model: 'memory',
										services: {
											test: { enabled: true, enforce: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {
				writeHead: function() { return this; },
				write: function() { return true; },
				end: function() {},
				on: function() {}
			};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should call next() when not enforced and no key (backwards compatible)", (done) => {
			let req = {
				headers: {},
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										services: {
											test: { enabled: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should return 428 when global enforce is set and service has no override", (done) => {
			let responseData = null;
			let req = {
				headers: {},
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										enforce: true,
										services: {
											test: { enabled: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					},
					controllerResponse: (data) => {
						responseData = data;
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, () => {
				assert.fail('Should not call next');
			});
			setTimeout(() => {
				assert.notStrictEqual(responseData, null);
				assert.strictEqual(responseData.status, 428);
				assert.strictEqual(responseData.code, 182);
				done();
			}, 10);
		});

		it("should let service enforce=false override global enforce=true", (done) => {
			let req = {
				headers: {},
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										enforce: true,
										services: {
											test: { enabled: true, enforce: false, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should not enforce on GET requests", (done) => {
			let req = {
				headers: {},
				method: 'GET',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										services: {
											test: { enabled: true, enforce: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should not enforce when API is not in the configured list", (done) => {
			let req = {
				headers: {},
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'other'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										services: {
											test: { enabled: true, enforce: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					}
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});
	});

	describe("UUID validation", () => {
		it("should accept valid UUID v4", (done) => {
			let req = {
				headers: { 'idempotency-key': 'f47ac10b-58cc-4372-a567-0e02b2c3d479' },
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: { custom: {} }
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});

		it("should accept UUID v4 with uppercase", (done) => {
			let req = {
				headers: { 'idempotency-key': 'F47AC10B-58CC-4372-A567-0E02B2C3D479' },
				method: 'POST',
				soajs: {
					tenant: { id: '123' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: { custom: {} }
				}
			};
			let res = {};
			let functionMw = mw(mockConfig);
			functionMw(req, res, (error) => {
				assert.ifError(error);
				done();
			});
		});
	});

	describe("release of the key when the request ends before the service", () => {
		const EventEmitter = require('events');

		function buildReq(idempotencyKey, answers) {
			return {
				headers: { 'idempotency-key': idempotencyKey },
				method: 'POST',
				soajs: {
					tenant: { id: 'tenant-release' },
					controller: { serviceParams: { name: 'test', serviceInfo: ['', 'test', 'test'] } },
					registry: {
						custom: {
							gateway: {
								value: {
									idempotency: {
										model: 'memory',
										services: {
											test: { enabled: true, ttl: 60000, apis: ['POST /test'] }
										}
									}
								}
							}
						}
					},
					controllerResponse: (data) => {
						answers.push(data);
					}
				}
			};
		}

		function buildRes() {
			let res = new EventEmitter();
			res.replayed = null;
			res.writeHead = (statusCode) => {
				res.replayed = statusCode;
				return res;
			};
			res.end = () => {
			};
			return res;
		}

		// Runs the middleware and resolves with "next" or the answer it gave
		function run(functionMw, idempotencyKey) {
			return new Promise((resolve) => {
				let answers = [];
				let req = buildReq(idempotencyKey, answers);
				let res = buildRes();
				functionMw(req, res, () => {
					resolve({ "next": true, req, res, answers });
				});
				setTimeout(() => {
					resolve({ "next": false, req, res, answers });
				}, 20);
			});
		}

		let functionMw = null;
		before(() => {
			functionMw = mw(mockConfig);
		});

		it("an answer before the service, a 429 for example, releases the key", async () => {
			let key = '550e8400-e29b-41d4-a716-446655440101';
			let first = await run(functionMw, key);
			assert.strictEqual(first.next, true);
			first.res.emit('finish');
			await new Promise((r) => setTimeout(r, 5));
			let retry = await run(functionMw, key);
			assert.strictEqual(retry.next, true, JSON.stringify(retry.answers));
		});

		it("a client disconnect before the service releases the key", async () => {
			let key = '550e8400-e29b-41d4-a716-446655440102';
			let first = await run(functionMw, key);
			assert.strictEqual(first.next, true);
			first.res.emit('close');
			await new Promise((r) => setTimeout(r, 5));
			let retry = await run(functionMw, key);
			assert.strictEqual(retry.next, true, JSON.stringify(retry.answers));
		});

		it("a proxied request is left to gotoService, a duplicate still gets 409/181", async () => {
			let key = '550e8400-e29b-41d4-a716-446655440103';
			let first = await run(functionMw, key);
			assert.strictEqual(first.next, true);
			first.req.soajs.idempotencyContext.proxied = true;
			first.res.emit('finish');
			await new Promise((r) => setTimeout(r, 5));
			let duplicate = await run(functionMw, key);
			assert.strictEqual(duplicate.next, false);
			assert.strictEqual(duplicate.answers[0].status, 409);
			assert.strictEqual(duplicate.answers[0].code, 181);
		});

		it("a completed request is replayed, finish does not remove it", async () => {
			let key = '550e8400-e29b-41d4-a716-446655440104';
			let first = await run(functionMw, key);
			let context = first.req.soajs.idempotencyContext;
			context.proxied = true;
			context.model.complete(context.key, { statusCode: 201, headers: {}, body: '{}' }, context.ttl);
			first.res.emit('finish');
			first.res.emit('close');
			await new Promise((r) => setTimeout(r, 5));
			let retry = await run(functionMw, key);
			assert.strictEqual(retry.next, false);
			assert.strictEqual(retry.res.replayed, 201);
		});

		it("the release of an expired lock does not remove the lock of a later retry", async () => {
			let key = '550e8400-e29b-41d4-a716-446655440105';
			let first = await run(functionMw, key);
			let context = first.req.soajs.idempotencyContext;
			// the ttl of the first lock ran out and a retry locked the key again
			context.model.get(context.key).expiresAt = Date.now() - 1;
			assert.strictEqual(context.model.lock(context.key, 60000, 'lock-of-the-retry'), true);
			first.res.emit('finish');
			await new Promise((r) => setTimeout(r, 5));
			assert.strictEqual(context.model.get(context.key).lockId, 'lock-of-the-retry');
		});
	});

	describe("appliesTo", () => {
		const KEY = "3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b";
		let reqOf = (opts) => ({
			"headers": opts.key === undefined ? {"idempotency-key": KEY} : (opts.key === null ? {} : {"idempotency-key": opts.key}),
			"method": opts.method || "POST",
			"soajs": {
				"tenant": {"id": "t1"},
				"controller": {"serviceParams": {"name": "orders", "serviceInfo": ["", "orders", "orders", "42"]}},
				"registry": {"custom": opts.idempotency === null ? {} : {"gateway": {"value": {"idempotency": opts.idempotency || {
					"services": {"orders": {"enabled": true, "apis": ["POST /orders/:id"]}}
				}}}}}
			}
		});
		it("an enabled service and a matched api: the key and the ttl", () => {
			assert.deepStrictEqual(mw.appliesTo(reqOf({})), {"key": KEY, "ttl": 60000});
			assert.deepStrictEqual(mw.appliesTo(reqOf({"idempotency": {"services": {"orders": {"enabled": true, "ttl": 5000}}}})), {"key": KEY, "ttl": 5000});
		});
		it("null: api not matched, service not enabled, GET, a key that is not a UUID v4, no key, no configuration, an unknown model", () => {
			assert.strictEqual(mw.appliesTo(reqOf({"idempotency": {"services": {"orders": {"enabled": true, "apis": ["POST /other"]}}}})), null);
			assert.strictEqual(mw.appliesTo(reqOf({"idempotency": {"services": {"orders": {"enabled": false}}}})), null);
			assert.strictEqual(mw.appliesTo(reqOf({"idempotency": {"services": {"billing": {"enabled": true}}}})), null);
			assert.strictEqual(mw.appliesTo(reqOf({"method": "GET", "idempotency": {"services": {"orders": {"enabled": true}}}})), null);
			assert.strictEqual(mw.appliesTo(reqOf({"key": "not-a-uuid"})), null);
			assert.strictEqual(mw.appliesTo(reqOf({"key": "3f2b8c1e-9a4d-1e6f-8b2a-1c3d5e7f9a0b"})), null);
			assert.strictEqual(mw.appliesTo(reqOf({"key": null})), null);
			assert.strictEqual(mw.appliesTo(reqOf({"idempotency": null})), null);
			assert.strictEqual(mw.appliesTo(reqOf({"idempotency": {"model": "redis", "services": {"orders": {"enabled": true}}}})), null);
			assert.strictEqual(mw.appliesTo({"headers": {"idempotency-key": KEY}, "method": "POST", "soajs": {}}), null);
		});
	});
});
