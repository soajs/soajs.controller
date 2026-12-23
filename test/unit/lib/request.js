"use strict";

const http = require('http');
const assert = require('assert');

const helper = require("../../helper.js");
const { checkStatus, httpRequestLight, httpRequest } = helper.requireModule('./lib/request.js');

// A keep-alive client reuses an idle socket; when that socket's idle timeout fires as a request
// starts on it, the request takes the timeout as its own and fails at once ("Request timed out").
// Node's global agent keeps sockets alive with a 5 s idle timeout, so checks every 5 s hit this
// boundary. The requests here use their own agents, so the global agent's settings do not reach
// them: with the global agent's idle timeout shortened to IDLE ms, requests on an IDLE ms timer
// must all succeed.
describe("Unit test for: lib - request agents", function () {
	const IDLE = 60;
	let server = null;
	let url = null;
	let saved = null;

	before((done) => {
		saved = { keepAlive: http.globalAgent.keepAlive, timeout: http.globalAgent.options.timeout };
		http.globalAgent.keepAlive = true;
		http.globalAgent.options.keepAlive = true;
		http.globalAgent.options.timeout = IDLE;
		server = http.createServer((req, res) => {
			req.resume();
			req.on('end', () => {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end('{"result":true}');
			});
		});
		server.keepAliveTimeout = 60000;
		server.listen(0, '127.0.0.1', () => {
			url = 'http://127.0.0.1:' + server.address().port + '/heartbeat';
			done();
		});
	});

	after((done) => {
		http.globalAgent.keepAlive = saved.keepAlive;
		http.globalAgent.options.keepAlive = saved.keepAlive;
		http.globalAgent.options.timeout = saved.timeout;
		http.globalAgent.destroy();
		server.close(() => done());
		server.closeAllConnections();
	});

	// calls on a timer with the idle timeout's period, as the awareness checks run on
	// healthCheckInterval: each call starts as the last call's socket reaches its idle timeout.
	// On the global agent about a third of them fail, within a few ms.
	function onTheBoundary(call, count = 30) {
		return new Promise((resolve) => {
			const failures = [];
			let n = 0;
			const iv = setInterval(async () => {
				n++;
				const last = n >= count;
				if (last) {
					clearInterval(iv);
				}
				try {
					await call();
				} catch (e) {
					const err = (e && e.error) || e;
					failures.push("call " + n + ": " + (err && err.message));
				}
				if (last) {
					resolve(failures);
				}
			}, IDLE);
		});
	}

	it("checkStatus", async function () {
		this.timeout(10000);
		const failures = await onTheBoundary(() => checkStatus(url));
		assert.deepStrictEqual(failures, []);
	});

	it("checkStatus keeps the error", async function () {
		await assert.rejects(checkStatus('http://127.0.0.1:1/heartbeat'), (err) => err.code === 'ECONNREFUSED');
	});

	it("httpRequestLight", async function () {
		this.timeout(10000);
		const failures = await onTheBoundary(() => httpRequestLight({ uri: url, method: 'POST', data: { a: 1 } }));
		assert.deepStrictEqual(failures, []);
	});

	it("httpRequest", async function () {
		this.timeout(10000);
		const failures = await onTheBoundary(() => httpRequest({ uri: url }));
		assert.deepStrictEqual(failures, []);
	});
});
