"use strict";

describe("Starting Gateway Unit test", () => {
    it("Init unit test", (done) => {
        done();
    });

    after((done) => {

        require("./lib/apiPathParam2apiRegExp.js");
        require("./lib/haNamespace.js");
        require("./lib/http.js");
        require("./lib/ip.js");
        require("./lib/logOnce.js");
        require("./lib/redactHeaders.js");
        require("./lib/redactURL.js");
        require("./lib/membership.js");
        require("./lib/param.js");
        require("./lib/parseURL.js");
        require("./lib/request.js");
        require("./lib/shutdown.js");

        require("./mw/awareness/custom.js");
        require("./mw/awareness/ha.js");
        require("./mw/awarenessEnv/custom.js");
        require("./mw/awarenessEnv/ha.js");
        require("./mw/cors/index.js");
        require("./mw/enhancer/index.js");
        require("./mw/events/index.js");
        require("./mw/events/emitter.js");
        require("./mw/favicon/index.js");

        require("./mw/gotoService/lib/isRequestAuthorized.js");
        require("./mw/gotoService/lib/extractBuildParameters.js");
        require("./mw/gotoService/proxyRequest.js");
        require("./mw/gotoService/monitorRecord.js");
        require("./mw/gotoService/redactedLogs.js");

        require("./mw/key/index.js");
        require("./mw/keyACL/index.js");

        require("./mw/mt/index.js");
        require("./mw/mt/urac.js");
        require("./mw/mt/tenantAccess.js");
        require("./mw/mt/utils.js");
        require("./mw/mt/lib.js");

        require("./mw/oauth/index.js");
        require("./mw/response/index.js");
        require("./mw/soajs/index.js");
        require("./mw/soajsRoutes/keyACL.js");
        require("./mw/soajsRoutes/mcp.js");
        require("./mw/soajsRoutes/mcpAuth.js");
        require("./mw/traffic/index.js");
        require("./mw/traffic/model/mongo.js");
        require("./mw/traffic/strategies.js");
        require("./mw/traffic/key.js");
        require("./mw/url/index.js");
        require("./mw/idempotency/index.js");
        require("./mw/idempotency/memory.js");
        require("./mw/idempotency/mongo.js");
        require("./mw/policyCheck/index.js");
        require("./mw/cache/index.js");
        require("./mw/cache/memory.js");
        require("./mw/cache/mongo.js");
        require("./mw/cache/invalidate.js");
        require("./mw/lastSeen/index.js");

        require("./modules/driver/kubernetes.js");

        require("./utilities/utils.js");
        require("./server/controller.js");

        done();
    });
});