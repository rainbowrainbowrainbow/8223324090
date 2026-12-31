'use strict';

/** A refusal with a stable code for programs and a Ukrainian text for people. */
class AgentWorkError extends Error {
    constructor(code, status, message, details = null) {
        super(message);
        this.name = 'AgentWorkError';
        this.code = code;
        this.statusCode = status;
        this.details = details;
    }
}

const refuse = (code, status, message, details) => new AgentWorkError(code, status, message, details);

module.exports = { AgentWorkError, refuse };
