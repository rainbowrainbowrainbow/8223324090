'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');

// Team section and staff card code was moved verbatim from js/hr-page.js into
// classic scripts under js/hr-team/ (TEAM-036). hr.html is the single source of
// truth for which of those scripts load and in which order.
function hrTeamScripts() {
    const html = read('hr.html');
    return [...html.matchAll(/<script src="(js\/hr-team\/[\w-]+\.js)(?:\?[^"]*)?"><\/script>/g)].map(match => match[1]);
}

// Team section stylesheets (css/hr-team/*.css, stream E foundation), in hr.html order.
// Browser harnesses append them right after css/hr-page.css, as hr.html does.
function hrTeamStyles() {
    const html = read('hr.html');
    return [...html.matchAll(/<link rel="stylesheet" href="(css\/hr-team\/[\w-]+\.css)(?:\?[^"]*)?">/g)].map(match => match[1]);
}

// Source-slicing tests cut a function from its declaration to the next top-level
// function. A no-op function between scripts keeps such a cut inside the script
// that owns the function instead of running into the next file.
const SCRIPT_BOUNDARY = '\nfunction __hrPageScriptBoundary() {}\n';

// The HR page as the browser runs it: js/hr-page.js followed by js/hr-team/*.js.
function hrPageRuntimeSource() {
    return ['js/hr-page.js', ...hrTeamScripts()].map(read).join(SCRIPT_BOUNDARY);
}

// Existing semantic/component tests inspect private workspace functions directly.
// Bundle the ACTUAL moved bodies eagerly in those harnesses; lazy download,
// initialization and failure behavior have their own production-source tests.
function hrPageSemanticSource() {
    const core = read('js/hr-page.js')
        .replace(/\/\/ HR_STRUCTURE_LOADER_START[\s\S]*?\/\/ HR_STRUCTURE_LOADER_END/, '');
    const team = hrTeamScripts().map(read).join(SCRIPT_BOUNDARY);
    const chunk = read('js/hr-structure-page.js');
    const body = chunk.split('// HR_STRUCTURE_IMPLEMENTATION_START')[1]
        .split('// HR_STRUCTURE_IMPLEMENTATION_END')[0];
    const events = chunk.slice(chunk.indexOf('for (const eventName of'), chunk.indexOf('\n        },\n        loadCompanyStructure'));
    return core + SCRIPT_BOUNDARY + team + SCRIPT_BOUNDARY + body + '\n' + events;
}

// hr.html loads js/auth.js before js/hr-page.js. Harnesses that stub auth still need
// its shared access level and department names, so they take only these two lists.
function nameDictionaries() {
    const auth = read('js/auth.js');
    const pick = pattern => {
        const found = auth.match(pattern);
        if (!found) throw new Error(`js/auth.js: ${pattern} not found`);
        return found[0];
    };
    return [pick(/^const ROLE_NAMES = \{[\s\S]*?^\};/m), pick(/^const DEPARTMENT_NAMES = Object\.freeze\(\{[\s\S]*?^\}\);/m)].join('\n');
}

module.exports = hrPageSemanticSource;
module.exports.hrPageSemanticSource = hrPageSemanticSource;
module.exports.hrPageRuntimeSource = hrPageRuntimeSource;
module.exports.hrTeamScripts = hrTeamScripts;
module.exports.hrTeamStyles = hrTeamStyles;
module.exports.nameDictionaries = nameDictionaries;
