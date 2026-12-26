'use strict';

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

const registryModule = require("./../../modules/registry");
const { agentFor, proxyRequest } = require("../../lib/request.js");
const querystring = require('querystring');
const redactURL = require("../../lib/redactURL.js");

/**
 * The route to call in the requested environment: proxyRoute decoded, a path on that environment's
 * gateway. It starts with one "/", has no backslash and no control character. Null otherwise.
 *
 * @param {String} proxyRoute
 * @returns {String|null}
 */
function routeOf(proxyRoute) {
	if (typeof proxyRoute !== "string" || proxyRoute === "") {
		return null;
	}
	let route = null;
	try {
		route = decodeURIComponent(proxyRoute);
	} catch (e) {
		return null;
	}
	if (!route.startsWith("/") || route.startsWith("//")) {
		return null;
	}
	if (route.indexOf("\\") !== -1 || /[\x00-\x1f\x7f]/.test(route)) {
		return null;
	}
	return route;
}

module.exports = (configuration) => {
	let core = configuration.core;

	let regEnvironment = (process.env.SOAJS_ENV || "dev");
	regEnvironment = regEnvironment.toLowerCase();

	/**
	 * load controller information for remote requested environment and proxy the request to its controller:
	 * protocol://[apiPrefix.]domain:port of its registry, then the route.
	 *
	 * @param {Object} req
	 * @param {Object} res
	 * @param {String} remoteENV
	 * @param {String} remoteExtKey
	 * @param {String} requestedRoute
	 */
	let proxyRequestToRemoteEnv = (req, res, next, remoteENV, remoteExtKey, requestedRoute) => {
		let triggerProxy = (myUri, requestTO) => {
			let requestConfig = {};
			try {
				const urlObj = new URL(myUri);
				let queryParams = {};
				//add query params
				if (req.query && Object.keys(req.query).length > 0) {
					queryParams = req.query;
					delete queryParams.proxyRoute;
					delete queryParams.__env;
					delete queryParams.extKey;
				}
				const queryString = querystring.stringify(queryParams);
				const fullPath = urlObj.pathname + (queryString ? `?${queryString}` : '');

				requestConfig = {
					"hostname": urlObj.hostname,
					"protocol": urlObj.protocol,
					"port": urlObj.port,
					"path": fullPath, // Use the full path with query parameters
					"method": req.method.toUpperCase(),
					'timeout': requestTO * 1000,
					'agent': agentFor(urlObj.protocol),
					'headers': req.headers
				};
			} catch (error) {
				req.soajs.log.error(error.message);
				return req.soajs.controllerResponse(core.error.getError(135));
			}

			requestConfig.headers.soajs_roaming = regEnvironment;

			//the key of the requested environment
			requestConfig.headers.key = remoteExtKey;

			delete requestConfig.headers.host;
			
			req.soajs.log.debug(requestConfig);

			const extraOptions = {
				"fetchProxReq": (proxyReq) => {
					req.soajs.controller.redirectedRequest = proxyReq;
					//NOTE: the timeout option only reports an idle socket, the request is ended here so
					//		the call answers 135
					proxyReq.on('timeout', () => {
						req.soajs.log.error("Proxy request to [" + redactURL(myUri) + "] timed out after " + requestTO + "s without activity");
						proxyReq.destroy(new Error("Request timed out"));
					});
				}
			};

			proxyRequest(req, res, requestConfig, extraOptions)
				.then(() => {
					// Performance: Clean up proxy request reference after success
					if (req.soajs.controller.redirectedRequest) {
						req.soajs.controller.redirectedRequest.removeAllListeners();
						req.soajs.controller.redirectedRequest = null;
					}
				})
				.catch((error) => {
					req.soajs.log.error(error.message);
					if (req.soajs.controller.redirectedRequest) {
						req.soajs.controller.redirectedRequest.removeAllListeners();
						req.soajs.controller.redirectedRequest.destroy();
						req.soajs.controller.redirectedRequest = null;
					}
					return req.soajs.controllerResponse(core.error.getError(135));
				});
		};

		//get remote env registry
		registryModule.loadByEnv({ "envCode": remoteENV }, function (err, reg) {
			if (err || !reg) {
				req.soajs.log.error(err ? err.message : "No registry found for environment: " + remoteENV);
				return req.soajs.controllerResponse(core.error.getError(207));
			} else {
				let config = req.soajs.registry.services.controller;
				if (!config) {
					return req.soajs.controllerResponse(core.error.getError(131));
				}
				let requestTO = config.requestTimeout;
				if (!reg.protocol || !reg.domain || !reg.port) {
					return req.soajs.controllerResponse(core.error.getError(208));
				}
				//formulate request and pipe
				let myUri = reg.protocol + '://' + (reg.apiPrefix ? reg.apiPrefix + "." : "") + reg.domain + ':' + reg.port + requestedRoute;

				triggerProxy(myUri, requestTO);
			}
		});
	};

	return (req, res, next) => {
		let parsedUrl = req.soajs.controller.serviceParams.parsedUrl;
		let query = parsedUrl.query || {};

		let remoteENV = req.headers.__env;
		if (query.__env) {
			remoteENV = query.__env;
		}
		if (typeof remoteENV !== "string" || remoteENV === "") {
			return req.soajs.controllerResponse(core.error.getError(139));
		}
		remoteENV = remoteENV.toUpperCase();

		let requestedRoute = routeOf(query.proxyRoute);
		if (!requestedRoute) {
			return req.soajs.controllerResponse(core.error.getError(139));
		}

		let extKey = query.extKey;
		if (typeof extKey !== "string" || extKey === "") {
			return req.soajs.controllerResponse(core.error.getError(137));
		}

		req.soajs.log.debug("attempting to redirect to: " + redactURL(requestedRoute) + " in " + remoteENV + " Environment.");
		proxyRequestToRemoteEnv(req, res, next, remoteENV, extKey, requestedRoute);
	};
};

module.exports.routeOf = routeOf;
