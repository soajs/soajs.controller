'use strict';

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

const get = (p, o) => p.reduce((xs, x) => (xs && xs[x]) ? xs[x] : null, o);

const { httpRequestLight, proxyRequestMonitor } = require("../../lib/request.js");
const idempotency_mw = require("../idempotency/index.js");

// Monitor buffer for batch uploads
let monitorBuffer = [];
let monitorFlushTimer = null;
let monitorFlushInProgress = false;
let lastReqForFlush = null;

/**
 * Flush the monitor buffer to soamonitor
 */
function flushMonitorBuffer() {
	if (monitorFlushInProgress || monitorBuffer.length === 0 || !lastReqForFlush) {
		return;
	}

	monitorFlushInProgress = true;

	// Clear timer if exists
	if (monitorFlushTimer) {
		clearTimeout(monitorFlushTimer);
		monitorFlushTimer = null;
	}

	// Take current buffer and reset
	let itemsToSend = monitorBuffer;
	let req = lastReqForFlush;
	monitorBuffer = [];

	let soamonitor = "soamonitor";
	let soamonitorVersion = "1";
	let port = get(["registry", "services", "soamonitor", "port"], req.soajs) || "4050";
	let api = "/monitor/items";  // Batch endpoint

	req.soajs.awareness.getHost(soamonitor, soamonitorVersion, function (host) {
		monitorFlushInProgress = false;

		if (!host) {
			req.soajs.log.debug('Monitor buffer flush: Unable to find host for ' + soamonitor);
			// Put items back in buffer for retry
			monitorBuffer = itemsToSend.concat(monitorBuffer);
			return;
		}

		// Convert body/response to strings
		itemsToSend.forEach(doc => {
			if (doc.body) {
				doc.body = doc.body.toString();
			}
			if (doc.response) {
				doc.response = doc.response.toString();
			}
		});

		let uri = "http://" + host + ":" + port + api;
		let options = {
			"method": "POST",
			"uri": uri,
			"data": { "items": itemsToSend },
			"json": true
		};

		httpRequestLight(options)
			.then((body) => {
				if (body && !body.result) {
					req.soajs.log.debug('Monitor buffer flush response:', body);
				} else {
					req.soajs.log.debug('Monitor buffer flushed: ' + itemsToSend.length + ' items');
				}
			})
			.catch((error) => {
				//NOTE: the buffer was already cleared, these items are lost
				req.soajs.log.error('Monitor buffer flush failed, ' + itemsToSend.length + ' items lost: ' + error.message);
			});
	});
}

/**
 * Add item to monitor buffer and trigger flush if needed
 * @param {Object} req - Request object
 * @param {Object} doc - Monitor document to buffer
 * @param {Object} monitor - Monitor configuration
 */
function bufferMonitorItem(req, doc, monitor) {
	monitorBuffer.push(doc);
	lastReqForFlush = req;

	let bufferConfig = monitor.buffer || {};
	let bufferTime = bufferConfig.time;
	let bufferLimit = bufferConfig.limit;

	// Check count threshold
	if (bufferLimit && monitorBuffer.length >= bufferLimit) {
		flushMonitorBuffer();
		return;
	}

	// Start timer if not already running and time threshold is set
	if (bufferTime && !monitorFlushTimer) {
		monitorFlushTimer = setTimeout(() => {
			monitorFlushTimer = null;
			flushMonitorBuffer();
		}, bufferTime);
	}
}

// Graceful stop (lib/shutdown.js): the monitor buffer is dropped and its timer cleared
require('../../lib/shutdown.js').register("monitor buffer", (signal, done) => {
	if (monitorBuffer.length > 0 && !monitorFlushInProgress) {
		// Best-effort cleanup
		monitorBuffer = [];
	}
	if (monitorFlushTimer) {
		clearTimeout(monitorFlushTimer);
		monitorFlushTimer = null;
	}
	return done();
});

module.exports = (configuration) => {

	let core = configuration.core;
	let isRequestAuthorized = require("./lib/isRequestAuthorized.js");
	let preRedirect = require("./lib/preRedirect.js");

	/**
	 *
	 * @param req
	 * @param res
	 * @returns {*}
	 */
	return (req, res) => {
		preRedirect(req, res, core, function (obj) {
			let monitor = get(["registry", "custom", "gateway", "value", "gotoService", "monitor"], req.soajs);
			let log_monitor_triggered = false;
			let log_monitor = (doc) => {
				if (log_monitor_triggered) {
					return;
				}
				log_monitor_triggered = true;

				// Check if buffering is enabled
				if (monitor && monitor.buffer && (monitor.buffer.time || monitor.buffer.limit)) {
					bufferMonitorItem(req, doc, monitor);
					return;
				}

				// Original immediate send logic (unchanged)
				let soamonitor = "soamonitor";
				let soamonitorVersion = "1";
				let port = get(["registry", "services", "soamonitor", "port"], req.soajs);
				if (!port) {
					port = "4050";
				}
				let api = "/monitor/item";

				req.soajs.awareness.getHost(soamonitor, soamonitorVersion, function (host) {
					if (!host) {
						req.soajs.log.debug('Unable to find any healthy host for service ' + soamonitor);
					} else {
						if (doc && doc.body) {
							doc.body = doc.body.toString();
						}
						if (doc && doc.response) {
							doc.response = doc.response.toString();
						}
						let uri = "http://" + host + ":" + port + api;
						let options = {
							"method": "POST",
							"uri": uri,
							"data": doc,
							"json": true
						};
						if (req.headers && req.headers.soajsinjectobj) {
							options.headers = { "soajsinjectobj": req.headers.soajsinjectobj };
						}
						httpRequestLight(options)
							.then((body) => {
								if (body && !body.result) {
									req.soajs.log.debug(body);
								}
							})
							.catch((error) => {
								req.soajs.log.debug('Unable register monitor: ' + error.message);
							});
					}
				});
			};
			let monitoObj = {
				"time": {}
			};
			let monitor_service_blacklist = false;
			if (monitor && monitor.blacklist) {
				if (Array.isArray(monitor.blacklist) && monitor.blacklist.length > 0) {
					if (monitor.blacklist.includes(req.soajs.controller.serviceParams.name)) {
						monitor_service_blacklist = true;
					}
				}
			}
			if (monitor && monitor.whitelist) {
				if (Array.isArray(monitor.whitelist) && monitor.whitelist.length > 0) {
					monitor_service_blacklist = true;
					if (monitor.whitelist.includes(req.soajs.controller.serviceParams.name)) {
						monitor_service_blacklist = false;
					}
				}
			}
			if (monitor && !monitor_service_blacklist) {
				monitoObj.name = req.soajs.controller.serviceParams.name;
				monitoObj.version = req.soajs.controller.serviceParams.version;
				monitoObj.api = req.soajs.controller.serviceParams.parsedUrl.pathname;
				monitoObj.method = req.method;
				monitoObj.time.req_start = new Date().getTime();
				//NOTE: the client IP as the gateway resolves it for its own checks
				let ip = typeof req.getClientIP === "function" ? req.getClientIP() : null;
				if (ip) {
					monitoObj.ip = ip;
				}
			}
			if (monitor && !monitor_service_blacklist && monitor.req_info) {
				monitoObj.port = req.soajs.controller.serviceParams.registry.port;
				monitoObj.url = req.soajs.controller.serviceParams.url;
				monitoObj.host = obj.host;
			}
			if (monitor && !monitor_service_blacklist && monitor.req_header) {
				monitoObj.headers = req.headers;
			} else if (monitor && !monitor_service_blacklist && req.headers && req.headers.soajsinjectobj) {
				//NOTE: without req_header only soajsinjectobj is sent, soamonitor reads the tenant,
				//		application and user from it, then masks it
				monitoObj.headers = {"soajsinjectobj": req.headers.soajsinjectobj};
			}
			if (monitor && !monitor_service_blacklist && monitor.req_query) {
				monitoObj.query = req.query;
			}

			if (monitor && !monitor_service_blacklist && monitor.req_body &&
				(req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE')) {
				let allowedContentType = false;
				let isStream = false;
				// Performance: Prevent memory exhaustion from large request bodies
				const MAX_BODY_SIZE = process.env.SOAJS_MAX_BODY_SIZE || 10 * 1024 * 1024; // 10MB default
				let bodySize = 0;
				let bodyExceeded = false;

				//NOTE: a body the policy check read is not streamed again, it is taken whole
				let onBodyChunk = (chunk) => {
					let resContentType = req.headers['content-type'];
					if (resContentType) {
						if (!allowedContentType) {
							allowedContentType = resContentType.match(/application\/json|text\/plain/i);
						}
						if (!isStream) {
							isStream = resContentType.match(/stream/i);
						}
					}
					if (!isStream && allowedContentType) {
						bodySize += chunk.length;
						if (bodySize > MAX_BODY_SIZE) {
							if (!bodyExceeded) {
								bodyExceeded = true;
								monitoObj.body = "{\"error\": \"Request body exceeds maximum size limit\"}";
							}
						} else if (!bodyExceeded) {
							if (!monitoObj.body) {
								monitoObj.time.req_body_start = new Date().getTime();
								monitoObj.body = chunk;
							} else {
								monitoObj.body += chunk;
							}
						}
					} else {
						monitoObj.body = "{\"contentType\": \"is stream or not allowed\", \"value': \"" + resContentType + "\"}";
					}
				};
				let onBodyEnd = () => {
					let resContentType = req.headers['content-length'];
					if (resContentType) {
						if (!allowedContentType) {
							allowedContentType = resContentType.match(/application\/json|text\/plain/i);
						}
						if (!isStream) {
							isStream = resContentType.match(/stream/i);
						}
					}
					if (!isStream && allowedContentType) {
						monitoObj.time.req_body_end = new Date().getTime();
					}
				};
				if (Buffer.isBuffer(req.soajs.policyBody)) {
					if (req.soajs.policyBody.length > 0) {
						onBodyChunk(req.soajs.policyBody.toString());
					}
					onBodyEnd();
				} else {
					req.on("data", onBodyChunk);
					req.on("end", onBodyEnd);
				}
			}

			let restServiceParams = req.soajs.controller.serviceParams;
			let requestOptions = {};
			try {
				const urlObj = new URL(obj.uri);
				requestOptions = {
					"hostname": urlObj.hostname,
					"protocol": urlObj.protocol,
					"port": urlObj.port,
					"path": urlObj.pathname + urlObj.search,
					"method": req.method.toUpperCase(),
					'headers': req.headers
				};
				if (obj.config.authorization) {
					isRequestAuthorized(req, core, requestOptions);
				}
			} catch (e) {
				req.soajs.log.error(e.message + ' @catch with [' + restServiceParams.name + (restServiceParams.version ? ('@' + restServiceParams.version) : '') + ']');
				if (!req.soajs.controller.monitorEndingReq) {
					return req.soajs.controllerResponse(core.error.getError(135));
				}
			}

			let allowedContentType = false;
			let isStream = false;
			let resContentType = "";
			const extraOptions = {};

			// Cache response capture
			let cacheContext = req.soajs.cacheContext;
			let cacheResponseChunks = [];
			let cacheResponseStatusCode = 200;
			let cacheResponseHeaders = {};

			// Idempotency response capture
			let idempotencyContext = req.soajs.idempotencyContext;
			let idempotencyResponseChunks = [];
			let idempotencyResponseStatusCode = 200;
			let idempotencyResponseHeaders = {};

			// Set up events for monitoring, caching, and/or idempotency
			let needsEvents = (monitor && !monitor_service_blacklist && monitor.req_response) || cacheContext || idempotencyContext;
			if (needsEvents) {
				const MAX_RESPONSE_SIZE = process.env.SOAJS_MAX_RESPONSE_SIZE || 10 * 1024 * 1024; // 10MB default
				let responseSize = 0;
				let responseExceeded = false;
				extraOptions.events = {
					"response": (_resContentType) => {
						resContentType = _resContentType;
						if (resContentType) {
							if (!allowedContentType) {
								allowedContentType = resContentType.match(/application\/json|text\/plain/i);
							}
							if (!isStream) {
								isStream = resContentType.match(/stream/i);
							}
						}
						if (monitor && !monitor_service_blacklist && monitor.req_response) {
							monitoObj.time.res_start = new Date().getTime();
						}
					},
					"data": (chunk) => {
						// Capture for caching
						if (cacheContext) {
							cacheResponseChunks.push(chunk);
						}
						// Capture for idempotency
						if (idempotencyContext) {
							idempotencyResponseChunks.push(chunk);
						}
						// Capture for monitoring
						if (monitor && !monitor_service_blacklist && monitor.req_response) {
							if (!isStream && allowedContentType) {
								responseSize += chunk.length;
								if (responseSize > MAX_RESPONSE_SIZE) {
									if (!responseExceeded) {
										responseExceeded = true;
										monitoObj.response = "{\"error\": \"Response body exceeds maximum size limit\"}";
									}
								} else if (!responseExceeded) {
									if (!monitoObj.response) {
										monitoObj.response = chunk;
									} else {
										monitoObj.response += chunk;
									}
								}
							} else {
								monitoObj.response = "{\"contentType\": \"is stream or not allowed\", \"value': \"" + resContentType + "\"}";
							}
						}
					},
					"fetchProxReq": (proxyReq) => {
						req.soajs.controller.redirectedRequest = proxyReq;
					},
					"statusCode": (statusCode, headers) => {
						if (cacheContext) {
							cacheResponseStatusCode = statusCode;
							cacheResponseHeaders = headers || {};
						}
						if (idempotencyContext) {
							idempotencyResponseStatusCode = statusCode;
							idempotencyResponseHeaders = headers || {};
						}
					}
				};
			}

			//NOTE: from here the outcome of the service decides the key, the release on finish in the
			//		idempotency middleware stands down
			if (idempotencyContext) {
				idempotencyContext.proxied = true;
			}
			proxyRequestMonitor(req, res, requestOptions, extraOptions)
				.then(() => {
					// Save to cache if applicable
					if (cacheContext && cacheResponseStatusCode >= 200 && cacheResponseStatusCode < 300) {
						let cacheBody = Buffer.concat(cacheResponseChunks).toString('utf8');
						let cacheData = {
							statusCode: cacheResponseStatusCode,
							headers: cacheResponseHeaders,
							body: cacheBody
						};
						cacheContext.model.set(cacheContext.key, cacheData, cacheContext.ttl, cacheContext.meta);
					}
					// Complete idempotency if applicable
					//NOTE: only an answer of the service is replayed, a 5xx means it could not answer, release
					//		the key so the retry reaches the service again
					if (idempotencyContext) {
						if (idempotencyResponseStatusCode < 500) {
							let idempotencyBody = Buffer.concat(idempotencyResponseChunks).toString('utf8');
							let idempotencyData = {
								statusCode: idempotencyResponseStatusCode,
								headers: idempotencyResponseHeaders,
								body: idempotencyBody
							};
							idempotencyContext.model.complete(idempotencyContext.key, idempotencyData, idempotencyContext.ttl);
						} else {
							idempotency_mw.unlock(idempotencyContext.model, idempotencyContext.key, idempotencyContext.lockId, req.soajs.log);
						}
					}
					//NOTE: the record is sent for every monitored request; req_response only decides
					//		whether the response body is captured in it
					if (monitor && !monitor_service_blacklist) {
						monitoObj.time.res_end = new Date().getTime();
						monitoObj.status = res.statusCode;
						log_monitor(monitoObj);
					}
				})
				.catch((err) => {
					req.soajs.log.error(err.message + ' with [' + restServiceParams.name + (restServiceParams.version ? ('@' + restServiceParams.version) : '') + ']');
					if (req.soajs.controller.redirectedRequest) {
						req.soajs.controller.redirectedRequest.destroy();
						req.soajs.controller.redirectedRequest = null;
					}
					// Unlock idempotency on error
					if (idempotencyContext) {
						idempotency_mw.unlock(idempotencyContext.model, idempotencyContext.key, idempotencyContext.lockId, req.soajs.log);
					}
					if (!req.soajs.controller.monitorEndingReq) {
						req.soajs.controllerResponse(core.error.getError(135));
					}
					//NOTE: the record is sent for every monitored request; req_response only decides
					//		whether the response body is captured in it
					if (monitor && !monitor_service_blacklist) {
						monitoObj.time.res_end = new Date().getTime();
						monitoObj.status = res.statusCode;
						log_monitor(monitoObj);
					}
				});
		});
	};
};