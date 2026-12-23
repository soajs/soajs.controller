"use strict";

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

const http = require('http');
const https = require('https');

//NOTE: health checks and internal requests use these agents, not the global ones, and open a
//		connection per request. Since Node 19 the global agents keep idle sockets alive with a 5 s
//		timeout, and a request that starts on a pooled socket as that timeout fires fails at once
//		as timed out: checks every 5 s found healthy hosts unhealthy. No keep-alive is what these
//		requests had before; another module's settings on the global agents do not reach them.
const httpAgent = new http.Agent({ keepAlive: false });
const httpsAgent = new https.Agent({ keepAlive: false });

function agentFor(protocol) {
    return protocol === "https:" ? httpsAgent : httpAgent;
}

function checkStatus(uri) {
    return new Promise((resolve, reject) => {
        let onResponse = false;

        const req = http.get(uri, { agent: httpAgent }, (res) => {
            onResponse = true;
            res.resume();
            if (res.statusCode === 200) {
                resolve(true);
            } else {
                reject(new Error(`Status Code: ${res.statusCode}`));
            }
            // res.on('data', () => { }); // Consume data to avoid issues (important!)

            res.on('error', (err) => {
                if (!onResponse) {
                    onResponse = true;
                    return reject(err);
                }
            });
            // res.on('close', () => {
            //     if (!onResponse) {
            //         onResponse = true;
            //         return reject(new Error("Closed"));
            //     }
            // });
        });

        req.on('error', (err) => {
            if (!onResponse) {
                onResponse = true;
                return reject(err);
            }
        });
        // req.on('close', () => {
        //     if (!onResponse) {
        //         onResponse = true;
        //         return reject(new Error("Closed"));
        //     }
        // });

        req.setTimeout(5000, () => {
            req.destroy();
            if (!onResponse) {
                onResponse = true;
                return reject(new Error('Request timed out'));
            }
        });

        req.end();
    });
}

function httpRequestLight({ uri, data = null, method = 'GET', headers = null, json = true, timeout = 8000 }) {
    return new Promise((resolve, reject) => {
        let onResponse = false;
        let options = {};
        const requestDataString = data ? (json ? JSON.stringify(data) : data.toString()) : '';

        let urlObj = {};
        try {
            urlObj = new URL(uri);
            options = {
                hostname: urlObj.hostname,
                port: urlObj.port,
                path: urlObj.pathname + urlObj.search,
                method: method.toUpperCase(), // Ensure method is uppercase
                agent: agentFor(urlObj.protocol),
                headers: {
                    'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded',
                    'Content-Length': data ? Buffer.byteLength(requestDataString) : 0,
                },
            };
            if (headers) {
                for (const key in headers) {
                    if (headers.hasOwnProperty(key)) {
                        options.headers[key] = headers[key];
                    }
                }
            }
        } catch (error) {
            if (!onResponse) {
                onResponse = true;
                return reject(error); // Reject with error and null data for request errors
            }
        }
        // const req = http.request(options);
        let req = null;
        if (urlObj.protocol === "https:") {
            req = https.request(options);
        } else {
            req = http.request(options);
        }

        req.on('response', (res) => { // Listen for the 'response' event
            if (res.statusCode < 200 || res.statusCode >= 300) {
                onResponse = true;
                res.resume();
                return reject(new Error(`Status Code: ${res.statusCode}`));
            }

            const chunks = [];

            res.on('data', (chunk) => {
                chunks.push(chunk);
            });

            res.on('end', () => {
                if (!onResponse) {
                    onResponse = true;
                    try {
                        const responseData = Buffer.concat(chunks).toString();
                        const parsedData = json ? JSON.parse(responseData) : responseData;
                        return resolve(parsedData);
                    } catch (error) {
                        const responseData = Buffer.concat(chunks).toString();
                        return resolve(responseData);
                    }
                }
            });

            res.on('error', (err) => {
                if (!onResponse) {
                    onResponse = true;
                    return reject(err);
                }
            });
            res.on('close', () => {
                if (!onResponse) {
                    onResponse = true;
                    return reject(new Error("Closed"));
                }
            });
        });

        req.on('error', (err) => {
            if (!onResponse) {
                onResponse = true;
                return reject(err);
            }
        });
        req.on('close', () => {
            if (!onResponse) {
                onResponse = true;
                return reject(new Error("Closed"));
            }
        });

        // Handle request timeout
        req.on('timeout', () => {
            req.destroy(); // IMPORTANT: Forcefully end the request
            if (!onResponse) {
                onResponse = true;
                return reject(new Error('Request timed out'));
            }
        });
        // Set the timeout on the request
        req.setTimeout(timeout);

        if (data) {
            req.write(requestDataString);
        }

        req.end();
    });
}

function httpRequest({ uri, data = null, body = null, qs = null, method = 'GET', headers = null, json = true, timeout = 8000 }) {
    return new Promise((resolve, reject) => {
        data = data || body; // to be compatible with request package

        let onResponse = false;
        let options = {};
        let urlObj = {};

        const requestDataString = data ? (json ? JSON.stringify(data) : data.toString()) : '';
        try {
            urlObj = new URL(uri);

            if (qs) {
                // Merge query parameters into the path
                const existingParams = new URLSearchParams(urlObj.search);
                const mergedParams = new URLSearchParams();

                // Add existing params
                existingParams.forEach((value, key) => {
                    mergedParams.append(key, value);
                });
                // Add/override queryParams
                for (const key in qs) {
                    if (qs.hasOwnProperty(key)) {
                        mergedParams.set(key, qs[key]);
                    }
                }
                urlObj.search = mergedParams.toString();
            }

            options = {
                "hostname": urlObj.hostname,
                "port": urlObj.port,
                "path": urlObj.pathname + urlObj.search,
                "method": method.toUpperCase(),
                "agent": agentFor(urlObj.protocol),
                "headers": {
                    'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded',
                    'Content-Length': data ? Buffer.byteLength(requestDataString) : 0,
                },
            };
            if (headers) {
                for (const key in headers) {
                    if (headers.hasOwnProperty(key)) {
                        options.headers[key] = headers[key];
                    }
                }
            }
        } catch (error) {
            if (!onResponse) {
                onResponse = true;
                return reject({ error: error, body: null }); // Reject with error and null data for request errors
            }
        }
        // const req = http.request(options);
        let req = null;
        if (urlObj.protocol === "https:") {
            req = https.request(options);
        } else {
            req = http.request(options);
        }

        req.on('response', (res) => { // Listen for the 'response' event
            const chunks = [];

            res.on('data', (chunk) => {
                chunks.push(chunk);
            });

            res.on('end', () => {
                if (!onResponse) {
                    onResponse = true;
                    const responseData = Buffer.concat(chunks).toString();

                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        const error = new Error(`Status Code: ${res.statusCode}`);
                        try {
                            const parsedData = json ? JSON.parse(responseData) : responseData;
                            return reject({ error: error, body: parsedData }); // Reject with error and data
                        } catch (parseError) {
                            return reject({ error: error, body: responseData }); // Reject with error and raw data if parse fails
                        }
                    }

                    try {
                        const parsedData = json ? JSON.parse(responseData) : responseData;
                        return resolve(parsedData);
                    } catch (parseError) {
                        return resolve(responseData);
                    }
                }
            });

            res.on('close', () => {
                if (!onResponse) {
                    onResponse = true;
                    return reject({ error: new Error("Closed"), body: null }); // Reject with error and null data for request errors
                }
            });
            res.on('error', (error) => {
                if (!onResponse) {
                    onResponse = true;
                    return reject({ error: error, body: null }); // Reject with error and null data for request errors
                }
            });
        });

        req.on('close', () => {
            if (!onResponse) {
                onResponse = true;
                return reject({ error: new Error("Closed"), body: null }); // Reject with error and null data for request errors
            }
        });
        req.on('error', (error) => {
            if (!onResponse) {
                onResponse = true;
                return reject({ error: error, body: null }); // Reject with error and null data for request errors
            }
        });

        // Handle request timeout
        req.on('timeout', () => {
            req.destroy(); // IMPORTANT: Forcefully end the request
            if (!onResponse) {
                onResponse = true;
                return reject({ error: new Error('Request timed out'), body: null });
            }
        });
        // Set the timeout on the request
        req.setTimeout(timeout);

        if (data) {
            req.write(requestDataString);
        }
        req.end();
    });
}

/**
 * Sends the body of a request to the proxied request: the buffer the policy check read when it read
 * one (the stream is consumed then), else the stream.
 */
function sendBody(req, proxyReq) {
    let buffered = req.soajs ? req.soajs.policyBody : null;
    if (Buffer.isBuffer(buffered)) {
        proxyReq.end(buffered);
        return;
    }
    req.pipe(proxyReq);
}

function proxyRequest(req, res, options, extraOptions = {}) {
    return new Promise((resolve, reject) => {
        let onResponse = false;

        // const proxyReq = http.request(options);
        let proxyReq = null;
        if (options.protocol === "https:") {
            proxyReq = https.request(options);
        } else {
            proxyReq = http.request(options);
        }

        if (extraOptions && extraOptions.fetchProxReq) {
            extraOptions.fetchProxReq(proxyReq);
        }
        proxyReq.on('response', (proxyRes) => {
            if (extraOptions && extraOptions.resHeaders) {
                extraOptions.resHeaders.forEach(x => {
                    proxyRes.headers[x] = extraOptions.resHeaders[x];
                });
            }
            res.writeHead(proxyRes.statusCode, proxyRes.headers); // Forward status code and headers
            if (options.method !== 'HEAD') {

                proxyRes.on('end', () => {
                    if (!onResponse) {
                        onResponse = true;
                        return resolve(); // Resolve when the proxy response ends
                    }
                });

                proxyRes.on('close', () => {
                    if (!onResponse) {
                        onResponse = true;
                        return reject(new Error("Closed")); // Reject if the proxy response encounters an error
                    }
                });
                proxyRes.on('error', (err) => {
                    if (!onResponse) {
                        onResponse = true;
                        return reject(err); // Reject if the proxy response encounters an error
                    }
                });

                proxyRes.pipe(res); // Pipe the proxy response to the original response
            } else {
                onResponse = true;
                res.end(); // End response immediately for HEAD requests
                return resolve();
            }
        });

        sendBody(req, proxyReq); // Pipe the original request to the proxy request

        proxyReq.on('close', () => {
            if (!onResponse) {
                onResponse = true;
                return reject(new Error("Closed")); // Reject if the proxy request encounters an error
            }
        });
        proxyReq.on('error', (err) => {
            if (!onResponse) {
                onResponse = true;
                return reject(err); // Reject if the proxy request encounters an error
            }
        });
    });
}

function proxyRequestMonitor(req, res, options, extraOptions = {}) {
    return new Promise((resolve, reject) => {
        let onResponse = false;

        // const proxyReq = http.request(options);
        let proxyReq = null;
        if (options.protocol === "https:") {
            proxyReq = https.request(options);
        } else {
            proxyReq = http.request(options);
        }

        if (extraOptions && extraOptions.fetchProxReq) {
            extraOptions.fetchProxReq(proxyReq);
        }
        proxyReq.on('response', (proxyRes) => {
            if (extraOptions && extraOptions.resHeaders) {
                extraOptions.resHeaders.forEach(x => {
                    proxyRes.headers[x] = extraOptions.resHeaders[x];
                });
            }
            if (!res.headersSent) {
                res.writeHead(proxyRes.statusCode, proxyRes.headers); // Forward status code and headers
            }
            let resContentType = proxyRes.headers['content-type'];

            // Emit statusCode event for caching
            if (extraOptions && extraOptions.events && extraOptions.events.statusCode) {
                extraOptions.events.statusCode(proxyRes.statusCode, proxyRes.headers);
            }

            if (extraOptions && extraOptions.events && extraOptions.events.response) {
                extraOptions.events.response(resContentType);
            }

            if (options.method !== 'HEAD') {
                if (extraOptions && extraOptions.events && extraOptions.events.data) {
                    proxyRes.on('data', (chunk) => {
                        extraOptions.events.data(chunk);
                    });
                }
                proxyRes.on('end', () => {
                    if (!onResponse) {
                        onResponse = true;
                        return resolve(); // Resolve when the proxy response ends
                    }
                });

                proxyRes.on('close', () => {
                    if (!onResponse) {
                        onResponse = true;
                        return reject(new Error("Closed")); // Reject if the proxy response encounters an error
                    }
                });
                proxyRes.on('error', (err) => {
                    if (!onResponse) {
                        onResponse = true;
                        return reject(err); // Reject if the proxy response encounters an error
                    }
                });

                proxyRes.pipe(res); // Pipe the proxy response to the original response
            } else {
                onResponse = true;
                res.end(); // End response immediately for HEAD requests
                return resolve();
            }
        });

        sendBody(req, proxyReq); // Pipe the original request to the proxy request

        proxyReq.on('close', () => {
            if (!onResponse) {
                onResponse = true;
                return reject(new Error("Closed")); // Reject if the proxy request encounters an error
            }
        });
        proxyReq.on('error', (err) => {
            if (!onResponse) {
                onResponse = true;
                return reject(err); // Reject if the proxy request encounters an error
            }
        });
    });
}

module.exports = { agentFor, checkStatus, httpRequestLight, httpRequest, proxyRequest, proxyRequestMonitor, sendBody };
