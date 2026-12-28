'use strict';
// Where a module this suite names lives in the plugin checkout it observes. The suite names modules as today's plugin lays them out:
// the Node host code under scripts/host/ and the engine under engine/. An older release of the plugin kept all of that code in one
// folder, scripts/lib/, and had no engine at all. The publish route trace (helpers/publish-route-trace.js) runs the same routes over
// such a release to compare it with today's build, with its observers copied in, so the observers look a module up here:
//
//   today's layout   a checkout that has scripts/host/: every name is the file it names, unchanged, so a trace of today's plugin
//                    is exactly what it was before this file existed
//   release layout   a checkout without it: scripts/host/<x> is scripts/lib/<x> (the same module before the move), and an engine
//                    module is absent (`has` answers false, and the observer of that module is not installed)
//
// Only the folder is read, once, when the layout is asked for: no module of the plugin is loaded here.
const fs = require('node:fs');
const path = require('node:path');

const HOST = /^scripts\/host\/(.+)$/;
const layouts = new Map();

function layoutOf(pluginDir) {
  const root = path.resolve(pluginDir);
  if (layouts.has(root)) return layouts.get(root);
  const modern = fs.existsSync(path.join(root, 'scripts', 'host'));
  const rel = (name) => {
    if (modern) return name;
    const host = HOST.exec(name);
    return host ? `scripts/lib/${host[1]}` : name;
  };
  const file = (name) => path.join(root, ...rel(name).split('/'));
  const layout = Object.freeze({
    modern,
    rel,
    file,
    // A module of today's layout is there in every checkout of today's layout; in a release it is there only if its file is.
    has: (name) => modern || (!name.startsWith('engine/') && fs.existsSync(file(name))),
  });
  layouts.set(root, layout);
  return layout;
}

module.exports = { layoutOf };
