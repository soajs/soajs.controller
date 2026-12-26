'use strict';

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

const get = (p, o) => p.reduce((xs, x) => (xs && xs[x]) ? xs[x] : null, o);

const registryModule = require("./../modules/registry");
const cacheInvalidate = require("./../mw/cache/invalidate.js");

const httpProxy = require('http-proxy');
const http = require('http');
const redactURL = require("./../lib/redactURL.js");
const soajsLib = require("soajs.core.libs");

/**
 * Parse URL using WHATWG URL API and return object compatible with legacy url.parse()
 * @param {string} urlString - URL string to parse
 * @returns {Object} - Object with pathname, path, and query properties
 */
const parseURL = (urlString) => {
	const urlObj = new URL(urlString, 'http://localhost');
	const search = urlObj.search || '';
	return {
		pathname: urlObj.pathname,
		path: urlObj.pathname + search,
		query: Object.fromEntries(urlObj.searchParams)
	};
};
const soajsUtils = soajsLib.utils;

const packageInfo = require("../package.json");

let maintenanceResponse = (parsedUrl, param, route) => {
	return {
		'result': false,
		'ts': Date.now(),
		'service': {
			'service': packageInfo.name, //param.serviceName.toUpperCase(),
			'version': packageInfo.version,
			'type': 'rest',
			'route': route || parsedUrl.pathname
		}
	};
};

let cloneAndFilterRegistry = (reg, reqServiceName, reqServiceType) => {
	let filteredRegistry = {};
	if (reg) {
		if (reg.timeLoaded) {
			filteredRegistry.timeLoaded = reg.timeLoaded;
		}
		if (reg.name) {
			filteredRegistry.name = reg.name;
		}
		if (reg.domain) {
			filteredRegistry.domain = reg.domain;
		}
		if (reg.sitePrefix) {
			filteredRegistry.sitePrefix = reg.sitePrefix;
		}
		if (reg.apiPrefix) {
			filteredRegistry.apiPrefix = reg.apiPrefix;
		}
		if (reg.protocol) {
			filteredRegistry.protocol = reg.protocol;
		}
		if (reg.port) {
			filteredRegistry.port = reg.port;
		}
		if (reg.environment) {
			filteredRegistry.environment = reg.environment;
		}
		if (reg.coreDB) {
			filteredRegistry.coreDB = reg.coreDB;
		}
		if (reg.tenantMetaDB) {
			filteredRegistry.tenantMetaDB = reg.tenantMetaDB;
		}
		if (reg.serviceConfig) {
			filteredRegistry.serviceConfig = soajsUtils.cloneObj(reg.serviceConfig);
			delete filteredRegistry.serviceConfig.cors;
			if (reqServiceName !== "oauth") {
				delete filteredRegistry.serviceConfig.oauth;
			}
		}
		if (reg.deployer) {
			filteredRegistry.deployer = soajsUtils.cloneObj(reg.deployer);
			
			let depType = get(["type"], filteredRegistry.deployer);
			let regConf = null;
			if (depType === "container") {
				let depSeleted = get(["selected"], filteredRegistry.deployer);
				regConf = get([].concat(depSeleted.split(".")), filteredRegistry.deployer);
			}
			if (regConf && regConf.configuration && regConf.configuration.token) {
				delete regConf.configuration.token;
			}
		}
		if (reg.custom) {
			filteredRegistry.custom = reg.custom;
		}
		if (reg.resources) {
			filteredRegistry.resources = reg.resources;
		}
		
		filteredRegistry.services = {};
		if (reg.services.controller) {
			filteredRegistry.services.controller = reg.services.controller;
		}
		if (reg.services && reqServiceType === "service") {
			if (reqServiceName && reg.services[reqServiceName]) {
				filteredRegistry.services[reqServiceName] = {
					"group": reg.services[reqServiceName].group,
					"port": reg.services[reqServiceName].port
				};
			}
		} else if (reg.daemons && reqServiceType === "mdaemon") {
			if (reqServiceName && reg.daemons[reqServiceName]) {
				filteredRegistry.daemons[reqServiceName] = {
					"group": reg.daemons[reqServiceName].group,
					"port": reg.daemons[reqServiceName].port
				};
			}
		} else {
			if (reg.services) {
				filteredRegistry.services = reg.services;
			}
			if (reg.daemons) {
				filteredRegistry.daemons = reg.daemons;
			}
		}
	}
	return filteredRegistry;
};
let reloadRegistry = (parsedUrl, core, log, param, serviceIp, cb) => {
	registryModule.reload({
		"name": param.serviceName,
		"group": param.serviceGroup,
		"version": param.serviceVersion,
		"ip": serviceIp
	}, function (err, reg) {
		let response = maintenanceResponse(parsedUrl, param);
		if (err) {
			log.error("Failed to load registry. reusing from previous load. Reason: " + err.message);
		} else {
			response.result = true;
			response.data = cloneAndFilterRegistry(reg);
		}
		return cb(response);
	});
};

let Maintenance = (core, log, param, serviceIp, regEnvironment, awareness_mw, soajsLib, provision) => {
	
	let proxy = httpProxy.createProxyServer({});
	proxy.on('error', function (error, req, res) {
		log.error('Failed to proxy ' + redactURL(req.url));
		log.error('Internal proxy error: ' + error);
		
		res.writeHead(200, {'Content-Type': 'application/json'});
		let parsedUrl = parseURL(req.url);
		let response = maintenanceResponse(parsedUrl, param, '/proxySocket');
		return res.end(JSON.stringify(response));
	});
	
	return http.createServer(function (req, res) {
		req.soajs = {};
		if (req.url === '/favicon.ico') {
			res.writeHead(200, {'Content-Type': 'image/x-icon'});
			return res.end();
		}
		let parsedUrl = parseURL(req.url);
		
		if (parsedUrl.pathname === '/reloadRegistry') {
			reloadRegistry(parsedUrl, core, log, param, serviceIp, (response) => {
				res.writeHead(200, {'Content-Type': 'application/json'});
				return res.end(JSON.stringify(response));
			});
		} else if (parsedUrl.pathname === '/awarenessStat') {
			res.writeHead(200, {'Content-Type': 'application/json'});
			let tmp = registryModule.get();
			let response = maintenanceResponse(parsedUrl, param);
			if (tmp && (tmp.services || tmp.daemons)) {
				response.result = true;
				response.data = {"services": tmp.services, "daemons": tmp.daemons};
			}
			
			if (process.env.SOAJS_DEPLOY_HA) {
				//TODO: check if this is needed
				awareness_mw.getMw({
					"awareness": param.awareness,
					"serviceName": param.serviceName,
					"serviceVersion": param.serviceVersion,
					"log": log,
					"serviceIp": serviceIp
				});
			} else if (parsedUrl.query && parsedUrl.query.update) {
				registryModule.addUpdateEnvControllers({
					"ip": serviceIp,
					"ts": response.ts,
					"data": soajsUtils.cloneObj(response.data),
					"env": regEnvironment
				}, function (error) {
					if (error) {
						log.error(error.message);
					}
				});
			}
			
			return res.end(JSON.stringify(response));
		} else if (parsedUrl.pathname === '/register') {
			if (!process.env.SOAJS_DEPLOY_HA) {
				let body = "";
				req.on('data', function (chunk) {
					body += chunk;
				});
				req.on('end', function () {
					if (body) {
						body = JSON.parse(body);
					}
					if (parsedUrl.query.serviceHATask) {
						reloadRegistry(parsedUrl, core, log, param, serviceIp, (response) => {
							res.writeHead(200, {'Content-Type': 'application/json'});
							return res.end(JSON.stringify(response));
						});
					} else {
						res.writeHead(200, {'Content-Type': 'application/json'});
						let response = maintenanceResponse(parsedUrl, param);
						
						let infoObj = parsedUrl.query;
						if ('POST' === req.method && body) {
							infoObj = body;
						}
						if (!soajsLib.version.validate(infoObj.version)) {
							log.error("Failed to register service for [" + infoObj.name + "@" + infoObj.version + "] version should be of format [1.1]");
							// res.writeHead(200, {'Content-Type': 'application/json'});
							return res.end(JSON.stringify(response));
						}
						
						let regOptions = {
							"name": infoObj.name,
							"group": infoObj.group,
							"port": parseInt(infoObj.port),
							"ip": infoObj.ip,
							"type": infoObj.type,
							"version": "" + infoObj.version,
							'subType': infoObj.subType || null,
							'description': infoObj.description || null
						};
						if (infoObj.portHost) {
							regOptions.portHost = parseInt(infoObj.portHost);
						}
						
						if (regOptions.type === "service") {
							//regOptions.swagger = infoObj.swagger;
							regOptions.oauth = infoObj.oauth;
							regOptions.urac = infoObj.urac;
							regOptions.urac_Profile = infoObj.urac_Profile;
							regOptions.urac_ACL = infoObj.urac_ACL;
							regOptions.urac_Config = infoObj.urac_Config;
							regOptions.urac_GroupConfig = infoObj.urac_GroupConfig;
							regOptions.tenant_Profile = infoObj.tenant_Profile;
							regOptions.provision_ACL = infoObj.provision_ACL;
							regOptions.extKeyRequired = infoObj.extKeyRequired;
							regOptions.requestTimeout = parseInt(infoObj.requestTimeout);
							regOptions.requestTimeoutRenewal = parseInt(infoObj.requestTimeoutRenewal);
							regOptions.interConnect = infoObj.interConnect;
							
							if (body && body.apiList) {
								regOptions.apiList = body.apiList;
							}
						}
						
						regOptions.mw = infoObj.mw;
						
						if (body && body.maintenance) {
							regOptions.maintenance = body.maintenance;
						}
						registryModule.register(
							regOptions,
							function (err, data) {
								if (!err) {
									response.result = true;
									response.data = data;
								} else {
									log.error("Failed to register service for [" + infoObj.name + "] " + err.message);
								}
								return res.end(JSON.stringify(response));
							});
					}
				});
			} else {
				res.writeHead(200, {'Content-Type': 'application/json'});
				let response = maintenanceResponse(parsedUrl, param);
				return res.end(JSON.stringify(response));
			}
		}
		else if (parsedUrl.pathname.match('/proxySocket/.*')) {
			
			req.url = req.url.split('/proxySocket')[1];
			req.headers.host = '127.0.0.1';
			
			log.info('Incoming proxy request for ' + redactURL(req.url));
			
			let haTarget = {
				socketPath: process.env.SOAJS_SWARM_UNIX_PORT || '/var/run/docker.sock'
			};
			proxy.web(req, res, {target: haTarget});
		}
		else if (parsedUrl.pathname === '/cache/invalidate') {
			let response = maintenanceResponse(parsedUrl, param);
			let reply = (status, extra) => {
				res.writeHead(status, {'Content-Type': 'application/json'});
				return res.end(JSON.stringify(Object.assign(response, extra)));
			};
			if (req.method !== 'POST') {
				return reply(405, {"error": "Use POST."});
			}
			let body = "";
			let tooLarge = false;
			req.on('data', function (chunk) {
				body += chunk;
				//NOTE: the body only names what to remove, anything larger is not a valid request
				if (body.length > 16384) {
					tooLarge = true;
					req.destroy();
				}
			});
			req.on('end', function () {
				if (tooLarge) {
					return;
				}
				let input = null;
				try {
					input = body ? JSON.parse(body) : null;
				} catch (e) {
					return reply(400, {"error": "The body is not valid JSON."});
				}
				cacheInvalidate(registryModule.get(), input).then((outcome) => {
					if (outcome.status !== 200) {
						return reply(outcome.status, {"error": outcome.error});
					}
					log.info("Cache invalidated for tenant [" + input.tenant + "] service [" + input.service + "]" +
						(input.api ? " api [" + input.api + "]" : "") + (input.user ? " user [" + input.user + "]" : "") +
						", removed [" + outcome.removed + "]");
					return reply(200, {"result": true, "data": {"removed": outcome.removed}});
				});
			});
		}
		else if (parsedUrl.pathname === '/loadProvision') {
			provision.loadProvision(function (loaded) {
				let response = maintenanceResponse(parsedUrl, param);
				response.result = loaded;
				return res.end(JSON.stringify(response));
			});
		} else if (parsedUrl.pathname === '/getRegistry') {
			let reqEnv = parsedUrl.query.env;
			// soajs sends it as name and the MW send it as serviceName
			let reqServiceName = parsedUrl.query.name || parsedUrl.query.serviceName;
			let reqServiceType = parsedUrl.query.type || "service";
			let setBy = parsedUrl.query.setBy || null;
			
			if (!reqEnv) {
				reqEnv = regEnvironment;
			}
			registryModule.loadByEnv({
				"reload": (setBy === "loadByEnv"),
				"envCode": reqEnv,
				"name": param.serviceName,
				"donotBbuildSpecificRegistry": false
			}, function (err, reg) {
				let response = maintenanceResponse(parsedUrl, param);
				if (err) {
					log.error(reqServiceName, err.message);
				} else {
					response.result = true;
					response.data = {}; //soajsUtils.cloneObj(reg);
				}
				if (reg) {
					response.data = cloneAndFilterRegistry(reg, reqServiceName, reqServiceType);
				}
				awareness_mw.getMw({
					"awareness": param.awareness,
					"serviceName": param.serviceName,
					"serviceVersion": param.serviceVersion,
					"log": log,
					"core": core,
					"serviceIp": serviceIp,
					"doNotRebuildCache": true
				})(req, res, () => {
					let gatewayName = param.serviceName;
					if (reg && reg.services && reg.services.controller && reg.services.controller.name) {
						gatewayName = reg.services.controller.name;
					}
					req.soajs.awareness.getHost(gatewayName, function (controllerHostInThisEnvironment) {
						if (reg && reg.serviceConfig && reg.serviceConfig.ports && reg.serviceConfig.ports.controller) {
							response.data.awareness = {
								"host": controllerHostInThisEnvironment,
								"port": reg.serviceConfig.ports.controller
							};
						}
						res.writeHead(200, {'Content-Type': 'application/json'});
						return res.end(JSON.stringify(response));
					});
				});
			});
		}
		else {
			let heartbeat = function (res) {
				res.writeHead(200, {'Content-Type': 'application/json'});
				let response = maintenanceResponse(parsedUrl, param);
				response.result = true;
				res.end(JSON.stringify(response));
			};
			if (req.url === '/heartbeat') {
				return heartbeat(res);
			}
			return heartbeat(res);
		}
	});
};
module.exports = Maintenance;
