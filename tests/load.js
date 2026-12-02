const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

// Runs one of the plugin's `.pragma library` scripts the way QML does: in a
// context of its own, with each script it `.import`s loaded the same way.
function load(name) {
  const context = {};
  const source = fs.readFileSync(path.join(root, name), 'utf8')
    .replace(/^\.pragma library$/m, '')
    .replace(/^\.import "([^"]+\.js)" as (\w+)$/gm, (whole, file, as) => {
      context[as] = load(file);
      return '';
    });
  vm.runInNewContext(source, context);
  return context;
}

module.exports = {load, root};
